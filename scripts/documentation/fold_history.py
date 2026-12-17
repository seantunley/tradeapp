"""Fold pending revision-history rows into their documents.

A pull request writes its history rows to its own file, docs/history/pending/<branch>.tsv (a slash in the branch name
makes a folder: ci/fewer-runs -> pending/ci/fewer-runs.tsv), instead of the end of each document's history table, so
two open pull requests never collide on the same table tail. Each line is `<document path><TAB><table row>`, the path
relative to the repository root and inside docs/. A `{version}` in the row becomes the next version after the table's
last row (3.57 -> 3.58, 3.126 -> 3.127). This appends every row to the table in the section under the document's last
heading that mentions history, files in path order and lines in order, then deletes the folded files.

Every row is checked and every document built in memory before anything is written: one bad row folds nothing. The
new documents are then written to new temporary files beside them, created by this run alone, and swapped in one by
one; the pending files are deleted only after every swap. A failure during the swaps (a locked file) can leave some
documents updated with their pending files still present: the error names them, and those documents must be restored
(`git checkout -- <path>`) before re-running, or their rows are added twice. Run it from the repository root on a
clean branch made for the fold, in a docs-only pull request (no tests run for those), and before a technical pack
build.

    python scripts/documentation/fold_history.py
"""
import os
import re
import sys
import tempfile
from pathlib import Path

PENDING = Path("docs/history/pending")
_HEADING = re.compile(r"#+ ")


def _table_end(lines, path):
    """Index after the last row of the table in the section under the last heading that mentions history."""
    heads = [i for i, line in enumerate(lines) if re.match(r"#+ .*history", line, re.I)]
    if not heads:
        raise ValueError(f"{path}: no history heading")
    stop = next((i for i in range(heads[-1] + 1, len(lines)) if _HEADING.match(lines[i])), len(lines))
    rows = [i for i in range(heads[-1] + 1, stop) if lines[i].startswith("|")]
    if not rows:
        raise ValueError(f"{path}: its history section has no table (a prose history can't take rows)")
    end = rows[0]
    while end < stop and lines[end].startswith("|"):
        end += 1
    return end


def _next_version(last_row, path):
    cells = [c.strip() for c in last_row.strip().strip("|").split("|")]
    match = len(cells) > 1 and re.fullmatch(r"(\d+)\.(\d+)", cells[1])
    if not match:
        raise ValueError(f"{path}: the last history row has no version to follow")
    return f"{match[1]}.{int(match[2]) + 1}"


def _document(root, docs_dir, raw, where):
    """The document's canonical path relative to the root; refuses anything that isn't a Markdown file in docs/."""
    if not raw or Path(raw).is_absolute():
        raise ValueError(f"{where}: {raw!r} must be a path relative to the repository root")
    target = (root / raw).resolve()
    if docs_dir not in target.parents or target.suffix != ".md" or not target.is_file():
        raise ValueError(f"{where}: {raw!r} is not a Markdown file inside docs/")
    return target.relative_to(root).as_posix()


def fold(root="."):
    root = Path(root).resolve()
    docs_dir = root / "docs"
    pending = root / PENDING
    files = sorted(pending.rglob("*.tsv"), key=lambda f: f.relative_to(pending).as_posix())
    docs = {}
    for file in files:
        name = file.relative_to(pending).as_posix()
        if file.is_symlink() or pending not in file.resolve().parents:
            raise ValueError(f"{name}: a pending file must be a plain file inside {PENDING.as_posix()}")
        for n, line in enumerate(file.read_text(encoding="utf-8").splitlines(), 1):
            if not line.strip():
                continue
            raw, sep, row = line.partition("\t")
            if not sep or not row.strip().startswith("|"):
                raise ValueError(f"{name}:{n}: expected <document path><TAB><table row>")
            path = _document(root, docs_dir, raw, f"{name}:{n}")
            if path not in docs:  # one copy per document, however the path was spelled
                docs[path] = (root / path).read_text(encoding="utf-8").split("\n")
            lines = docs[path]
            end = _table_end(lines, path)
            if "{version}" in row:
                row = row.replace("{version}", _next_version(lines[end - 1], path))
            lines.insert(end, row.strip())
    staged = []  # only temporary files this run created itself (mkstemp: new, exclusive, never an existing link)
    try:
        for path, lines in docs.items():
            fd, temp = tempfile.mkstemp(dir=(root / path).parent, prefix=".fold-", suffix=".tmp")
            staged.append((Path(temp), path))
            with os.fdopen(fd, "w", encoding="utf-8", newline="") as f:
                f.write("\n".join(lines))
            os.chmod(temp, (root / path).stat().st_mode & 0o777)  # mkstemp makes 0600; keep the document's mode
    except OSError:
        for temp, _ in staged:
            temp.unlink(missing_ok=True)
        raise
    done = []
    for temp, path in staged:
        try:
            os.replace(temp, root / path)
        except OSError as e:
            for left, _ in staged[len(done):]:
                left.unlink(missing_ok=True)
            raise OSError(f"folding stopped; already updated: {', '.join(done) or 'none'}. Restore those with "
                          f"git checkout -- <path> before re-running, or their rows are added twice") from e
        done.append(path)
    for file in files:
        file.unlink()
    return sorted(docs)


if __name__ == "__main__":
    try:
        changed = fold()
    except ValueError as e:
        sys.exit(f"nothing folded: {e}")
    print("\n".join(changed) if changed else "nothing pending")
