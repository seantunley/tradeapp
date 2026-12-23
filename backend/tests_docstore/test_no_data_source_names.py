"""#386: the text the report routes and vendor clients hand to dealers never names a data source (owner, 5 December
2026; TransUnion may be named). Log lines, internal exceptions, docstrings and URLs may."""
import ast
import os
import re

BACKEND = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEALER_FACING = [
    "routes/vin_reports.py", "routes/vehicle_reports.py", "routes/cartrust.py", "routes/cartrust_reports.py",
    "routes/kredo_vin_history.py", "routes/kredo.py", "services/bimmervin_client.py", "services/mbtools_client.py",
    "services/outvin_client.py", "services/landrover_osh.py", "pdf_documents/cartrust.py", "core/report_catalog.py",
    *(f"pdf_valuation/{n}" for n in sorted(os.listdir(os.path.join(BACKEND, "pdf_valuation"))) if n.endswith(".py")),
    *(f"pdf_documents/{n}" for n in sorted(os.listdir(os.path.join(BACKEND, "pdf_documents"))) if n.endswith(".py")),
]
NAMED = re.compile(r"\b(Kredo|KREDO|CarTrust|OutVIN|Outvin|Bimmervin|BimmerVIN|MBTools|MB Tools|mbtools|Lightstone|"
                   r"CarVertical|Car Vertical|JLR|Whozhoo)\b|osh\.landrover|Land Rover OSH")
# Never shown: logged, settings and keys, regular expressions.
INTERNAL_CALLS = {"RuntimeError", "KredoAPIError", "getenv", "get", "sub", "compile", "search", "match"}
MACHINE_KEYS = {"provider", "source"}  # ids the app matches on (`provider === "mbtools"`), never displayed


def _quiet_nodes(tree):
    """Strings that never reach a dealer: docstrings, log calls, internal exceptions, dict keys, comparisons."""
    quiet = set()
    for node in ast.walk(tree):
        if isinstance(node, (ast.Module, ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and node.body:
            first = node.body[0]
            if isinstance(first, ast.Expr) and isinstance(first.value, ast.Constant):
                quiet.add(id(first.value))
        if isinstance(node, ast.Call):
            f = node.func
            name = f.attr if isinstance(f, ast.Attribute) else getattr(f, "id", "")
            owner = getattr(f.value, "id", "") if isinstance(f, ast.Attribute) else ""
            if owner in {"logger", "logging", "log"} or name in INTERNAL_CALLS:
                quiet.update(id(n) for n in ast.walk(node))
        if isinstance(node, ast.Dict):
            quiet.update(id(k) for k in node.keys if k is not None)
            quiet.update(id(v) for k, v in zip(node.keys, node.values)
                         if isinstance(k, ast.Constant) and k.value in MACHINE_KEYS)
        if isinstance(node, (ast.Compare, ast.Subscript)):
            quiet.update(id(n) for n in ast.walk(node))
    return quiet


def test_dealer_messages_name_no_data_source():
    found = []
    for rel in DEALER_FACING:
        with open(os.path.join(BACKEND, rel), encoding="utf-8") as f:
            tree = ast.parse(f.read())
        quiet = _quiet_nodes(tree)
        for node in ast.walk(tree):
            if (isinstance(node, ast.Constant) and isinstance(node.value, str) and id(node) not in quiet
                    and not node.value.startswith("http") and NAMED.search(node.value)):
                found.append(f"{rel}:{node.lineno}: {node.value[:100]!r}")
    assert not found, "\n".join(found)


def test_no_message_shortens_transunion():
    """L9 (#1499): TransUnion is written in full, never "TU" (owner, 5 December 2026), in every answer the server gives."""
    found = []
    for folder in ("routes", "core", "services"):
        for path in sorted(os.listdir(os.path.join(BACKEND, folder))):
            if not path.endswith(".py"):
                continue
            with open(os.path.join(BACKEND, folder, path), encoding="utf-8") as f:
                tree = ast.parse(f.read())
            for call in (n for n in ast.walk(tree) if isinstance(n, ast.Call)
                         and (getattr(n.func, "id", None) or getattr(n.func, "attr", None)) == "HTTPException"):
                found += [f"{folder}/{path}:{n.lineno}: {n.value!r}" for n in ast.walk(call)
                          if isinstance(n, ast.Constant) and isinstance(n.value, str) and re.search(r"\bTU\b", n.value)]
    assert not found, "\n".join(found)
