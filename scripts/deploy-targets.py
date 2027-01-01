"""Says which parts of RecipeVault a set of changed files needs deployed: the API, the web app,
both or neither. The single home of the "deploy only what changed" rule:

  * Docs (any *.md, anywhere) deploy nothing.
  * The API deploys only for what ships in it: server/**, except the tests (server/tests/**)
    and the tools run on a PC (server/tools/**), or a change to its own deploy workflow (.github/workflows/deploy-api.yml).
  * The web app deploys only for what ships in the built SPA: src/**, public/**, the HTML
    pages at the root, the npm manifests, the Vite and TypeScript config and staticwebapp.config.json,
    or a change to its own deploy workflow (.github/workflows/deploy-web.yml).
  * Anything else (tests, e2e/, scripts, infra/, ci.yml and the other workflows) deploys nothing.

CI's `changes` job (.github/workflows/ci.yml) pipes `git diff --name-only -z <base> <head>` into
this and writes the result to $GITHUB_OUTPUT; its deploy jobs run only for a part marked true.

Input: changed paths on stdin, separated by NUL (git's -z) or by newlines.
Output: two lines, `api=true|false` and `web=true|false`.

Usage: git diff --name-only -z --no-renames A B | python3 -I scripts/deploy-targets.py
"""

import sys

API_WORKFLOW = ".github/workflows/deploy-api.yml"
WEB_WORKFLOW = ".github/workflows/deploy-web.yml"

WEB_FILES = frozenset(
    {
        "index.html",
        # MSAL's redirect bridge: a second Vite build input (vite.config.ts), shipped as its own page.
        "redirect.html",
        "privacy.html",
        "terms.html",
        "package.json",
        "package-lock.json",
        "vite.config.ts",
        "tsconfig.json",
        "staticwebapp.config.json",
    }
)
WEB_DIRS = ("src/", "public/")
NOT_IN_THE_API = ("server/tests/", "server/tools/")


def is_doc(path):
    return path.lower().endswith(".md")


def deploys_api(path):
    if path == API_WORKFLOW:
        return True
    if is_doc(path):
        return False
    return path.startswith("server/") and not path.startswith(NOT_IN_THE_API)


def deploys_web(path):
    if path == WEB_WORKFLOW:
        return True
    if is_doc(path):
        return False
    return path in WEB_FILES or path.startswith(WEB_DIRS)


def targets(paths):
    """(api, web) for the given changed paths."""
    paths = [p for p in paths if p]
    return any(deploys_api(p) for p in paths), any(deploys_web(p) for p in paths)


def split_paths(data):
    separator = "\0" if "\0" in data else "\n"
    return [p.strip("\r") for p in data.split(separator)]


def main():
    api, web = targets(split_paths(sys.stdin.read()))
    print(f"api={'true' if api else 'false'}")
    print(f"web={'true' if web else 'false'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
