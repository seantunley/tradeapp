"""The collections the code touches inside `docstore.transaction(...)` blocks, found by reading the source (#105).
Used by test_db_limits.py to prove core.startup.TX_COLLECTIONS covers them, so no request creates a table inside a
transaction under load. Run directly to print the list."""
import ast
import pathlib

ROOT = pathlib.Path(__file__).resolve().parent.parent
SKIP = {"tests_docstore", "scripts", ".venv", "node_modules"}


def _is_transaction(item: ast.withitem) -> bool:
    call = item.context_expr
    return isinstance(call, ast.Call) and (
        (isinstance(call.func, ast.Attribute) and call.func.attr == "transaction"
         and isinstance(call.func.value, ast.Name) and call.func.value.id == "docstore")
        or (isinstance(call.func, ast.Name) and call.func.id == "transaction")
        # business_events.change(): the audit table opened, then a transaction (core/business_events.py)
        or (isinstance(call.func, ast.Attribute) and call.func.attr == "change"
            and isinstance(call.func.value, ast.Name) and call.func.value.id == "business_events"))


def _constants(tree: ast.Module) -> dict:
    """Module-level NAME = "string" assignments, so db[NAME] resolves."""
    out = {}
    for node in tree.body:
        if isinstance(node, ast.Assign) and isinstance(node.value, ast.Constant) and isinstance(node.value.value, str):
            out.update({t.id: node.value.value for t in node.targets if isinstance(t, ast.Name)})
    return out


def collections_in_transactions() -> dict[str, set[str]]:
    found: dict[str, set[str]] = {}
    for path in ROOT.rglob("*.py"):
        if SKIP & set(path.relative_to(ROOT).parts):
            continue
        tree = ast.parse(path.read_text(encoding="utf-8"))
        consts = _constants(tree)
        for node in ast.walk(tree):
            # docstore.prepare(db, [...]): the code's own list of what a transaction will need
            if (isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == "prepare"
                    and len(node.args) == 2 and isinstance(node.args[1], (ast.List, ast.Tuple))):
                for e in node.args[1].elts:
                    name = e.value if isinstance(e, ast.Constant) else consts.get(getattr(e, "id", None))
                    if isinstance(name, str):
                        found.setdefault(name, set()).add(str(path.relative_to(ROOT)))
            if not (isinstance(node, ast.AsyncWith) and any(_is_transaction(i) for i in node.items)):
                continue
            for inner in (n for stmt in node.body for n in ast.walk(stmt)):
                name = None
                if isinstance(inner, ast.Attribute) and isinstance(inner.value, ast.Name) and inner.value.id == "db":
                    name = inner.attr
                elif isinstance(inner, ast.Subscript) and isinstance(inner.value, ast.Name) and inner.value.id == "db":
                    key = inner.slice
                    name = key.value if isinstance(key, ast.Constant) else consts.get(getattr(key, "id", None))
                if isinstance(name, str) and not name.startswith("_") and name not in {"client", "name"}:
                    found.setdefault(name, set()).add(str(path.relative_to(ROOT)))
    return found


if __name__ == "__main__":
    for name, where in sorted(collections_in_transactions().items()):
        print(f"{name:32} {', '.join(sorted(where))}")
