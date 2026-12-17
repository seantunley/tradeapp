"""fold_history: pending history rows land at the end of the right table, numbered, and nothing is half written."""
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from fold_history import PENDING, fold

DOC = """# Module

## Design

| Date | Note |
| --- | --- |
| 2026-01-01 | not history |

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-16 | 3.9 | Older. |
| 2026-12-17 | 3.126 | Main's row. |

## After
"""


class Fold(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.root = Path(self.dir.name)
        (self.root / "docs").mkdir()
        (self.root / "docs/a.md").write_text(DOC, encoding="utf-8")
        (self.root / PENDING).mkdir(parents=True)

    def tearDown(self):
        self.dir.cleanup()

    def pending(self, name, text):
        (self.root / PENDING / name).write_text(text, encoding="utf-8")

    def test_rows_from_two_branches_are_appended_in_order_and_numbered(self):
        self.pending("feature-a.tsv", "docs/a.md\t| 2026-12-17 | {version} | First. |\n")
        self.pending("feature-b.tsv", "docs/a.md\t| 2026-12-18 | {version} | Second. |\n\n")
        self.assertEqual(fold(self.root), ["docs/a.md"])
        text = (self.root / "docs/a.md").read_text(encoding="utf-8")
        self.assertIn("| 2026-12-17 | 3.126 | Main's row. |\n| 2026-12-17 | 3.127 | First. |\n"
                      "| 2026-12-18 | 3.128 | Second. |\n\n## After", text)
        self.assertIn("| 2026-01-01 | not history |\n\n## Revision history", text)  # the other table untouched
        self.assertEqual(list((self.root / PENDING).iterdir()), [])
        self.assertNotIn(b"\r\n", (self.root / "docs/a.md").read_bytes())

    def test_a_bad_row_folds_nothing(self):
        self.pending("feature-a.tsv", "docs/a.md\t| 2026-12-17 | {version} | Fine. |\n")
        self.pending("feature-b.tsv", "docs/missing.md\t| 2026-12-17 | {version} | Bad. |\n")
        with self.assertRaises(ValueError):
            fold(self.root)
        self.assertEqual((self.root / "docs/a.md").read_text(encoding="utf-8"), DOC)
        self.assertEqual(len(list((self.root / PENDING).iterdir())), 2)

    def test_nothing_pending(self):
        self.assertEqual(fold(self.root), [])

    def refused(self, *names):
        """fold refuses, and nothing changed: the document as it was and every pending file still there."""
        with self.assertRaises(ValueError):
            fold(self.root)
        self.assertEqual((self.root / "docs/a.md").read_text(encoding="utf-8"), DOC)
        for name in names:
            self.assertTrue((self.root / PENDING / name).is_file(), name)
        self.assertEqual(list(self.root.rglob("*.fold-tmp")), [])

    def test_two_spellings_of_one_document_keep_both_rows(self):
        self.pending("feature-a.tsv", "docs/a.md\t| 2026-12-17 | {version} | First. |\n")
        self.pending("feature-b.tsv", "./docs/../docs/a.md\t| 2026-12-18 | {version} | Second. |\n")
        self.assertEqual(fold(self.root), ["docs/a.md"])
        self.assertIn("| 3.127 | First. |\n| 2026-12-18 | 3.128 | Second. |\n",
                      (self.root / "docs/a.md").read_text(encoding="utf-8"))

    def test_a_branch_with_a_slash_is_folded(self):
        (self.root / PENDING / "ci").mkdir()
        self.pending("ci/fewer-runs.tsv", "docs/a.md\t| 2026-12-17 | {version} | Nested. |\n")
        self.pending("zz.tsv", "docs/a.md\t| 2026-12-18 | {version} | Flat. |\n")
        self.assertEqual(fold(self.root), ["docs/a.md"])
        self.assertIn("| 3.127 | Nested. |\n| 2026-12-18 | 3.128 | Flat. |\n",
                      (self.root / "docs/a.md").read_text(encoding="utf-8"))
        self.assertEqual(list((self.root / PENDING).rglob("*.tsv")), [])

    def test_a_document_outside_docs_or_not_markdown_is_refused(self):
        (self.root / "outside.md").write_text(DOC, encoding="utf-8")
        (self.root / "docs/notes.txt").write_text(DOC, encoding="utf-8")
        for bad in ("../outside.md", "outside.md", "docs/../outside.md", str(self.root / "docs/a.md"),
                    "docs/notes.txt", ""):
            with self.subTest(bad=bad):
                self.pending("feature-a.tsv", "docs/a.md\t| 2026-12-17 | {version} | Fine. |\n")
                self.pending("feature-b.tsv", f"{bad}\t| 2026-12-17 | {{version}} | Bad. |\n")
                self.refused("feature-a.tsv", "feature-b.tsv")
        self.assertEqual((self.root / "outside.md").read_text(encoding="utf-8"), DOC)

    def test_a_link_out_of_docs_is_refused(self):
        (self.root / "outside.md").write_text(DOC, encoding="utf-8")
        try:
            os.symlink(self.root / "outside.md", self.root / "docs/link.md")
        except OSError:
            self.skipTest("this system can't make symbolic links")
        self.pending("feature-a.tsv", "docs/link.md\t| 2026-12-17 | {version} | Bad. |\n")
        self.refused("feature-a.tsv")
        self.assertEqual((self.root / "outside.md").read_text(encoding="utf-8"), DOC)

    def test_a_prose_history_is_refused_and_a_later_table_untouched(self):
        prose = "# Module\n\n## History\n\nWritten as prose.\n\n## Data\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n"
        (self.root / "docs/b.md").write_text(prose, encoding="utf-8")
        self.pending("feature-a.tsv", "docs/a.md\t| 2026-12-17 | {version} | Fine. |\n")
        self.pending("feature-b.tsv", "docs/b.md\t| 2026-12-17 | 1.0 | Bad. |\n")
        self.refused("feature-a.tsv", "feature-b.tsv")
        self.assertEqual((self.root / "docs/b.md").read_text(encoding="utf-8"), prose)

    def test_a_failed_write_changes_nothing(self):
        (self.root / "docs/b.md").write_text(DOC, encoding="utf-8")
        self.pending("feature-a.tsv", "docs/a.md\t| 2026-12-17 | {version} | A. |\ndocs/b.md\t| 2026-12-17 | {version} | B. |\n")
        real_open, calls = open, []

        def failing_open(*args, **kwargs):
            calls.append(args[0])
            if len(calls) == 2:
                raise OSError("disk full")
            return real_open(*args, **kwargs)

        with mock.patch("fold_history.open", failing_open, create=True), self.assertRaises(OSError):
            fold(self.root)
        for name in ("a.md", "b.md"):
            self.assertEqual((self.root / "docs" / name).read_text(encoding="utf-8"), DOC)
        self.assertTrue((self.root / PENDING / "feature-a.tsv").is_file())
        self.assertEqual(list(self.root.rglob("*.fold-tmp")), [])


if __name__ == "__main__":
    unittest.main()
