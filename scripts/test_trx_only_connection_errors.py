"""Tests for trx-only-connection-errors.py: the rule that decides whether CI may retry a Cosmos DB
test batch. Only a batch whose every failure is an emulator fault (a dropped connection, a thrown
408 timeout, or with a Docker-reported crash the connection errors it leaves) may be retried;
each case below that must NOT retry is a way a real failure could otherwise be hidden.

Run: python3 scripts/test_trx_only_connection_errors.py   (CI's cosmos job runs it)
"""

import contextlib
import importlib.util
import io
import os
import sys
import tempfile
import unittest

# Loading the module below would otherwise leave a scripts/__pycache__ folder in the checkout.
sys.dont_write_bytecode = True

HERE = os.path.dirname(os.path.abspath(__file__))
_spec = importlib.util.spec_from_file_location("trx_check", os.path.join(HERE, "trx-only-connection-errors.py"))
trx_check = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(trx_check)

DROPPED = (
    "System.Net.Http.HttpRequestException : An error occurred while sending the request.\n"
    "---- System.Net.Http.HttpIOException : The response ended prematurely. (ResponseEnded)"
)
ASSERTION = "Assert.Equal() Failure: Values differ\nExpected: 3\nActual:   2"
# A request the emulator timed out, thrown by the Cosmos client (from CI run 50777740731).
TIMED_OUT = (
    "RecipeVault.Application.Recipes.RecipeStoreException : The recipe store is unavailable.\n"
    "---- Microsoft.Azure.Cosmos.CosmosException : Response status code does not indicate success: "
    'RequestTimeout (408); Substatus: 0; Reason: ({"code":"RequestTimeout"})'
)
# A test that read a 408 status and asserted on it (local run, 2026-12-21): a real failure.
ASSERTED_408 = "Assert.Equal() Failure: Values differ\nExpected: RequestEntityTooLarge\nActual:   RequestTimeout"
# What a crashed emulator leaves behind (from CI run 50784888776, PR #15).
CRASH_SSL = (
    "System.Net.Http.HttpRequestException : The SSL connection could not be established, see inner exception.\n"
    "---- System.IO.IOException : Received an unexpected EOF or 0 bytes from the transport stream."
)
CRASH_REFUSED = (
    "System.Net.Http.HttpRequestException : Connection refused (localhost:8081)\n"
    "---- System.Net.Sockets.SocketException : Connection refused"
)


def result(name, outcome, message=None):
    error = ""
    if message is not None:
        error = f"<Output><ErrorInfo><Message>{message}</Message><StackTrace>at X</StackTrace></ErrorInfo></Output>"
    return f'<UnitTestResult testName="{name}" outcome="{outcome}">{error}</UnitTestResult>'


def trx(results, failed=None, error=0, timeout=0, aborted=0):
    if failed is None:
        failed = sum(1 for r in results if 'outcome="Failed"' in r)
    return (
        '<?xml version="1.0" encoding="utf-8"?>'
        '<TestRun xmlns="http://microsoft.com/schemas/VisualStudio/TeamTest/2010">'
        f"<Results>{''.join(results)}</Results>"
        '<ResultSummary outcome="Failed">'
        f'<Counters total="{len(results)}" failed="{failed}" error="{error}" timeout="{timeout}" aborted="{aborted}" />'
        "</ResultSummary></TestRun>"
    )


class RetryRule(unittest.TestCase):
    def check(self, content, crashed=False):
        with tempfile.NamedTemporaryFile("w", suffix=".trx", delete=False, encoding="utf-8") as handle:
            handle.write(content)
            path = handle.name
        try:
            return trx_check.verdict(path, crashed)
        finally:
            os.remove(path)

    def assert_retry(self, content, crashed=False):
        retry, reason = self.check(content, crashed)
        self.assertTrue(retry, reason)

    def assert_no_retry(self, content, because, crashed=False):
        retry, reason = self.check(content, crashed)
        self.assertFalse(retry, reason)
        self.assertIn(because, reason)

    # The one case that retries.
    def test_only_dropped_connections_retries(self):
        self.assert_retry(trx([result("A", "Passed"), result("B", "Failed", DROPPED), result("C", "Failed", DROPPED)]))

    def test_a_thrown_emulator_timeout_retries(self):
        self.assert_retry(trx([result("A", "Passed"), result("B", "Failed", TIMED_OUT), result("C", "Failed", DROPPED)]))

    # Everything else does not.
    def test_an_asserted_408_status_does_not_retry(self):
        self.assert_no_retry(trx([result("A", "Failed", ASSERTED_408)]), "failed with something else")

    def test_a_timeout_among_real_failures_does_not_retry(self):
        self.assert_no_retry(
            trx([result("A", "Failed", TIMED_OUT), result("B", "Failed", ASSERTION)]), "B failed with something else"
        )

    def test_another_cosmos_status_does_not_retry(self):
        message = ("Microsoft.Azure.Cosmos.CosmosException : Response status code does not indicate success: "
                   "ServiceUnavailable (503)")
        self.assert_no_retry(trx([result("A", "Failed", message)]), "failed with something else")

    def test_an_assertion_failure_does_not_retry(self):
        self.assert_no_retry(trx([result("A", "Failed", ASSERTION)]), "failed with something else")

    # An assertion can quote a fault's whole text: Assert.Throws appends the exception it got
    # instead, and Assert.Equal shows both strings. It is still an assertion.
    def test_an_assertion_that_quotes_a_fault_does_not_retry(self):
        for fault in (DROPPED, TIMED_OUT):
            for assertion in (
                f"Assert.Throws() Failure: Exception type was not an exact match\n---- {fault}",
                f"Assert.Equal() Failure: Strings differ\nExpected: saved\nActual:   {fault}",
            ):
                with self.subTest(assertion=assertion):
                    self.assert_no_retry(trx([result("A", "Failed", assertion)]), "failed with something else")

    def test_an_assertion_that_quotes_a_crash_fault_does_not_retry_after_a_crash(self):
        for fault in (CRASH_SSL, CRASH_REFUSED):
            with self.subTest(fault=fault):
                message = f"Assert.Throws() Failure: Exception type was not an exact match\n---- {fault}"
                self.assert_no_retry(trx([result("A", "Failed", message)]), "failed with something else", crashed=True)

    def test_leading_white_space_does_not_hide_an_assertion(self):
        self.assert_no_retry(
            trx([result("A", "Failed", f"\n  Assert.Null() Failure\nActual: {TIMED_OUT}")]), "failed with something else"
        )

    def test_a_fault_that_mentions_an_assertion_later_still_retries(self):
        self.assert_retry(trx([result("A", "Failed", f"{DROPPED}\nraised inside Assert.ThrowsAsync")]))

    def test_one_real_failure_among_dropped_connections_does_not_retry(self):
        self.assert_no_retry(
            trx([result("A", "Failed", DROPPED), result("B", "Failed", ASSERTION)]), "B failed with something else"
        )

    def test_a_half_matching_message_does_not_retry(self):
        message = "System.Net.Http.HttpIOException : Received an invalid status line"
        self.assert_no_retry(trx([result("A", "Failed", message)]), "failed with something else")

    def test_a_failure_with_no_message_does_not_retry(self):
        self.assert_no_retry(trx([result("A", "Failed")]), "failed with something else")

    def test_a_timeout_outcome_does_not_retry(self):
        self.assert_no_retry(trx([result("A", "Failed", DROPPED), result("B", "Timeout")]), "outcome 'Timeout'")

    def test_an_aborted_run_does_not_retry(self):
        self.assert_no_retry(trx([result("A", "Failed", DROPPED)], aborted=1), "aborted=1")

    def test_a_summary_error_does_not_retry(self):
        self.assert_no_retry(trx([result("A", "Failed", DROPPED)], error=1), "error=1")

    def test_a_failed_count_that_disagrees_does_not_retry(self):
        self.assert_no_retry(trx([result("A", "Failed", DROPPED)], failed=2), "failed=2")

    def test_nothing_failed_does_not_retry(self):
        self.assert_no_retry(trx([result("A", "Passed")]), "no test failed")

    def test_no_results_does_not_retry(self):
        self.assert_no_retry(trx([]), "no test results")

    def test_a_truncated_file_does_not_retry(self):
        self.assert_no_retry(trx([result("A", "Failed", DROPPED)])[:-40], "cannot read")

    def test_a_missing_file_does_not_retry(self):
        retry, reason = trx_check.verdict(os.path.join(tempfile.gettempdir(), "no-such-file-for-trx-test.trx"))
        self.assertFalse(retry, reason)
        self.assertIn("cannot read", reason)

    # A crash: its lost and refused connections retry only when Docker saw the emulator exit.
    def test_a_crashed_emulator_retries(self):
        content = trx([result("A", "Passed"), result("B", "Failed", CRASH_SSL),
                       result("C", "Failed", CRASH_REFUSED), result("D", "Failed", CRASH_REFUSED)])
        retry, reason = self.check(content, crashed=True)
        self.assertTrue(retry, reason)
        self.assertIn("an emulator crash", reason)

    def test_refused_connections_without_a_crash_do_not_retry(self):
        self.assert_no_retry(trx([result("A", "Failed", CRASH_REFUSED)]), "failed with something else")

    def test_a_lost_ssl_connection_without_a_crash_does_not_retry(self):
        self.assert_no_retry(trx([result("A", "Failed", CRASH_SSL)]), "failed with something else")

    def test_a_real_failure_before_a_crash_does_not_retry(self):
        content = trx([result("A", "Failed", ASSERTION), result("B", "Failed", CRASH_REFUSED)])
        self.assert_no_retry(content, "A failed with something else", crashed=True)

    def test_a_crash_still_needs_the_whole_fault_message(self):
        ssl_only = "System.Net.Http.HttpRequestException : The SSL connection could not be established"
        self.assert_no_retry(trx([result("A", "Failed", ssl_only)]), "failed with something else", crashed=True)

    def test_a_dropped_connection_still_retries_when_the_emulator_also_crashed(self):
        self.assert_retry(trx([result("A", "Failed", DROPPED), result("B", "Failed", CRASH_REFUSED)]), crashed=True)

    def test_the_command_line_flag_turns_on_the_crash_faults(self):
        with tempfile.NamedTemporaryFile("w", suffix=".trx", delete=False, encoding="utf-8") as handle:
            handle.write(trx([result("A", "Failed", CRASH_REFUSED)]))
            path = handle.name
        printed = io.StringIO()
        try:
            with contextlib.redirect_stdout(printed), contextlib.redirect_stderr(io.StringIO()):
                self.assertEqual(trx_check.main(["x", path]), 1)
                self.assertEqual(trx_check.main(["x", "--emulator-crashed", path]), 0)
                self.assertEqual(trx_check.main(["x"]), 2)
        finally:
            os.remove(path)
        self.assertIn("1 failed, all from an emulator crash: A", printed.getvalue())

    # The reason goes into a GitHub ::warning:: line, so it must stay on one line.
    def test_a_line_break_in_a_test_name_cannot_start_a_workflow_command(self):
        name = "A&#10;::error::injected&#13;B&#x2028;C&#x85;D"
        retry, reason = self.check(trx([result(name, "Failed", DROPPED)]))
        self.assertTrue(retry, reason)
        printed = trx_check.one_line(reason)
        self.assertEqual(printed.splitlines(), [printed])
        self.assertNotIn("\n", printed)
        self.assertNotIn("\r", printed)
        self.assertIn("A ::error::injected B C D", printed)

    def test_one_line_keeps_ordinary_text(self):
        self.assertEqual(trx_check.one_line("Concurrent_writes_are_all_kept (ResponseEnded)"),
                         "Concurrent_writes_are_all_kept (ResponseEnded)")

    def test_the_wrong_xml_namespace_does_not_retry(self):
        content = trx([result("A", "Failed", DROPPED)]).replace("TeamTest/2010", "TeamTest/other")
        self.assert_no_retry(content, "no test results")


if __name__ == "__main__":
    unittest.main()
