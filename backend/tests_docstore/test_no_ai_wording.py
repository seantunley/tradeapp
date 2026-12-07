"""Owner's rule (5 December 2026, #378): nothing dealers or customers see mentions AI. Every text the PDFs print and
every error the vehicle's tools (routes/submission_ai) send a dealer is checked here; docstrings, comments and log
lines (staff only) are not. The app's own text is checked by mobile/__tests__/noAiWording.test.ts."""
import ast
import os
import re
from pathlib import Path

BACKEND = Path(__file__).resolve().parent.parent
WORDS = re.compile(r"\bAI\b|ChatGPT|OpenAI|Gemini|\bGPT|\bLLM\b|[Aa]rtificial intelligence|[Gg]enerated\b")
LOG_CALLS = {"debug", "info", "warning", "error", "exception", "critical"}


def _texts(tree: ast.AST, only_http: bool) -> list[str]:
    """String constants a user can be shown: none from docstrings or log calls; with `only_http`, only those inside
    an HTTPException(...)."""
    skip: set[int] = set()
    keep: set[int] | None = set() if only_http else None
    for node in ast.walk(tree):
        if isinstance(node, (ast.Module, ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and node.body:
            first = node.body[0]
            if isinstance(first, ast.Expr) and isinstance(first.value, ast.Constant):
                skip.add(id(first.value))
        if isinstance(node, ast.Call):
            name = node.func.attr if isinstance(node.func, ast.Attribute) else getattr(node.func, "id", "")
            inside = {id(n) for n in ast.walk(node)}
            if name in LOG_CALLS:
                skip |= inside
            elif keep is not None and name == "HTTPException":
                keep |= inside
    return [n.value for n in ast.walk(tree) if isinstance(n, ast.Constant) and isinstance(n.value, str)
            and id(n) not in skip and (keep is None or id(n) in keep)]


def _found(paths, only_http=False):
    out = []
    for p in paths:
        for text in _texts(ast.parse(p.read_text(encoding="utf-8")), only_http):
            if WORDS.search(text):
                out.append(f"{p.relative_to(BACKEND)}: {text!r}")
    return out


def test_pdfs_print_no_ai_wording():
    pdfs = sorted([*BACKEND.glob("pdf_valuation/*.py"), *BACKEND.glob("pdf_documents/*.py")])
    assert pdfs
    assert _found(pdfs) == []


def test_errors_a_dealer_can_get_from_the_vehicle_tools_have_no_ai_wording():
    for k in ("JWT_SECRET", "ADMIN_PASSWORD"):
        os.environ.setdefault(k, "test-only")
    os.environ.setdefault("DB_NAME", "unused")
    assert _found([BACKEND / "routes" / "submission_ai.py", BACKEND / "routes" / "licence_disc.py"], only_http=True) == []
    from llm_compat import PUBLIC_ERROR, public_error
    from services.ai_settings import AiUnavailable
    assert public_error(AiUnavailable("ChatGPT sign-in expired")) == PUBLIC_ERROR
    assert not WORDS.search(PUBLIC_ERROR)
