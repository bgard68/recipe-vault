"""Fails when `dotnet list package --vulnerable` found a NuGet package with a known advisory.

.github/workflows/nuget-audit.yml runs this over one report per project. It is needed because
`dotnet list package --vulnerable` exits 0 whether or not it finds anything.

It also fails when a report cannot be trusted to be complete, since a check that looked at
nothing must not read as "nothing found": a problem the command reported, a report with no
project, or one that did not ask nuget.org (a source without advisory data finds nothing and
says nothing).

Exit 0 when there is nothing to report, 1 when there is, 2 on bad usage.

Usage: dotnet list <project> package --vulnerable --include-transitive --no-restore \\
           --format json --output-version 1 > report.json
       python3 -I scripts/nuget-vulnerabilities.py report.json [more.json ...]
"""

import json
import re
import sys

ADVISORY_SOURCE = "https://api.nuget.org/v3/index.json"
KINDS = (("topLevelPackages", "direct"), ("transitivePackages", "indirect"))


def one_line(text):
    """Report text on one log line, so nothing in it can start a workflow command of its own."""
    return " ".join(str(text).split())


def project_name(path):
    return re.split(r"[\\/]", path)[-1].removesuffix(".csproj")


def read(report):
    """(findings, problems) of one parsed report.

    findings: {(package, version, severity, advisory URL): {"RecipeVault.WebApi (indirect)", ...}}"""
    findings = {}
    # Not relied on for a failed restore: nuget-audit.yml restores each project just before the list
    # command, and a restore that fails stops the job there.
    problems = [f"{project_name(p.get('project', ''))}: {p['text']}" for p in report.get("problems", [])]
    if ADVISORY_SOURCE not in report.get("sources", []):
        problems.append(f"a report did not ask {ADVISORY_SOURCE} for advisories")
    if not report.get("projects"):
        problems.append("a report covers no project")
    for project in report.get("projects", []):
        for framework in project.get("frameworks", []):
            for key, kind in KINDS:
                for package in framework.get(key, []):
                    for advisory in package.get("vulnerabilities", []):
                        found = (package["id"], package["resolvedVersion"], advisory["severity"], advisory["advisoryurl"])
                        findings.setdefault(found, set()).add(f"{project_name(project['path'])} ({kind})")
    return findings, problems


def main(argv):
    if len(argv) < 2:
        print("::error::usage: nuget-vulnerabilities.py <report.json> [more.json ...]")
        return 2
    findings = {}
    problems = []
    for path in argv[1:]:
        # A report that is not JSON of the expected shape raises, which fails the job too.
        with open(path, encoding="utf-8-sig") as file:
            found, trouble = read(json.load(file))
        problems += trouble
        for key, projects in found.items():
            findings.setdefault(key, set()).update(projects)
    for problem in problems:
        print(f"::error::Not checked completely: {one_line(problem)}")
    for (package, version, severity, url), projects in sorted(findings.items()):
        where = ", ".join(sorted(projects))
        print("::error::" + one_line(f"{package} {version}: {severity}, {url} - in {where}"))
    if findings:
        print(
            "To fix: update the package. For an indirect one, update the package that brings it in, or "
            "add a direct reference to a fixed version (as RecipeVault.WebApi.csproj does for "
            "Microsoft.Bcl.Cryptography). `dotnet nuget why <project> <package>` shows what brings it in."
        )
    if findings or problems:
        return 1
    print(f"No known vulnerable NuGet package, direct or indirect, in {len(argv) - 1} report(s).")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
