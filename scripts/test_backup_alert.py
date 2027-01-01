"""Tests for the shell step of .github/workflows/backup-alert.yml, which fails, and so mails the owner,
when the app's own backups fail, are too old or got much smaller.

The step is read from the workflow and run as GitHub runs it (bash -e) against a small server on this
machine that answers as /api/health does, or as somebody hostile would.

Run: python3 -I scripts/test_backup_alert.py   (CI's api job runs it; needs bash and curl)
"""

import os
import re
import shutil
import subprocess
import tempfile
import textwrap
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
WORKFLOW = os.path.join(os.path.dirname(HERE), ".github", "workflows", "backup-alert.yml")
# which(), not a bare "bash": on Windows the bare name can start WSL's bash instead of Git's.
BASH = shutil.which("bash")

with open(WORKFLOW, encoding="utf-8") as file:
    TEXT = file.read()
STEP = textwrap.dedent(TEXT.split("        run: |\n", 1)[1])
CRONS = re.findall(r"- cron: '([^']+)'", TEXT)


def setting(name):
    return re.search(rf"^          {name}: '?([^'\n]+)'?$", TEXT, re.MULTILINE).group(1)


POSTGRES = '{"status":"ok","storage":"postgres"}'
COSMOS = '{"status":"ok","storage":"cosmos"}'
TIMES = "; age-hours=12; checked-hours-ago=3"
LEFT = "; full-copy-days-left="
MARK = "HOSTILE"
SMALLER = "holds less than half of an older one"
UNKNOWN = "not one that this workflow knows"
NO_ANSWER = "no usable answer"


def days_of(cron):
    """The weekdays of a cron line, 0 for Sunday."""
    found = []
    for part in cron.split()[4].split(","):
        first, _, last = part.partition("-")
        found += range(int(first), int(last or first) + 1)
    return found


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        given, asked = self.server.answers, self.server.asked
        code, values, body = given[min(len(asked), len(given) - 1)]
        asked.append(self.path)
        self.send_response(code)
        for value in values:
            self.send_header("x-backup", value)
        if code == 302:
            self.send_header("Location", "/elsewhere")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        try:
            self.wfile.write(body.encode())
        except ConnectionError:
            # curl hangs up on purpose when the body is too large; what the step then says is checked.
            return

    def log_message(self, *args):
        """Says nothing: the requests are in `asked`."""


class BackupAlertTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = HTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def run_step(self, address, schedule):
        env = {
            **os.environ,
            "API_URL": address,
            "WAIT_SECONDS": "0",
            "MAX_AGE_HOURS": setting("MAX_AGE_HOURS"),
            "DAILY_BELOW_DAYS": setting("DAILY_BELOW_DAYS"),
            "MONDAYS": setting("MONDAYS"),
            "EVENT": "schedule" if schedule else "workflow_dispatch",
            "SCHEDULE": schedule,
        }
        with tempfile.TemporaryDirectory() as folder:
            done = subprocess.run([BASH, "-e", "-c", STEP], env=env, cwd=folder, capture_output=True, text=True, encoding="utf-8", timeout=60)
            self.assertEqual([], os.listdir(folder), "the step ran something it was sent")
        return done.returncode, done.stdout + done.stderr

    def check(self, answers, exit_code, text, schedule=None):
        """Each answer is (status, X-Backup values, body); the last one repeats. By default on a day that is no Monday."""
        self.server.answers, self.server.asked = answers, []
        schedule = CRONS[1] if schedule is None else schedule
        with self.subTest(answers=str(answers)[:200], schedule=schedule):
            code, output = self.run_step(f"http://127.0.0.1:{self.server.server_port}/", schedule)
            self.assertEqual(exit_code, code, output)
            self.assertIn(text, output)
            self.assertEqual(exit_code == 1, "::error::" in output, output)
            self.assertNotIn(MARK, output)
            self.assertNotIn("\x1b", output)
            self.assertEqual({"/api/health"}, set(self.server.asked))

    def test_good_backups_pass(self):
        self.check([(200, ["ok" + TIMES], POSTGRES)], 0, "12 hours old")
        self.check([(200, ["ok; age-hours=0; checked-hours-ago=0"], POSTGRES)], 0, "0 hours old")
        self.check([(200, ["ok; age-hours=-1; checked-hours-ago=-1"], POSTGRES)], 0, "-1 hours old")
        self.check([(200, ["over-limit" + TIMES], POSTGRES)], 0, "::warning::The backups take more room")

    def test_a_backup_of_28_days_is_too_old(self):
        for word, more in (("ok", ""), ("over-limit", ""), ("smaller", LEFT + "9")):
            self.check([(200, [f"{word}; age-hours=671; checked-hours-ago=3{more}"], POSTGRES)], 0, "671 hours old")
            self.check([(200, [f"{word}; age-hours=672; checked-hours-ago=3{more}"], POSTGRES)], 1, "672 hours old")

    def test_a_failure_is_an_alert(self):
        self.check([(200, ["failed"], POSTGRES)], 1, "of unknown age, or there is none.")
        self.check([(200, ["failed" + TIMES], POSTGRES)], 1, "12 hours old")

    def test_the_schedules_run_once_on_every_day(self):
        self.assertEqual(2, len(CRONS))
        self.assertEqual(list(range(7)), sorted(day for cron in CRONS for day in days_of(cron)))
        self.assertEqual([1], days_of(setting("MONDAYS")))
        self.assertIn(setting("MONDAYS"), CRONS)

    def test_much_smaller_backups_are_an_alert_on_mondays_and_by_hand(self):
        answer = [(200, ["smaller" + TIMES + LEFT + "7"], POSTGRES)]
        for day in range(7):
            cron = next(cron for cron in CRONS if day in days_of(cron))
            self.check(answer, 1 if day == 1 else 0, ("::error::" if day == 1 else "::warning::") + "The newest backup " + SMALLER, cron)
        self.check(answer, 1, "If you did not delete a lot yourself", "")

    def test_much_smaller_backups_are_an_alert_every_day_when_the_full_one_has_under_7_days_left(self):
        for left, exit_code in ((0, 1), (1, 1), (6, 1), (7, 0), (10, 0), (364, 0)):
            answer = [(200, [f"smaller{TIMES}{LEFT}{left}"], POSTGRES)]
            self.check(answer, exit_code, f"full backup is deleted: {left}.")
            for schedule in ("", setting("MONDAYS")):
                self.check(answer, 1, f"full backup is deleted: {left}.", schedule)

    def test_the_days_left_come_with_smaller_only_and_in_one_form(self):
        for value in (
            "smaller" + TIMES,
            "smaller" + LEFT + "9",
            "smaller" + TIMES + LEFT,
            *("smaller" + TIMES + LEFT + days for days in ("-1", "09", "9.5", "+9", "1000", "9 ;", "9" + LEFT + "9", MARK, f"a[$(touch {MARK})]")),
            "smaller" + TIMES + ";full-copy-days-left=9",
            "smaller" + LEFT + "9" + TIMES,
            *(word + TIMES + LEFT + "9" for word in ("ok", "over-limit", "failed")),
            *(word + LEFT + "9" for word in ("off", "pending", "failed")),
        ):
            self.check([(200, [value], POSTGRES)], 1, UNKNOWN)

    def test_by_hand_and_on_mondays_good_backups_still_pass(self):
        for schedule in ("", setting("MONDAYS")):
            self.check([(200, ["ok" + TIMES], POSTGRES)], 0, "12 hours old", schedule)
            self.check([(200, ["over-limit" + TIMES], POSTGRES)], 0, "::warning::", schedule)
            self.check([(200, ["off"], COSMOS)], 0, "Nothing to check", schedule)

    def test_no_backups_are_an_alert_only_on_postgresql(self):
        self.check([(200, ["off"], COSMOS)], 0, "Nothing to check")
        self.check([(200, [], COSMOS)], 0, "Nothing to check")
        self.check([(200, ["off"], POSTGRES)], 1, "makes no backups (X-Backup: off)")
        self.check([(200, [], POSTGRES)], 1, "makes no backups (X-Backup: missing)")
        self.check([(200, [""], POSTGRES)], 1, "makes no backups (X-Backup: missing)")

    def test_pending_is_asked_again(self):
        pending = (200, ["pending"], POSTGRES)
        self.check([pending, (200, ["ok" + TIMES], POSTGRES)], 0, "12 hours old")
        self.check([pending, (200, ["failed"], POSTGRES)], 1, "The last backup failed")
        self.check([pending], 0, "::warning::There is no backup yet")
        self.assertEqual(4, len(self.server.asked))

    def test_no_usable_answer_is_an_alert(self):
        down = (503, ["ok" + TIMES], POSTGRES)
        self.check([down, (200, ["ok" + TIMES], POSTGRES)], 0, "12 hours old")
        self.check([down], 1, NO_ANSWER)
        self.check([(200, ["pending"], POSTGRES), down], 1, NO_ANSWER)
        self.check([(302, ["ok" + TIMES], POSTGRES)], 1, NO_ANSWER)
        self.check([(200, ["ok" + TIMES], MARK * 20000)], 1, NO_ANSWER)
        code, output = self.run_step("http://127.0.0.1:9", CRONS[1])
        self.assertEqual(1, code)
        self.assertIn(NO_ANSWER, output)

    def test_without_an_address_there_is_nothing_to_ask(self):
        code, output = self.run_step("", CRONS[1])
        self.assertEqual(0, code)
        self.assertIn("is not set", output)

    def test_any_other_header_is_an_alert_and_is_not_shown(self):
        for value in (
            MARK,
            "ok",
            "smaller",
            "okay" + TIMES,
            "OK" + TIMES,
            "ok" + TIMES + " " + MARK,
            "ok" + TIMES + ";",
            "ok" + TIMES + "\x1b[31m",
            f"ok; age-hours={MARK}; checked-hours-ago=3",
            "ok; age-hours=012; checked-hours-ago=3",
            "ok; age-hours=9999999; checked-hours-ago=3",
            f"ok; age-hours=a[$(touch {MARK})]; checked-hours-ago=3",
            f"$(touch {MARK})",
            f"off; {MARK}",
            f"failed; {MARK}",
            f"::error::{MARK}",
        ):
            self.check([(200, [value], POSTGRES)], 1, UNKNOWN)
        self.check([(200, ["ok" + TIMES, "ok" + TIMES], POSTGRES)], 1, UNKNOWN)


if __name__ == "__main__":
    unittest.main()
