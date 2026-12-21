"""Refuses a deploy that would put older code over newer code already in production.

The deploy workflows (deploy-api.yml, deploy-web.yml) run this right before they deploy. It
fails the deploy when this commit is an ancestor of a newer commit whose CI run on main already
succeeded. That happens when an older CI run is re-run:

  * "Re-run failed jobs" reuses the old run's `changes` outputs, so it would deploy the old
    commit over whatever a newer green run deployed since.
  * "Re-run all jobs" diffs from the newest green run's commit to this older one, and would
    deploy that part backwards.

A refusal FAILS the job (never skips it), so the re-run never succeeds and never becomes the
base that a later run counts its changes from: nothing the newer code needs is lost.

Allowed:
  * no successful run yet;
  * a successful run of this same commit (a re-run of the newest green commit);
  * successful runs only of older commits (the normal case, including a push run that waited
    while a newer push was made: nothing newer has succeeded, so this is still the newest
    code to reach production);
  * a successful commit that is not in this history, or is unrelated to it (main was
    force-pushed): allowed with a warning, because there is no order to compare.

Input: the head SHAs of recent successful CI runs on main, one per line, on stdin.
Argument: the commit about to be deployed (GITHUB_SHA).
Exit 0 to deploy, 1 to refuse, 2 on bad usage. Needs the repository history (fetch-depth: 0).

Usage: gh run list ... --json headSha --jq '.[].headSha' | python3 -I scripts/deploy-guard.py "$GITHUB_SHA"
"""

import re
import subprocess
import sys

SHA = re.compile(r"[0-9a-f]{40}")

# How a successful run's commit relates to the commit being deployed.
SAME = "same"
NEWER = "newer"  # the deployed commit is an ancestor of it: deploying would go backwards
OLDER = "older"  # it is an ancestor of the deployed commit: the normal case
UNRELATED = "unrelated"  # neither is an ancestor of the other (history rewritten)
UNKNOWN = "unknown"  # not a commit in this history


def decide(current, successful, relation):
    """Whether to deploy `current`, given the SHAs of successful runs and a function that says
    how one of them relates to `current` (one of the constants above).

    Returns (allow, errors, warnings): lists of messages to print."""
    errors = []
    warnings = []
    for sha in dict.fromkeys(successful):  # de-duplicated, order kept
        if not SHA.fullmatch(sha):
            warnings.append(f"Ignored a successful run's head SHA that is not a full SHA: {sha!r}")
            continue
        rel = relation(sha, current)
        if rel == NEWER:
            errors.append(
                f"Refusing to deploy {current}: the newer commit {sha} already passed CI on main, "
                "so this would put older code over newer code (a re-run of an older run). "
                "Nothing is lost: a failed run is never a base, so the next push run still "
                "deploys these changes. To redeploy now, use Actions > CI > Run workflow on main "
                "with deploy set."
            )
        elif rel == UNRELATED:
            warnings.append(
                f"Successful commit {sha} and {current} are not ancestors of each other "
                "(main was rewritten?); cannot tell which is newer, deploying anyway."
            )
        elif rel == UNKNOWN:
            warnings.append(
                f"Successful commit {sha} is not in this history (main was rewritten?); "
                "cannot tell which is newer, deploying anyway."
            )
    return not errors, errors, warnings


def git_relation(sha, current):
    """How `sha` relates to `current`, from the local git history."""
    if sha == current:
        return SAME
    for commit in (sha, current):
        # cat-file -e exits non-zero, printing nothing with -e, for an object that is not here.
        if subprocess.run(["git", "cat-file", "-e", f"{commit}^{{commit}}"], capture_output=True).returncode != 0:
            return UNKNOWN
    if is_ancestor(current, sha):
        return NEWER
    if is_ancestor(sha, current):
        return OLDER
    return UNRELATED


def is_ancestor(a, b):
    result = subprocess.run(["git", "merge-base", "--is-ancestor", a, b], capture_output=True, text=True)
    if result.returncode in (0, 1):
        return result.returncode == 0
    # Any other exit is git failing, not an answer: stop rather than guess.
    raise RuntimeError(f"git merge-base --is-ancestor failed ({result.returncode}): {result.stderr.strip()}")


def main(argv, stdin):
    if len(argv) != 2 or not SHA.fullmatch(argv[1]):
        print("::error::usage: deploy-guard.py <full commit SHA being deployed>")
        return 2
    current = argv[1]
    successful = [line.strip() for line in stdin.read().splitlines() if line.strip()]
    allow, errors, warnings = decide(current, successful, git_relation)
    for message in warnings:
        print(f"::warning::{message}")
    for message in errors:
        print(f"::error::{message}")
    if allow:
        if successful:
            print(f"OK to deploy {current}: no newer commit has passed CI on main.")
        else:
            print(f"OK to deploy {current}: no successful CI run on main yet.")
    return 0 if allow else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv, sys.stdin))
