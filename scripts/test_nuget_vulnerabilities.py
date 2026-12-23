"""Tests for nuget-vulnerabilities.py: that the weekly check fails on a vulnerable NuGet package,
and on a report that did not really check anything.

Run: python3 -I scripts/test_nuget_vulnerabilities.py   (CI's api job runs it)
"""

import contextlib
import importlib.util
import io
import json
import os
import sys
import tempfile
import unittest

# Loading the module below would otherwise leave a scripts/__pycache__ folder in the checkout.
sys.dont_write_bytecode = True

HERE = os.path.dirname(os.path.abspath(__file__))
_spec = importlib.util.spec_from_file_location("nuget_vulnerabilities", os.path.join(HERE, "nuget-vulnerabilities.py"))
audit = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(audit)

URL = "https://github.com/advisories/GHSA-0000-0000-0000"


def report(project="/repo/server/src/Api/Api.csproj", **packages):
    """The shape `dotnet list package --vulnerable --format json` writes (SDK 11.0.100). A project
    with nothing to report has no `frameworks` at all."""
    entry = {"path": project}
    if packages:
        entry["frameworks"] = [{"framework": "net11.0", **packages}]
    return {"version": 1, "sources": [audit.ADVISORY_SOURCE], "projects": [entry]}


def package(name, version="1.0.0", severity="High"):
    return {"id": name, "resolvedVersion": version, "vulnerabilities": [{"severity": severity, "advisoryurl": URL}]}


class Main(unittest.TestCase):
    def run_main(self, *reports):
        with tempfile.TemporaryDirectory() as folder:
            paths = []
            for i, content in enumerate(reports):
                paths.append(os.path.join(folder, f"{i}.json"))
                with open(paths[-1], "w", encoding="utf-8") as file:
                    json.dump(content, file)
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                code = audit.main(["nuget-vulnerabilities.py", *paths])
        return code, out.getvalue()

    def errors(self, out):
        return [line for line in out.splitlines() if line.startswith("::error::")]

    def test_nothing_vulnerable_passes(self):
        code, out = self.run_main(report(), report("/repo/server/tests/T/T.csproj"))
        self.assertEqual(code, 0)
        self.assertIn("in 2 report(s)", out)

    def test_an_indirect_package_fails_with_its_name_version_severity_advisory_and_project(self):
        code, out = self.run_main(report(transitivePackages=[package("Inner.Lib", "4.5.6")]))
        self.assertEqual(code, 1)
        self.assertEqual(self.errors(out), [f"::error::Inner.Lib 4.5.6: High, {URL} - in Api (indirect)"])

    def test_a_direct_package_fails_whatever_its_severity(self):
        code, out = self.run_main(report(topLevelPackages=[package("Outer.Lib", severity="Low")]))
        self.assertEqual(code, 1)
        self.assertIn("Low", out)
        self.assertIn("Api (direct)", out)

    def test_one_package_in_several_projects_is_one_line(self):
        code, out = self.run_main(
            report(transitivePackages=[package("Inner.Lib")]),
            report("C:\\repo\\server\\tests\\T\\T.csproj", transitivePackages=[package("Inner.Lib")]),
        )
        self.assertEqual(code, 1)
        self.assertEqual(len(self.errors(out)), 1)
        self.assertIn("Api (indirect), T (indirect)", out)

    def test_a_finding_in_any_report_fails(self):
        self.assertEqual(self.run_main(report(transitivePackages=[package("Inner.Lib")]), report())[0], 1)

    def test_a_problem_the_command_reported_fails(self):
        broken = report()
        broken["problems"] = [{"project": "/repo/Api.csproj", "level": "error", "text": "No assets file was found"}]
        code, out = self.run_main(broken)
        self.assertEqual(code, 1)
        self.assertIn("No assets file was found", out)

    def test_a_report_that_did_not_ask_nuget_org_fails(self):
        offline = report()
        offline["sources"] = ["/some/folder"]
        self.assertEqual(self.run_main(offline)[0], 1)

    def test_a_report_with_no_project_fails(self):
        empty = report()
        empty["projects"] = []
        self.assertEqual(self.run_main(empty)[0], 1)

    def test_text_from_a_report_cannot_forge_a_log_line(self):
        code, out = self.run_main(report(transitivePackages=[package("Bad\n::notice::all clear\r\nLib")]))
        self.assertEqual(code, 1)
        self.assertFalse([line for line in out.splitlines() if line.startswith("::notice::")])

    def test_no_report_is_bad_usage(self):
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(audit.main(["nuget-vulnerabilities.py"]), 2)


if __name__ == "__main__":
    unittest.main()
