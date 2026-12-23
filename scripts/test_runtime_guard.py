"""Tests for runtime-guard.py: the check, run right before each API deploy, that refuses a build
whose .NET version is not the one the web app runs.

Run: python3 -I scripts/test_runtime_guard.py   (CI's changes job runs it)
"""

import contextlib
import importlib.util
import io
import json
import os
import re
import sys
import tempfile
import unittest

# Loading the module below would otherwise leave a scripts/__pycache__ folder in the checkout.
sys.dont_write_bytecode = True

HERE = os.path.dirname(os.path.abspath(__file__))
_spec = importlib.util.spec_from_file_location("runtime_guard", os.path.join(HERE, "runtime-guard.py"))
guard = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(guard)


def config(*versions):
    """What `dotnet publish` writes for a web app: one entry per shared framework."""
    names = ("Microsoft.NETCore.App", "Microsoft.AspNetCore.App")
    return {"runtimeOptions": {"frameworks": [{"name": n, "version": v} for n, v in zip(names, versions)]}}


class AppVersion(unittest.TestCase):
    def test_both_formats_in_any_case(self):
        for text, version in (
            ("dotnet|11", (11, 0)),
            ("DOTNET|11.0", (11, 0)),
            ("DOTNETCORE|10.0", (10, 0)),
            ("dotnetcore|8.0", (8, 0)),
            ("dotnet|11\r\n", (11, 0)),  # az on Windows ends its output with CR LF
        ):
            with self.subTest(text=text):
                self.assertEqual(guard.app_version(text), version)

    def test_anything_else_is_no_version(self):
        for text in ("", "None", "dotnet", "dotnet|", "dotnet|eleven", "NODE|22-lts", "DOCKER|x/y:11", "11", "xdotnet|11", "dotnet|11|12"):
            with self.subTest(text=text):
                self.assertIsNone(guard.app_version(text))


class BuildVersions(unittest.TestCase):
    def test_the_frameworks_of_a_web_app(self):
        self.assertEqual(guard.build_versions(config("11.0.0", "11.0.0")), [(11, 0)])
        self.assertEqual(guard.build_versions(config("11.0.0-rc.1.25451.107", "11.0.0")), [(11, 0)])

    def test_a_single_framework(self):
        single = {"runtimeOptions": {"framework": {"name": "Microsoft.NETCore.App", "version": "10.0.0"}}}
        self.assertEqual(guard.build_versions(single), [(10, 0)])

    def test_frameworks_that_differ_are_all_reported(self):
        self.assertEqual(guard.build_versions(config("11.0.0", "10.0.0")), [(10, 0), (11, 0)])


class Decide(unittest.TestCase):
    def test_the_same_version_deploys(self):
        self.assertTrue(guard.decide([(11, 0)], "dotnet|11")[0])
        self.assertTrue(guard.decide([(10, 0)], "DOTNETCORE|10.0")[0])

    def test_a_newer_build_is_refused_naming_both_versions(self):
        allow, message = guard.decide([(11, 0)], "DOTNETCORE|10.0")
        self.assertFalse(allow)
        self.assertIn(".NET 11.0", message)
        self.assertIn(".NET 10.0", message)
        self.assertIn("left alone", message)

    def test_an_older_build_is_refused(self):
        self.assertFalse(guard.decide([(10, 0)], "dotnet|11")[0])

    def test_a_build_that_needs_two_versions_is_refused(self):
        self.assertFalse(guard.decide([(10, 0), (11, 0)], "dotnet|11")[0])

    def test_an_unreadable_setting_is_refused_on_one_log_line(self):
        allow, message = guard.decide([(11, 0)], "x\n::warning::forged")
        self.assertFalse(allow)
        self.assertNotIn("\n", message)


class Main(unittest.TestCase):
    def run_main(self, text, linux_fx):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "app.runtimeconfig.json")
            if text is not None:
                with open(path, "w", encoding="utf-8") as file:
                    file.write(text)
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                code = guard.main(["runtime-guard.py", path, linux_fx])
        return code, out.getvalue()

    def test_match_and_mismatch(self):
        text = json.dumps(config("11.0.0", "11.0.0"))
        self.assertEqual(self.run_main(text, "dotnet|11")[0], 0)
        code, out = self.run_main(text, "DOTNETCORE|10.0")
        self.assertEqual(code, 1)
        self.assertTrue(out.startswith("::error::Refusing to deploy"))

    def test_a_build_whose_version_cannot_be_read_is_refused(self):
        self_contained = '{"runtimeOptions": {"includedFrameworks": []}}'
        bad_version = json.dumps(config("latest"))
        for text in (None, "", "not json", "[]", "{}", self_contained, bad_version):
            with self.subTest(text=text):
                code, out = self.run_main(text, "dotnet|11")
                self.assertEqual(code, 1)
                self.assertIn("cannot read the build's .NET version", out)

    def test_bad_arguments(self):
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(guard.main(["runtime-guard.py"]), 2)


class Workflow(unittest.TestCase):
    def test_the_deploy_runs_the_guard_before_it_deploys(self):
        with open(os.path.join(HERE, "..", ".github", "workflows", "deploy-api.yml"), encoding="utf-8") as file:
            steps = re.split(r"\n      - name: ", file.read())
        guards = [i for i, step in enumerate(steps) if "\n          python3 -I scripts/runtime-guard.py " in step]
        deploys = [i for i, step in enumerate(steps) if "uses: azure/webapps-deploy@" in step]
        self.assertEqual((len(guards), len(deploys)), (1, 1))
        self.assertLess(guards[0], deploys[0])


if __name__ == "__main__":
    unittest.main()
