"""Fails when docs/RESTORE.md quotes a message that is no longer in the code.

Somebody follows that guide when recipes are lost, and looks up what the restore tool says. So in its
section on PostgreSQL, whatever stands in backticks, starts with a capital letter and has a space in it
has to be in a string of the code below. <something> in the guide stands for what the code puts in there.

Run: python3 -I scripts/test_restore_guide.py   (CI's api job runs it)
"""

import glob
import os
import re
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
GUIDE = os.path.join(ROOT, "docs", "RESTORE.md")
SECTION = "\n## Restore the PostgreSQL database"
INFRASTRUCTURE = os.path.join(ROOT, "server", "src", "RecipeVault.Infrastructure")
SOURCES = [
    *glob.glob(os.path.join(glob.escape(ROOT), "server", "tools", "RecipeVault.Restore", "*.cs")),
    *glob.glob(os.path.join(glob.escape(INFRASTRUCTURE), "Postgres", "Backup", "*.cs")),
    os.path.join(INFRASTRUCTURE, "PostgresConnectionCheck.cs"),
]


def read(path):
    with open(path, encoding="utf-8-sig") as file:
        return file.read()


def strings_in(code):
    """The texts in C# code, with * for each {value}, and those that are joined with + as one."""
    code = re.sub(r"^\s*//.*$", "", code, flags=re.MULTILINE)
    code = re.sub(r"\{(?! )[^{}\n]*\}", "*", code)
    code = re.sub(r'"\s*\+\s*\$?"', "", code)
    return [text.replace("\\n", " ") for text in re.findall(r'"((?:[^"\\\n]|\\.)*)"', code)]


def quotes_in(guide):
    """The messages that the guide quotes, with * for each <something>."""
    text = re.sub(r"^ *```.*?^ *```", "", guide, flags=re.MULTILINE | re.DOTALL)
    spans = [" ".join(span.split()) for span in re.findall(r"`([^`]+)`", text)]
    return [re.sub(r"<[^<>]*>", "*", span) for span in spans if re.match(r"[A-Z].* ", span)]


def missing(guide, code):
    strings = strings_in(code)
    return [quote for quote in quotes_in(guide) if not any(quote in text for text in strings)]


class RestoreGuideTests(unittest.TestCase):
    def test_every_quoted_message_is_in_the_code(self):
        guide = read(GUIDE).split(SECTION)[1]
        self.assertGreater(len(quotes_in(guide)), 25, "the quotes were not found")
        self.assertEqual(missing(guide, "\n".join(map(read, SOURCES))), [])

    def test_a_message_that_changed_is_found(self):
        code = 'throw new X("The file is gone. " +\n    $"Code {error.Code}.");'
        self.assertEqual(missing("`The file is gone. Code <code>.` and `Code <number>.`", code), [])
        self.assertEqual(missing("`The file is lost.`", code), ["The file is lost."])

    def test_a_message_in_a_comment_does_not_count(self):
        self.assertEqual(missing("`The file is gone.`", '// was "The file is gone."'), ["The file is gone."])

    def test_what_is_no_message_is_left_alone(self):
        self.assertEqual(quotes_in("`yes`, `Host`, `tidy --folder x`\n```sql\nSELECT `A b`\n```\n"), [])


if __name__ == "__main__":
    unittest.main()
