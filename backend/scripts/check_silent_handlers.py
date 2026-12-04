"""Nothing fails silently (#289): every catch-all error handler in the backend must do one of three things.

    1. re-raise,
    2. log (logger.exception / error / warning / critical / info, or print for the last-resort console paths), or
    3. carry a `# silent-ok: <reason>` comment on its `except` line or the line after, saying why hiding is right.

A catch-all handler is `except:`, `except Exception` or `except BaseException`. Handlers for a named error type
are not checked: naming the type is already a decision about what may be ignored.

    python scripts/check_silent_handlers.py            exit 1 and list the handlers that do none of the three
    python scripts/check_silent_handlers.py --all      also list the ones excused by a silent-ok comment

Run by tests_docstore/test_no_silent_handlers.py, so CI fails on a new silent handler."""
from __future__ import annotations

import ast
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
SKIP = (".venv", "tests", "tests_docstore", "__pycache__", "scripts")
LOGS = {"exception", "error", "warning", "critical", "warn", "info", "handleError", "print", "warn_once"}
MARK = "silent-ok:"


def handlers(root: pathlib.Path = ROOT):
    """(path, line, state) for every catch-all handler: "raises", "logs", "excused" or "silent"."""
    for path in sorted(root.rglob("*.py")):
        rel = path.relative_to(root)
        if any(part in SKIP for part in rel.parts):
            continue
        text = path.read_text()
        try:
            tree = ast.parse(text)
        except SyntaxError:
            continue
        lines = text.splitlines()
        for node in ast.walk(tree):
            if not isinstance(node, ast.ExceptHandler):
                continue
            types = [] if node.type is None else [ast.unparse(e) for e in (node.type.elts if isinstance(node.type, ast.Tuple) else [node.type])]
            if types and not any(t in ("Exception", "BaseException") for t in types):
                continue
            body = [n for b in node.body for n in ast.walk(b)]
            if any(isinstance(n, ast.Raise) for n in body):
                state = "raises"
            elif any(isinstance(n, ast.Call) and (n.func.attr if isinstance(n.func, ast.Attribute) else getattr(n.func, "id", "")) in LOGS
                     for n in body):
                state = "logs"
            elif any(MARK in line for line in lines[node.lineno - 1:node.lineno + 1]):
                state = "excused"
            else:
                state = "silent"
            yield str(rel), node.lineno, state


def main(argv: list[str]) -> int:
    rows = list(handlers())
    silent = [r for r in rows if r[2] == "silent"]
    counts = {s: sum(1 for r in rows if r[2] == s) for s in ("raises", "logs", "excused", "silent")}
    print(f"{len(rows)} catch-all handlers: {counts}")
    if "--all" in argv:
        for path, line, _ in (r for r in rows if r[2] == "excused"):
            print(f"  excused  {path}:{line}")
    for path, line, _ in silent:
        print(f"  SILENT   {path}:{line}  re-raise, log, or add '# {MARK} <reason>'")
    return 1 if silent else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
