"""Fold pending revision-history rows into their documents.

A pull request writes its history rows to its own file, docs/history/pending/<branch>.tsv, instead of the end of each
document's history table, so two open pull requests never collide on the same table tail. Each line is
`<document path><TAB><table row>`. A `{version}` in the row becomes the next version after the table's last row
(3.57 -> 3.58, 3.126 -> 3.127). This appends every row to the table under the document's last heading that mentions
history, files in name order and lines in order, then deletes the folded files. Nothing is written if any row can't be
placed. Run it from the repository root in a docs-only pull request (no tests run for those), and before a technical
pack build.

    python scripts/documentation/fold_history.py
"""
import re
import sys
from pathlib import Path

PENDING = Path("docs/history/pending")


def _table_end(lines, path):
    """Index after the last row of the table under the last heading that mentions history."""
    heads = [i for i, line in enumerate(lines) if re.match(r"#+ .*history", line, re.I)]
    if not heads:
        raise ValueError(f"{path}: no history heading")
    rows = [i for i in range(heads[-1] + 1, len(lines)) if lines[i].startswith("|")]
    if not rows:
        raise ValueError(f"{path}: no history table")
    end = rows[0]
    while end < len(lines) and lines[end].startswith("|"):
        end += 1
    return end


def _next_version(last_row, path):
    cells = [c.strip() for c in last_row.strip().strip("|").split("|")]
    match = len(cells) > 1 and re.fullmatch(r"(\d+)\.(\d+)", cells[1])
    if not match:
        raise ValueError(f"{path}: the last history row has no version to follow")
    return f"{match[1]}.{int(match[2]) + 1}"


def fold(root="."):
    root = Path(root)
    files = sorted((root / PENDING).glob("*.tsv"))
    docs = {}
    for file in files:
        for n, line in enumerate(file.read_text(encoding="utf-8").splitlines(), 1):
            if not line.strip():
                continue
            path, sep, row = line.partition("\t")
            if not sep or not row.strip().startswith("|"):
                raise ValueError(f"{file.name}:{n}: expected <document path><TAB><table row>")
            if path not in docs:
                if not (root / path).is_file():
                    raise ValueError(f"{file.name}:{n}: {path} does not exist")
                docs[path] = (root / path).read_text(encoding="utf-8").split("\n")
            lines = docs[path]
            end = _table_end(lines, path)
            if "{version}" in row:
                row = row.replace("{version}", _next_version(lines[end - 1], path))
            lines.insert(end, row.strip())
    for path, lines in docs.items():
        with open(root / path, "w", encoding="utf-8", newline="") as f:
            f.write("\n".join(lines))
    for file in files:
        file.unlink()
    return sorted(docs)


if __name__ == "__main__":
    try:
        changed = fold()
    except ValueError as e:
        sys.exit(f"nothing folded: {e}")
    print("\n".join(changed) if changed else "nothing pending")
