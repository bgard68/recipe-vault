"""Refuses an API deploy whose .NET version is not the one the web app runs.

deploy-api.yml runs this right before it deploys. App Service starts the API with the .NET
runtime named by the web app's linuxFxVersion setting, and an app built for another version
cannot start there. The deploy replaces the old build first, so without this check a mismatch
would swap a working API for one that is down. A refusal fails the job with nothing deployed, so
the running API is left alone.

The build's version is read from the published RecipeVault.WebApi.runtimeconfig.json, which is
what `dotnet` itself reads to choose a runtime, so it is right wherever the target framework is
set (today server/Directory.Build.props).

App Service writes the setting as `dotnet|11` for .NET 11 and `DOTNETCORE|10.0` for earlier
versions; both are read, in any letter case. Anything else (empty, another stack, a container)
refuses: better a stopped deploy than a guess.

Exit 0 to deploy, 1 to refuse, 2 on bad usage.

Usage: python3 -I scripts/runtime-guard.py <publish>/RecipeVault.WebApi.runtimeconfig.json "$linuxFxVersion"
"""

import json
import re
import sys

LINUX_FX = re.compile(r"(?:dotnetcore|dotnet)\|([0-9]{1,3})(?:\.([0-9]{1,3}))?", re.IGNORECASE)
FRAMEWORK_VERSION = re.compile(r"([0-9]{1,3})\.([0-9]{1,3})\.[0-9A-Za-z.-]+")


def app_version(linux_fx):
    """(major, minor) of the web app's linuxFxVersion, or None if it names no .NET version."""
    match = LINUX_FX.fullmatch(linux_fx.strip())
    return (int(match[1]), int(match[2] or 0)) if match else None


def build_versions(config):
    """The (major, minor) of every shared framework a parsed runtimeconfig.json asks for."""
    options = config["runtimeOptions"]
    frameworks = options.get("frameworks") or [options["framework"]]
    versions = set()
    for framework in frameworks:
        match = FRAMEWORK_VERSION.fullmatch(framework["version"])
        if not match:
            raise ValueError(f"unreadable framework version {framework['version']!r}")
        versions.add((int(match[1]), int(match[2])))
    return sorted(versions)


def show(version):
    return f".NET {version[0]}.{version[1]}"


def decide(build, linux_fx):
    """Whether a build that needs the `build` versions may go to an app set to `linux_fx`.

    Returns (allow, message)."""
    needs = " and ".join(show(version) for version in build)
    app = app_version(linux_fx)
    if app is None:
        return False, (
            f"Refusing to deploy: this build needs {needs}, but the web app's linuxFxVersion is "
            f"{linux_fx!r}, which names no .NET version. The running API was left alone."
        )
    if build != [app]:
        return False, (
            f"Refusing to deploy: this build needs {needs}, but the web app runs {show(app)} "
            f"(linuxFxVersion {linux_fx!r}), so it could not start. The running API was left alone. "
            "Fix: set linuxFxVersion to the build's version in infra/main.bicep and on the web app, "
            "then re-run this job straight away (the old build cannot start on the new version). "
            "Steps: docs/setup.md, 'Move the API to another .NET version'."
        )
    return True, f"OK to deploy: this build needs {needs} and the web app runs it (linuxFxVersion {linux_fx!r})."


def main(argv):
    if len(argv) != 3:
        print("::error::usage: runtime-guard.py <runtimeconfig.json> <linuxFxVersion>")
        return 2
    try:
        with open(argv[1], encoding="utf-8") as file:
            build = build_versions(json.load(file))
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        # A missing file, or one that is not the runtimeconfig.json of a framework-dependent app
        # (json's own error is a ValueError). Unknown is refused, never guessed.
        print(f"::error::Refusing to deploy: cannot read the build's .NET version ({type(error).__name__}: {error!r})")
        return 1
    allow, message = decide(build, argv[2])
    print(message if allow else f"::error::{message}")
    return 0 if allow else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
