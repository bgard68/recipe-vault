"""Says whether a failed Cosmos DB test batch failed ONLY because the emulator dropped a connection.

scripts/cosmos-tests-in-batches.sh calls this on a failed batch's .trx file, and re-runs the batch
once, on a fresh emulator, only when this exits 0. The Linux emulator sometimes closes a connection
mid-response on GitHub's runners; the client then fails with
    System.Net.Http.HttpIOException : The response ended prematurely. (ResponseEnded)
That is the emulator, not the code under test: our code is the client, so a bug of ours shows up
as a wrong result or another exception, never as the server hanging up.

Exit 0 (retry) only when ALL of these hold:
  * the file parses as a .trx and lists at least one test result;
  * at least one test failed;
  * every result is Passed, Failed or NotExecuted (no Error, Timeout, Aborted and so on);
  * the summary counts no errors, timeouts or aborts, and its failed count matches the results;
  * every failed test's error message names both HttpIOException and (ResponseEnded).
Anything else exits 1 (do not retry), with the reason printed. The test results are read from the
.trx, never from console output, which a test or the emulator could print anything into.

The reason is printed on one line with every control character (CR, LF and the rest) and Unicode
line separator replaced by a space, because the batch script puts it in a GitHub ::warning::
line: a line break in a test name or message must not start a new workflow command.

Usage: python3 trx-only-connection-errors.py <file.trx>
"""

import sys
import unicodedata
import xml.etree.ElementTree as ET

NS = {"t": "http://microsoft.com/schemas/VisualStudio/TeamTest/2010"}
ALLOWED_OUTCOMES = {"Passed", "Failed", "NotExecuted"}
MARKERS = ("HttpIOException", "(ResponseEnded)")


def verdict(path):
    """Returns (retry, reason)."""
    try:
        root = ET.parse(path).getroot()
    except (OSError, ET.ParseError) as error:
        # A missing or truncated .trx means the test host itself died: not a known emulator drop.
        return False, f"cannot read {path}: {error}"

    results = root.findall(".//t:Results/t:UnitTestResult", NS)
    if not results:
        return False, "the .trx lists no test results"

    failed = []
    for result in results:
        outcome = result.get("outcome", "")
        name = result.get("testName", "?")
        if outcome not in ALLOWED_OUTCOMES:
            return False, f"{name} has outcome {outcome!r}"
        if outcome == "Failed":
            message = result.findtext("t:Output/t:ErrorInfo/t:Message", default="", namespaces=NS)
            if not all(marker in message for marker in MARKERS):
                first_line = message.strip().splitlines()[0] if message.strip() else "(no message)"
                return False, f"{name} failed with something else: {first_line}"
            failed.append(name)

    if not failed:
        return False, "no test failed"

    counters = root.find(".//t:ResultSummary/t:Counters", NS)
    if counters is None:
        return False, "the .trx has no result counters"
    for counter in ("error", "timeout", "aborted"):
        if counters.get(counter, "0") != "0":
            return False, f"the summary counts {counter}={counters.get(counter)}"
    if counters.get("failed") != str(len(failed)):
        return False, f"the summary counts failed={counters.get('failed')}, the results {len(failed)}"

    return True, f"{len(failed)} failed, all with the emulator's dropped connection: " + ", ".join(failed)


def one_line(text):
    """Text safe for one log or workflow-command line: control characters and line separators
    (str.splitlines breaks on all of them, and so may a log reader) become spaces."""
    return "".join(" " if unicodedata.category(c) in ("Cc", "Zl", "Zp") else c for c in text)


def main(argv):
    if len(argv) != 2:
        print("usage: trx-only-connection-errors.py <file.trx>", file=sys.stderr)
        return 2
    retry, reason = verdict(argv[1])
    print(one_line(reason))
    return 0 if retry else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
