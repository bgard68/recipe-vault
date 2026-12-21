"""Tests for deploy-guard.py: the check, run right before each deploy, that refuses to put an
older commit over a newer one that already passed CI on main (a re-run of an older CI run).

Run: python3 -I scripts/test_deploy_guard.py   (CI's changes job runs it; it needs git)
"""

import contextlib
import importlib.util
import io
import os
import subprocess
import sys
import tempfile
import unittest

# Loading the module below would otherwise leave a scripts/__pycache__ folder in the checkout.
sys.dont_write_bytecode = True

HERE = os.path.dirname(os.path.abspath(__file__))
_spec = importlib.util.spec_from_file_location("deploy_guard", os.path.join(HERE, "deploy-guard.py"))
guard = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(guard)

A = "a" * 40
B = "b" * 40
C = "c" * 40


def relations(table):
    """A relation function from {(sha, current): relation}; anything not listed is SAME when the
    SHAs are equal and a test failure otherwise."""

    def relation(sha, current):
        if sha == current:
            return guard.SAME
        return table[(sha, current)]

    return relation


class Decide(unittest.TestCase):
    def test_a_newer_successful_commit_refuses(self):
        allow, errors, _ = guard.decide(A, [B], relations({(B, A): guard.NEWER}))
        self.assertFalse(allow)
        self.assertEqual(len(errors), 1)
        self.assertIn(B, errors[0])
        self.assertIn("Run workflow", errors[0])

    def test_the_same_commit_allows(self):
        self.assertEqual(guard.decide(A, [A], relations({})), (True, [], []))

    def test_no_successful_run_allows(self):
        self.assertEqual(guard.decide(A, [], relations({})), (True, [], []))

    def test_only_older_successful_commits_allow(self):
        rel = relations({(B, A): guard.OLDER, (C, A): guard.OLDER})
        self.assertEqual(guard.decide(A, [B, C], rel), (True, [], []))

    def test_unrelated_history_allows_with_a_warning(self):
        allow, errors, warnings = guard.decide(A, [B], relations({(B, A): guard.UNRELATED}))
        self.assertTrue(allow)
        self.assertEqual(errors, [])
        self.assertEqual(len(warnings), 1)
        self.assertIn(B, warnings[0])

    def test_a_commit_missing_from_history_allows_with_a_warning(self):
        allow, errors, warnings = guard.decide(A, [B], relations({(B, A): guard.UNKNOWN}))
        self.assertTrue(allow)
        self.assertEqual(errors, [])
        self.assertEqual(len(warnings), 1)

    def test_any_newer_commit_refuses_whatever_its_place_in_the_list(self):
        # The list order is the API's; a newer commit anywhere in it refuses.
        rel = relations({(B, A): guard.OLDER, (C, A): guard.NEWER})
        allow, errors, _ = guard.decide(A, [A, B, C], rel)
        self.assertFalse(allow)
        self.assertEqual(len(errors), 1)
        self.assertIn(C, errors[0])

    def test_a_value_that_is_not_a_full_sha_is_ignored_with_a_warning(self):
        def relation(sha, current):
            raise AssertionError(f"relation asked about {sha!r}")

        allow, errors, warnings = guard.decide(A, ["abc", "../x", A.upper()], relation)
        self.assertTrue(allow)
        self.assertEqual(errors, [])
        self.assertEqual(len(warnings), 3)

    def test_duplicates_are_reported_once(self):
        allow, errors, _ = guard.decide(A, [B, B], relations({(B, A): guard.NEWER}))
        self.assertFalse(allow)
        self.assertEqual(len(errors), 1)


# A fixed identity for the throwaway commits below, so no git config is needed or touched.
GIT_ENV = dict(
    os.environ,
    GIT_AUTHOR_NAME="test",
    GIT_AUTHOR_EMAIL="test@example.invalid",
    GIT_COMMITTER_NAME="test",
    GIT_COMMITTER_EMAIL="test@example.invalid",
)


def git(repo, *args, stdin=""):
    return subprocess.run(
        ["git", "-C", repo, *args], input=stdin, check=True, capture_output=True, text=True, env=GIT_ENV
    ).stdout.strip()


class WithARealHistory(unittest.TestCase):
    """git_relation and main() against a throwaway repository:

        first - second - third
             \\
              other                (not an ancestor of second or third, nor they of it)

    The commits are made with plumbing (commit-tree), so no hook, index or branch is involved.
    """

    @classmethod
    def setUpClass(cls):
        cls._tmp = tempfile.TemporaryDirectory()
        repo = cls.repo = cls._tmp.name
        git(repo, "init", "-q")
        empty_tree = git(repo, "mktree")

        def commit(name, parent=None):
            parents = ["-p", parent] if parent else []
            return git(repo, "commit-tree", empty_tree, *parents, "-m", name)

        cls.first = commit("first")
        cls.second = commit("second", cls.first)
        cls.third = commit("third", cls.second)
        cls.other = commit("other", cls.first)
        cls._cwd = os.getcwd()
        os.chdir(repo)

    @classmethod
    def tearDownClass(cls):
        os.chdir(cls._cwd)
        cls._tmp.cleanup()

    def run_main(self, current, stdin):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = guard.main(["deploy-guard.py", current], io.StringIO(stdin))
        return code, out.getvalue()

    def test_relations(self):
        self.assertEqual(guard.git_relation(self.second, self.second), guard.SAME)
        self.assertEqual(guard.git_relation(self.third, self.second), guard.NEWER)
        self.assertEqual(guard.git_relation(self.first, self.second), guard.OLDER)
        self.assertEqual(guard.git_relation(self.other, self.second), guard.UNRELATED)
        self.assertEqual(guard.git_relation("0" * 40, self.second), guard.UNKNOWN)

    def test_rerun_of_an_older_commit_is_refused(self):
        code, out = self.run_main(self.second, f"{self.third}\n{self.first}\n")
        self.assertEqual(code, 1)
        self.assertIn("::error::Refusing to deploy " + self.second, out)

    def test_the_newest_green_commit_deploys(self):
        self.assertEqual(self.run_main(self.third, f"{self.third}\n{self.second}\n")[0], 0)

    def test_a_queued_older_push_deploys_when_nothing_newer_succeeded(self):
        # second's run waited while third was pushed; third has not passed CI yet.
        code, out = self.run_main(self.second, f"{self.first}\n")
        self.assertEqual(code, 0)
        self.assertNotIn("::error::", out)

    def test_no_successful_run_deploys(self):
        code, out = self.run_main(self.second, "")
        self.assertEqual(code, 0)
        self.assertIn("no successful CI run", out)

    def test_rewritten_history_deploys_with_a_warning(self):
        code, out = self.run_main(self.second, f"{self.other}\n{'0' * 40}\n")
        self.assertEqual(code, 0)
        self.assertEqual(out.count("::warning::"), 2)

    def test_bad_arguments(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            self.assertEqual(guard.main(["deploy-guard.py"], io.StringIO("")), 2)
            self.assertEqual(guard.main(["deploy-guard.py", "HEAD"], io.StringIO("")), 2)


if __name__ == "__main__":
    unittest.main()
