"""fold_history: pending history rows land at the end of the right table, numbered, and nothing is half written."""
from pathlib import Path
import sys
import tempfile
import unittest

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


if __name__ == "__main__":
    unittest.main()
