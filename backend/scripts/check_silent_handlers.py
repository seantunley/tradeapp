"""Nothing fails silently (#289): every catch-all error handler in the backend must do one of three things.

    1. re-raise on every path,
    2. log on every path (logger.exception / error / warning / critical / info, or print for the last-resort
       console paths), or
    3. carry a `# silent-ok: <reason>` comment on its `except` line or the line after, saying why hiding is right.

A catch-all handler is `except:`, `except Exception` or `except BaseException`. Handlers for a named error type
are not checked: naming the type is already a decision about what may be ignored.

"On every path" is checked, not assumed. A `raise` or a log call counts only if the handler cannot finish without
passing it: one inside an `if` with no matching `else`, inside a loop, after a `return`, or inside a function
defined in the handler does not count. A handler that logs on some paths and not others is reported as "partly".
The reason after `silent-ok:` must be a real sentence: at least three words, and not a placeholder.

    python scripts/check_silent_handlers.py            exit 1 and list the handlers that fail the rule
    python scripts/check_silent_handlers.py --all      also list the ones excused by a silent-ok comment

Limits: it does not evaluate conditions (only literal `if False` / `if True`), and it trusts that a call named like
a log method is one. Run by tests_docstore/test_no_silent_handlers.py, so CI fails on a new silent handler."""
from __future__ import annotations

import ast
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
SKIP = (".venv", "tests", "tests_docstore", "__pycache__", "scripts")
LOGS = {"exception", "error", "warning", "critical", "warn", "info", "handleError", "print", "warn_once", "stderr_line"}
MARK = "silent-ok:"
PLACEHOLDERS = {"todo", "tbd", "fixme", "ok", "fine", "n/a", "na", "none", "reason", "because", "intentional", "ignore",
                "ignored", "expected", "safe", "wip", "xxx"}
_NESTED = (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda, ast.ClassDef)
_LEAVES = (ast.Return, ast.Continue, ast.Break)


def _own_nodes(node):
    """The nodes of one statement that run as part of it: not the bodies of functions or classes defined in it."""
    stack = [node]
    while stack:
        n = stack.pop()
        yield n
        stack.extend(c for c in ast.iter_child_nodes(n) if not isinstance(c, _NESTED))


def _is_log(call) -> bool:
    return isinstance(call, ast.Call) and (call.func.attr if isinstance(call.func, ast.Attribute) else getattr(call.func, "id", "")) in LOGS


def _says(expr) -> bool:
    return expr is not None and any(_is_log(n) for n in _own_nodes(expr))


def _constant(test):
    return bool(test.value) if isinstance(test, ast.Constant) else None


def _walk(stmts):
    """(always, ever, leaks) for a list of statements: does every path through them raise or log before it leaves,
    does any reachable statement raise or log at all, and can a path leave the handler (return, continue, break)
    without having done either."""
    ever = leaks = False

    def said():
        return (not leaks, True, leaks)

    for stmt in stmts:
        if isinstance(stmt, ast.Raise):
            return said()
        if isinstance(stmt, _LEAVES):  # anything after this line is never reached
            return said() if isinstance(stmt, ast.Return) and _says(stmt.value) else (False, ever, True)
        if isinstance(stmt, _NESTED):
            continue
        if isinstance(stmt, ast.If):
            if _says(stmt.test):
                return said()
            known = _constant(stmt.test)
            body = (False, False, False) if known is False else _walk(stmt.body)
            other = (False, False, False) if known is True else _walk(stmt.orelse)
            ever = ever or body[1] or other[1]
            leaks = leaks or body[2] or other[2]
            if (known is True and body[0]) or (known is False and other[0]) or (known is None and body[0] and other[0]):
                return said()
        elif isinstance(stmt, (ast.For, ast.AsyncFor, ast.While)):
            if _says(stmt.iter if not isinstance(stmt, ast.While) else stmt.test):
                return said()
            body, other = _walk(stmt.body), _walk(stmt.orelse)  # the body may run zero times, so it never makes "always"
            ever = ever or body[1] or other[1]
            # break and continue only leave the loop; a return inside it leaves the handler
            leaks = leaks or other[2] or (body[2] and any(isinstance(n, ast.Return) for b in stmt.body for n in _own_nodes(b)))
        elif isinstance(stmt, (ast.With, ast.AsyncWith)):
            if any(_says(item.context_expr) for item in stmt.items):
                return said()
            inner = _walk(stmt.body)
            ever, leaks = ever or inner[1], leaks or inner[2]
            if inner[0]:
                return said()
        elif isinstance(stmt, ast.Try) or stmt.__class__.__name__ == "TryStar":
            final = _walk(stmt.finalbody)
            if final[0]:  # the finally block runs on every way out
                return said()
            parts = [_walk(stmt.body), _walk(stmt.orelse)] + [_walk(h.body) for h in stmt.handlers]
            ever = ever or final[1] or any(p[1] for p in parts)
            leaks = leaks or final[2] or any(p[2] for p in parts)
            if parts[0][0] and all(p[0] for p in parts[2:]):
                return said()
        elif stmt.__class__.__name__ == "Match":
            cases = [_walk(c.body) for c in stmt.cases]  # a match may take no case
            ever, leaks = ever or any(c[1] for c in cases), leaks or any(c[2] for c in cases)
        elif _says(stmt):
            return said()
    return False, ever, leaks


def reason_ok(line: str) -> bool:
    """Is there a real reason after the marker: three words or more, and not a placeholder."""
    reason = line.split(MARK, 1)[1].strip() if MARK in line else ""
    words = re.findall(r"[A-Za-z][A-Za-z0-9_()./'-]*", reason)
    return len(words) >= 3 and not all(w.lower().strip("().") in PLACEHOLDERS for w in words)


def handlers(root: pathlib.Path = ROOT):
    """(path, line, state) for every catch-all handler: "raises", "logs", "excused", or one that fails the rule:
    "silent" (says nothing), "partly" (says something on some paths only), "no-reason" (a marker without a reason)."""
    for path in sorted(root.rglob("*.py")):
        rel = path.relative_to(root)
        if any(part in SKIP for part in rel.parts):
            continue
        text = path.read_text()
        try:
            tree = ast.parse(text)
        except SyntaxError as e:
            raise SystemExit(f"{rel}: could not be parsed, so its handlers can't be checked ({e.msg}, line {e.lineno})")
        lines = text.splitlines()
        for node in ast.walk(tree):
            if not isinstance(node, ast.ExceptHandler):
                continue
            types = [] if node.type is None else [ast.unparse(e) for e in (node.type.elts if isinstance(node.type, ast.Tuple) else [node.type])]
            if types and not any(t in ("Exception", "BaseException") for t in types):
                continue
            always, ever, _leaks = _walk(node.body)
            marked = [line for line in lines[node.lineno - 1:node.lineno + 1] if MARK in line]
            if always:
                reraises = any(isinstance(n, ast.Raise) for b in node.body for n in _own_nodes(b))
                logs = any(_is_log(n) for b in node.body for n in _own_nodes(b))
                state = "raises" if reraises and not logs else "logs"
            elif marked:
                state = "excused" if any(reason_ok(line) for line in marked) else "no-reason"
            else:
                state = "partly" if ever else "silent"
            yield str(rel), node.lineno, state


FAILS = {"silent": "re-raise, log, or add '# silent-ok: <reason>'",
         "partly": "raises or logs on some paths only: cover every path, or add '# silent-ok: <reason>'",
         "no-reason": "the silent-ok comment needs a real reason (three words or more)"}


def main(argv: list[str]) -> int:
    rows = list(handlers())
    counts = {s: sum(1 for r in rows if r[2] == s) for s in ("raises", "logs", "excused", *FAILS)}
    print(f"{len(rows)} catch-all handlers: {counts}")
    if "--all" in argv:
        for path, line, _ in (r for r in rows if r[2] == "excused"):
            print(f"  excused  {path}:{line}")
    failing = [r for r in rows if r[2] in FAILS]
    for path, line, state in failing:
        print(f"  {state.upper():9} {path}:{line}  {FAILS[state]}")
    return 1 if failing else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
