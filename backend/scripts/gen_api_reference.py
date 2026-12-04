"""Regenerate API_REFERENCE.md from the running app's own routes (ARCH-11), so it can't drift.

    cd backend && DATABASE_URL=postgresql://x JWT_SECRET=x ADMIN_PASSWORD=x DB_NAME=x python scripts/gen_api_reference.py
"""
import inspect
import os
import sys
from collections import defaultdict

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
for k, v in {"DATABASE_URL": "postgresql://unused", "JWT_SECRET": "x", "ADMIN_PASSWORD": "x", "DB_NAME": "x"}.items():
    os.environ.setdefault(k, v)

import server  # noqa: E402
from fastapi.routing import APIRoute  # noqa: E402


def auth_of(route: APIRoute) -> str:
    names = set()
    stack = list(route.dependant.dependencies)
    while stack:
        d = stack.pop()
        names.add(getattr(d.call, "__name__", ""))
        stack.extend(d.dependencies)
    if names & {"require_admin", "_dep_require_admin", "_require_admin"}:
        return "admin"
    if "require_pricing_agent" in names:
        return "cover agent"
    if names & {"get_current_user", "get_user_flexible", "_dep_current_user", "current_session", "recent_session"}:
        return "signed in"
    if "require_partner" in names or any("partner" in n for n in names):
        return "partner key"
    return "public"


def api_routes():
    for r in server.app.routes:
        if isinstance(r, APIRoute):
            yield r
        # FastAPI 0.165 keeps an included router as one entry; its effective routes carry the full path.
        for ctx in getattr(r, "effective_route_contexts", lambda: [])():
            if isinstance(ctx.original_route, APIRoute):
                yield ctx


groups = defaultdict(list)
for r in api_routes():
    if r.path.startswith("/api"):
        doc = inspect.getdoc(r.endpoint) or ""
        summary = doc.split("\n\n")[0].replace("\n", " ").strip() if doc else ""
        section = r.path.split("/")[2] if len(r.path.split("/")) > 2 else ""
        if section == "admin" and len(r.path.split("/")) > 3:
            section = "admin/" + r.path.split("/")[3]
        for m in sorted(r.methods - {"HEAD", "OPTIONS"}):
            groups[section or "root"].append((r.path, m, auth_of(r), summary[:160]))

out = ["# TradeAPP API reference", "",
       "Generated from the app's routes by `backend/scripts/gen_api_reference.py`; regenerate after changing endpoints. "
       "Interactive documentation: `<backend>/docs`.", "",
       f"{sum(len(v) for v in groups.values())} operations. Access: public, signed in (any user), cover agent, admin, partner key.", ""]
for section in sorted(groups):
    out += [f"## {section}", "", "| Method | Path | Access | Summary |", "|---|---|---|---|"]
    for path, m, auth, summary in sorted(groups[section]):
        out.append(f"| {m} | `{path}` | {auth} | {summary.replace('|', '/')} |")
    out.append("")
target = os.path.join(os.path.dirname(__file__), "..", "..", "API_REFERENCE.md")
open(target, "w", encoding="utf-8", newline="\n").write("\n".join(out))
print("written", os.path.abspath(target), sum(len(v) for v in groups.values()), "operations")
