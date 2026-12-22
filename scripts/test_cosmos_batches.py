"""Tests for how CI splits the Cosmos DB emulator tests over its matrix jobs (the cosmos job in
.github/workflows/ci.yml, which runs scripts/cosmos-tests-in-batches.sh once per batch).

The danger is a gap: a batch added to the script but not to the matrix is left out of "the rest"
and would then run nowhere. So these tests run the real script once for each matrix entry read
from ci.yml, with stand-ins for docker and dotnet that record each test filter, and check that
every test class, a brand-new one included, is selected by exactly one blocking job. They also
check that a failed, empty or unknown batch fails its job. No emulator or .NET is needed.

Run: python3 scripts/test_cosmos_batches.py   (CI's cosmos job runs it; needs bash)
"""

import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
SCRIPT = "scripts/cosmos-tests-in-batches.sh"
NAMESPACE = "RecipeVault.CosmosTests"
# which(), not a bare "bash": on Windows the bare name can start WSL's bash instead of Git's.
BASH = shutil.which("bash")

DOCKER = """#!/usr/bin/env bash
# "docker inspect" must say the emulator is still running, or the script counts a crash.
case "$*" in *'{{.State.Status}}'*) echo running ;; esac
"""

# Records the filter. A filter containing STUB_FAIL fails STUB_FAIL_TIMES times, with the .trx in
# failed.trx; one containing STUB_EMPTY selects no tests, which dotnet test reports as success.
DOTNET = """#!/usr/bin/env bash
while [ $# -gt 0 ]; do
  case "$1" in
    --filter) filter="$2"; shift ;;
    --results-directory) results="$2"; shift ;;
    --logger) case "$2" in trx*) trx="${2#*LogFileName=}" ;; esac; shift ;;
  esac
  shift
done
echo "$filter" >>"$STUB_DIR/filters"
if [ -n "$STUB_EMPTY" ] && [[ "$filter" == *"$STUB_EMPTY"* ]]; then
  echo "No test matches the given testcase filter"
  exit 0
fi
echo "Total tests: 3"
if [ -n "$STUB_FAIL" ] && [[ "$filter" == *"$STUB_FAIL"* ]]; then
  if [ "$(grep -cF -- "$STUB_FAIL" "$STUB_DIR/filters")" -le "$STUB_FAIL_TIMES" ]; then
    cp "$STUB_DIR/failed.trx" "$results/$trx"
    exit 1
  fi
fi
"""

TRX = """<?xml version="1.0" encoding="utf-8"?>
<TestRun xmlns="http://microsoft.com/schemas/VisualStudio/TeamTest/2010"><Results>
<UnitTestResult testName="A.B" outcome="Failed"><Output><ErrorInfo><Message>{message}</Message>
</ErrorInfo></Output></UnitTestResult></Results><ResultSummary outcome="Failed">
<Counters total="3" executed="3" passed="2" failed="1" error="0" timeout="0" aborted="0" />
</ResultSummary></TestRun>"""
DROPPED = (
    "System.Net.Http.HttpRequestException : An error occurred while sending the request.\n"
    "---- System.Net.Http.HttpIOException : The response ended prematurely. (ResponseEnded)"
)
ASSERTION = "Assert.Equal() Failure: Values differ"


def read(path):
    with open(os.path.join(ROOT, path), encoding="utf-8") as file:
        return file.read()


def matrix_entries():
    """The cosmos job's matrix entries, as dicts of strings. Read as text: PyYAML may be missing."""
    job = re.search(r"^  cosmos:\n(.*?)(?=^  \S)", read(".github/workflows/ci.yml"), re.M | re.S).group(1)
    matrix = re.search(r"^        suite:\n(.*?)(?=^    \S)", job, re.M | re.S).group(1)
    entries = []
    for dash, key, value in re.findall(r"^ {10}(- |  )([a-z-]+): *(.*?) *$", matrix, re.M):
        if dash == "- ":
            entries.append({})
        entries[-1][key] = value.strip("'")
    return entries


def matches(expression, test):
    """Whether a dotnet test filter selects a test, given as a dict of its properties."""
    tokens = re.findall(r"[()&|]|[^()&|]+", expression)

    def either():
        value = both()
        while tokens and tokens[0] == "|":
            tokens.pop(0)
            value = both() or value
        return value

    def both():
        value = term()
        while tokens and tokens[0] == "&":
            tokens.pop(0)
            value = term() and value
        return value

    def term():
        token = tokens.pop(0)
        if token == "(":
            value = either()
            assert tokens.pop(0) == ")", expression
            return value
        name, operator, wanted = re.fullmatch(r"(\w+)(!=|!~|=|~)(.+)", token).groups()
        actual = test.get(name, "")
        found = wanted in actual if operator.endswith("~") else wanted == actual
        return found != operator.startswith("!")

    value = either()
    assert not tokens, expression
    return value


def run(entry, message=ASSERTION, **stub):
    """Runs the real script with a matrix entry's settings; returns (exit code, filters, output)."""
    with tempfile.TemporaryDirectory() as folder:
        for name, text in (("docker", DOCKER), ("dotnet", DOTNET), ("failed.trx", TRX.format(message=message))):
            path = os.path.join(folder, name)
            with open(path, "w", encoding="utf-8", newline="\n") as file:
                file.write(text)
            os.chmod(path, 0o755)
        env = {k: v for k, v in os.environ.items() if not k.startswith(("COSMOS_", "GITHUB_"))}
        env.update(
            PATH=folder + os.pathsep + env["PATH"],
            COSMOS_EMULATOR_KEY="unused",
            COSMOS_TEST_LOG_DIR=folder.replace("\\", "/") + "/logs",
            COSMOS_TEST_BATCH=entry.get("batch", ""),
            COSMOS_TEST_EXCLUDE=entry.get("exclude", ""),
            COSMOS_TEST_ONLY=entry.get("only", ""),
            COSMOS_RETRY_CONNECTION_ERRORS=entry.get("retry", ""),
            STUB_DIR=folder.replace("\\", "/"),
            STUB_FAIL=stub.get("fail", ""),
            STUB_FAIL_TIMES=str(stub.get("times", 99)),
            STUB_EMPTY=stub.get("empty", ""),
        )
        done = subprocess.run(
            [BASH, SCRIPT], cwd=ROOT, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            encoding="utf-8", errors="replace", timeout=120,
        )
        filters = []
        if os.path.exists(os.path.join(folder, "filters")):
            with open(os.path.join(folder, "filters"), encoding="utf-8") as file:
                filters = file.read().splitlines()
        return done.returncode, filters, done.stdout


ENTRIES = matrix_entries()
BLOCKING = [e for e in ENTRIES if e["non-blocking"] != "true"]
LARGE = [e for e in ENTRIES if e["non-blocking"] == "true"]


class MatrixTests(unittest.TestCase):
    def test_every_test_class_runs_in_exactly_one_blocking_job(self):
        folder = os.path.join(ROOT, "server", "tests", "RecipeVault.CosmosTests")
        classes = {"BrandNewTests"}
        for name in os.listdir(folder):
            if name.endswith(".cs"):
                classes.update(re.findall(r"\bclass (\w+Tests)\b", read(os.path.join(folder, name))))
        # The scan itself must work, or an empty list would pass.
        self.assertIn("CosmosRecipePagesTests", classes)

        filters = {}
        for entry in ENTRIES:
            code, used, output = run(entry)
            self.assertEqual(code, 0, output)
            self.assertEqual(len(used), 1, f"{entry['name']} must run one batch: {used}")
            filters[entry["name"]] = used[0]
        for name in sorted(classes):
            for large in (False, True):
                test = {"Category": "CosmosEmulator", "FullyQualifiedName": f"{NAMESPACE}.{name}.A_test"}
                if large:
                    test["EmulatorLargeBatch"] = "true"
                chosen = [e["name"] for e in ENTRIES if matches(filters[e["name"]], test)]
                self.assertEqual(len(chosen), 1, f"{name}, large={large}: run by {chosen}")
                self.assertEqual(chosen[0] in [e["name"] for e in LARGE], large, f"{name}: run by {chosen}")

    def test_the_jobs_together_run_the_same_batches_as_one_whole_run(self):
        whole = dict(BLOCKING[0], batch="")
        code, filters, output = run(whole)
        self.assertEqual(code, 0, output)
        self.assertEqual(filters, [f for entry in BLOCKING for f in run(entry)[1]])

    def test_every_blocking_job_has_the_same_rules_and_its_own_log_artifact(self):
        self.assertEqual({(e["exclude"], e["only"], e["retry"], e["non-blocking"]) for e in BLOCKING},
                         {("EmulatorLargeBatch!=true", "", "1", "false")})
        self.assertTrue(all(e["batch"] for e in BLOCKING))
        self.assertEqual(len(LARGE), 1)
        self.assertEqual(len({e["logs"] for e in ENTRIES}), len(ENTRIES))


class FailureTests(unittest.TestCase):
    def test_a_failing_test_fails_its_job_without_a_retry(self):
        for entry in ENTRIES:
            code, filters, output = run(entry, fail="Category")
            self.assertEqual((code, len(filters)), (1, 1), output)

    def test_a_batch_with_no_tests_fails_its_job(self):
        for entry in ENTRIES:
            code, _, output = run(entry, empty="Category")
            self.assertEqual(code, 1, output)

    def test_an_emulator_fault_is_retried_once_in_a_blocking_job_only(self):
        for entry in (BLOCKING[0], BLOCKING[-1]):
            code, filters, output = run(entry, DROPPED, fail="Category", times=1)
            self.assertEqual((code, len(filters)), (0, 2), output)
            code, filters, output = run(entry, DROPPED, fail="Category")
            self.assertEqual((code, len(filters)), (1, 2), output)
        code, filters, output = run(LARGE[0], DROPPED, fail="Category", times=1)
        self.assertEqual((code, len(filters)), (1, 1), output)

    def test_a_batch_the_script_does_not_have_fails(self):
        code, filters, output = run(dict(BLOCKING[0], batch="NoSuchTests"))
        self.assertEqual((code, filters), (1, []), output)

    def test_one_failed_batch_fails_a_whole_run(self):
        code, filters, output = run(dict(BLOCKING[0], batch=""), fail="(FullyQualifiedName~RecipeVault.CosmosTests.SampleSeedingTests.")
        self.assertEqual((code, len(filters)), (1, len(BLOCKING)), output)


if __name__ == "__main__":
    unittest.main()
