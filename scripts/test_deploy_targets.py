"""Tests for deploy-targets.py: the rule that decides which part of RecipeVault a push deploys.
Docs deploy nothing, an API change deploys only the API, a web change deploys only the web app.

Run: python3 -I scripts/test_deploy_targets.py   (CI's changes job runs it before using the rule)
"""

import contextlib
import importlib.util
import io
import os
import sys
import unittest

# Loading the module below would otherwise leave a scripts/__pycache__ folder in the checkout.
sys.dont_write_bytecode = True

HERE = os.path.dirname(os.path.abspath(__file__))
_spec = importlib.util.spec_from_file_location("deploy_targets", os.path.join(HERE, "deploy-targets.py"))
deploy_targets = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(deploy_targets)


def targets(*paths):
    return deploy_targets.targets(paths)


class DeployTargets(unittest.TestCase):
    def test_docs_deploy_nothing(self):
        self.assertEqual(targets("README.md", "docs/setup.md", "server/README.md", "src/notes.md"), (False, False))
        self.assertEqual(targets("docs/diagram.png", "LICENSE"), (False, False))

    def test_api_source_deploys_only_the_api(self):
        self.assertEqual(targets("server/src/RecipeVault.WebApi/Program.cs"), (True, False))
        self.assertEqual(targets("server/global.json"), (True, False))
        self.assertEqual(targets("server/Directory.Packages.props"), (True, False))

    def test_api_tests_deploy_nothing(self):
        self.assertEqual(targets("server/tests/RecipeVault.UnitTests/RecipeTests.cs"), (False, False))

    def test_the_tools_run_on_a_pc_deploy_nothing(self):
        self.assertEqual(targets("server/tools/RecipeVault.DataCopy/Program.cs"), (False, False))
        self.assertEqual(targets("server/toolset.props"), (True, False))
        self.assertEqual(targets("server/tools/a.cs", "server/src/a.cs"), (True, False))

    def test_web_source_deploys_only_the_web_app(self):
        for path in (
            "src/App.tsx",
            "public/favicon.svg",
            "index.html",
            "redirect.html",
            "privacy.html",
            "terms.html",
            "package.json",
            "package-lock.json",
            "vite.config.ts",
            "tsconfig.json",
            "staticwebapp.config.json",
        ):
            with self.subTest(path=path):
                self.assertEqual(targets(path), (False, True))

    def test_each_deploy_workflow_deploys_its_own_part(self):
        self.assertEqual(targets(".github/workflows/deploy-api.yml"), (True, False))
        self.assertEqual(targets(".github/workflows/deploy-web.yml"), (False, True))

    def test_tests_scripts_infra_and_shared_ci_deploy_nothing(self):
        for path in (
            "test/format.test.mjs",
            "e2e/app.spec.ts",
            "e2e/tsconfig.json",
            "scripts/deploy-targets.py",
            "infra/main.bicep",
            "infra/bicepconfig.json",
            ".github/workflows/ci.yml",
            ".github/workflows/keep-warm.yml",
            "eslint.config.js",
            "playwright.config.ts",
        ):
            with self.subTest(path=path):
                self.assertEqual(targets(path), (False, False))

    def test_prefixes_must_be_whole_directories(self):
        # "srcfoo/" is not src/, "server-notes/" is not server/.
        self.assertEqual(targets("srcfoo/a.ts", "server-notes/a.cs", "public-x/a.png"), (False, False))
        self.assertEqual(targets("sub/index.html", "sub/package.json"), (False, False))

    def test_a_mixed_change_deploys_both(self):
        self.assertEqual(targets("docs/setup.md", "src/App.tsx", "server/src/a.cs"), (True, True))

    def test_nothing_changed_deploys_nothing(self):
        self.assertEqual(targets(), (False, False))
        self.assertEqual(targets(""), (False, False))


class CommandLine(unittest.TestCase):
    def run_main(self, data):
        out = io.StringIO()
        old_stdin = sys.stdin
        sys.stdin = io.StringIO(data)
        try:
            with contextlib.redirect_stdout(out):
                code = deploy_targets.main()
        finally:
            sys.stdin = old_stdin
        return code, out.getvalue()

    def test_reads_nul_separated_paths(self):
        # git diff -z: a path with a newline in it stays one path.
        self.assertEqual(self.run_main("server/src/a.cs\0docs/x.md\0"), (0, "api=true\nweb=false\n"))
        self.assertEqual(self.run_main("docs/a\nsrc/b.md\0"), (0, "api=false\nweb=false\n"))

    def test_reads_newline_separated_paths(self):
        self.assertEqual(self.run_main("src/App.tsx\r\nREADME.md\n"), (0, "api=false\nweb=true\n"))

    def test_empty_input(self):
        self.assertEqual(self.run_main(""), (0, "api=false\nweb=false\n"))


if __name__ == "__main__":
    unittest.main()
