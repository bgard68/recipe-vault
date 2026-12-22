"""Says whether a failed Cosmos DB test batch failed ONLY because of the emulator, not the code.

scripts/cosmos-tests-in-batches.sh calls this on a failed batch's .trx file, and re-runs the batch
once, on a fresh emulator, only when this exits 0. Three emulator faults are recognised:

1. A dropped connection. The Linux emulator sometimes closes a connection mid-response on
   GitHub's runners; the client then fails with
       System.Net.Http.HttpIOException : The response ended prematurely. (ResponseEnded)
2. A request the emulator timed out (CI run 50777740731, Concurrent_writes_are_all_kept). The
   Cosmos client throws it, so it reaches the test as an exception, not an assertion:
       Microsoft.Azure.Cosmos.CosmosException : Response status code does not indicate success:
           RequestTimeout (408)
   A test that READS a 408 status and asserts on it fails with an assertion message instead
   ("Expected: ... Actual: RequestTimeout"): that stays a failure. So does any message that starts
   with "Assert.", even one quoting a fault's text (Assert.Throws appends the exception it got).
3. A crash. The emulator process dies ("Last Chance", container exit code 1). The test running at
   that moment loses its connection, and every later test cannot connect at all:
       HttpRequestException : The SSL connection could not be established ...
           IOException : Received an unexpected EOF or 0 bytes from the transport stream.
       HttpRequestException : Connection refused (localhost:8081)
   These two count ONLY with --emulator-crashed, which the batch script passes only when Docker
   itself reports the emulator container as exited or dead after the batch. Without that, a
   refused connection could be anything, and it is not retried.

Either way that is the emulator, not the code under test: our code is the client, so a bug of
ours shows up as a wrong result or another exception, never as the server hanging up or going
away.

Exit 0 (retry) only when ALL of these hold:
  * the file parses as a .trx and lists at least one test result;
  * at least one test failed;
  * every result is Passed, Failed or NotExecuted (no Error, Timeout, Aborted and so on);
  * the summary counts no errors, timeouts or aborts, and its failed count matches the results;
  * every failed test's error message matches one of the faults above (the crash ones only with
    --emulator-crashed) and does not start with "Assert.". One assertion or other failure
    anywhere means no retry.
Anything else exits 1 (do not retry), with the reason printed. The test results are read from the
.trx, never from console output, which a test or the emulator could print anything into.

The reason is printed on one line with every control character (CR, LF and the rest) and Unicode
line separator replaced by a space, because the batch script puts it in a GitHub ::warning::
line: a line break in a test name or message must not start a new workflow command.

Usage: python3 trx-only-connection-errors.py [--emulator-crashed] <file.trx>
"""

import sys
import unicodedata
import xml.etree.ElementTree as ET

NS = {"t": "http://microsoft.com/schemas/VisualStudio/TeamTest/2010"}
ALLOWED_OUTCOMES = {"Passed", "Failed", "NotExecuted"}

# Each fault: every marker must appear in the failed test's error message.
DROPPED_CONNECTION = ("HttpIOException", "(ResponseEnded)")
TIMED_OUT = ("Microsoft.Azure.Cosmos.CosmosException",
             "Response status code does not indicate success: RequestTimeout (408)")
CRASH_FAULTS = (
    ("HttpRequestException", "The SSL connection could not be established",
     "Received an unexpected EOF or 0 bytes from the transport stream"),
    ("HttpRequestException", "SocketException", "Connection refused"),
)


def is_assertion(message):
    """xUnit's own assertion failures start with the assertion's name ("Assert.Equal() Failure").
    A thrown exception's message starts with its type instead."""
    return message.lstrip().startswith("Assert.")


def matches(message, markers):
    return not is_assertion(message) and all(marker in message for marker in markers)


def verdict(path, emulator_crashed=False):
    """Returns (retry, reason)."""
    try:
        root = ET.parse(path).getroot()
    except (OSError, ET.ParseError) as error:
        # A missing or truncated .trx means the test host itself died: not a known emulator fault.
        return False, f"cannot read {path}: {error}"

    results = root.findall(".//t:Results/t:UnitTestResult", NS)
    if not results:
        return False, "the .trx lists no test results"

    faults = (DROPPED_CONNECTION, TIMED_OUT) + (CRASH_FAULTS if emulator_crashed else ())
    failed = []
    for result in results:
        outcome = result.get("outcome", "")
        name = result.get("testName", "?")
        if outcome not in ALLOWED_OUTCOMES:
            return False, f"{name} has outcome {outcome!r}"
        if outcome == "Failed":
            message = result.findtext("t:Output/t:ErrorInfo/t:Message", default="", namespaces=NS)
            if not any(matches(message, fault) for fault in faults):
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

    cause = "an emulator crash" if emulator_crashed else "the emulator's dropped connection or timeout"
    return True, f"{len(failed)} failed, all from {cause}: " + ", ".join(failed)


def one_line(text):
    """Text safe for one log or workflow-command line: control characters and line separators
    (str.splitlines breaks on all of them, and so may a log reader) become spaces."""
    return "".join(" " if unicodedata.category(c) in ("Cc", "Zl", "Zp") else c for c in text)


def main(argv):
    args = argv[1:]
    emulator_crashed = False
    if args[:1] == ["--emulator-crashed"]:
        emulator_crashed = True
        args = args[1:]
    if len(args) != 1:
        print("usage: trx-only-connection-errors.py [--emulator-crashed] <file.trx>", file=sys.stderr)
        return 2
    retry, reason = verdict(args[0], emulator_crashed)
    print(one_line(reason))
    return 0 if retry else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
