"""Regenerate API_REFERENCE.md from the app's own routes (ARCH-11), so it can't drift.

    cd backend && python scripts/gen_api_reference.py          # rewrite API_REFERENCE.md
    cd backend && python scripts/gen_api_reference.py --check  # exit 1 if it is out of date (CI runs this)

It never imports the app in the caller's environment. It runs itself again in a child process whose environment is
an allowlist (system paths only) plus placeholder development settings; `.env` loading is switched off
(PYTHON_DOTENV_DISABLED) and every network connection is refused. Before importing the app, the child checks that
its environment is exactly that allowlist and those placeholders (so a child marker set from outside can never lead
to an import with real settings), and the file refuses to be imported as a module. After the import it stops again
if any key, secret, token, password or address other than its placeholders is in the environment. It refuses to write when it finds no
routes, a route twice, or an override for a route that no longer exists.
"""
import inspect
import os
import re
import socket
import subprocess
import sys
from collections import defaultdict

# Only these come through from the caller: what Python itself needs to start on Windows and Linux.
ALLOWED_ENV = ("PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "HOME", "USERPROFILE", "LANG", "LC_ALL")
PLACEHOLDERS = {"APP_ENV": "development", "APP_STAGE": "development", "PYTHON_DOTENV_DISABLED": "1",
                "DATABASE_URL": "postgresql://placeholder.invalid/x", "JWT_SECRET": "placeholder-" + "x" * 40,
                "ADMIN_PASSWORD": "placeholder", "DB_NAME": "placeholder", "GEN_API_REFERENCE_CHILD": "1"}
SECRET_NAME = re.compile(r"(KEY|SECRET|TOKEN|PASSWORD|PASS|CREDENTIAL|_URL|_DSN|_URI)", re.I)


def _isolated_env() -> dict:
    return {**{k: os.environ[k] for k in ALLOWED_ENV if k in os.environ}, **PLACEHOLDERS}


def _refuse_network(*_a, **_k):
    raise OSError("gen_api_reference: network is switched off while the routes are read")


def _secrets_loaded() -> list:
    """Names of secret-like settings that are not the placeholders (a `.env` or the app put them there)."""
    return sorted(k for k, v in os.environ.items()
                  if SECRET_NAME.search(k) and k not in ALLOWED_ENV and PLACEHOLDERS.get(k) != v)


LOCALE = re.compile(r"^LC_[A-Z]+$")  # locale names some systems add; never a setting of the app


def _child_env_problems() -> list:
    """The child's whole environment, checked BEFORE the app is imported (#307 review): only the allowlisted system
    names and the placeholders, each placeholder exactly. Anything else (a real DATABASE_URL, a key, a name it doesn't
    know) means nothing is imported. Names only are reported, never values."""
    unexpected = sorted(k for k in os.environ if k not in ALLOWED_ENV and k not in PLACEHOLDERS and not LOCALE.match(k))
    wrong = sorted(k for k, v in PLACEHOLDERS.items() if os.environ.get(k) != v)
    return unexpected + wrong


# Only ever run, never imported, whatever the environment says: a child marker set from outside must not turn an
# import into a route read with the caller's settings.
if __name__ != "__main__":
    raise ImportError("Run gen_api_reference.py as a script: it reads the routes in its own isolated process.")
if os.environ.get("GEN_API_REFERENCE_CHILD") != "1":
    sys.exit(subprocess.run([sys.executable, os.path.abspath(__file__), *sys.argv[1:]], env=_isolated_env()).returncode)
if _child_env_problems():  # e.g. the child marker set from outside: refused before anything of the app is imported
    sys.exit(f"Unexpected settings in the generator's environment, refusing before the app is imported: "
             f"{_child_env_problems()}")

socket.socket.connect = socket.socket.connect_ex = socket.create_connection = _refuse_network
socket.getaddrinfo = _refuse_network
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import server  # noqa: E402
from fastapi.routing import APIRoute  # noqa: E402

if _secrets_loaded():
    sys.exit(f"Secret settings were loaded while reading the routes, refusing: {_secrets_loaded()}")

TARGET = os.path.join(os.path.dirname(__file__), "..", "..", "API_REFERENCE.md")

# The least each route's dependencies require, first match wins. The handler may check more (the dealership, a
# manager, the role on the row, a step-up): see the overrides and the route's own documentation.
LABELS = [
    ({"operator"}, "security operator, recent step-up"),
    ({"operator_any_age"}, "security operator"),
    ({"require_admin", "_require_admin", "_dep_require_admin", "admin_session"}, "admin"),
    ({"require_directory_reader"}, "admin or regional manager (scoped)"),
    ({"require_pricing_agent"}, "cover agent"),
    ({"_resolve_partner_client"}, "partner key"),
    ({"recent_session"}, "signed in, recent step-up"),
    ({"get_user_flexible"}, "signed in, or a download grant for this path"),
    ({"get_current_user", "current_session"}, "signed in"),
]

# Reviewed rows the routes' code can't say by itself: access checked in the handler, and fuller summaries. Each key
# must be a route that exists (a stale one stops the generator). Values: "access" and/or "summary" (replaces it).
STEP_UP = " Needs a recent step-up (428)."
OVERRIDES = {
    ("POST", "/api/kredo/cartrust/callback"): {"access": "signed webhook (HMAC, checked in the handler)"},
    ("POST", "/api/auth/register"): {"access": "no session",
                                     "summary": "Public self-registration is closed: always refused (403)."},
    ("DELETE", "/api/admin/users/{user_id}/mfa"): {
        "access": "admin (checked in the handler)",
        "summary": "For someone who lost their phone or passkeys: removes all their passkeys and their authenticator "
                   "app, and ends their sessions, sign-in tickets and challenges, together. Refused (409) for an admin's "
                   "account, which takes two security operators." + STEP_UP},
    ("GET", "/api/auth/mfa"): {
        "summary": "Your factors: authenticator app, recovery codes left, passkeys, and whether your account needs one."},
    ("POST", "/api/auth/mfa/enrol/confirm"): {
        "access": "sign-in ticket",
        "summary": "With the enrolment ticket: confirms the first authenticator app (rate limited per account), ends "
                   "older sessions, returns a session and recovery codes."},
    ("POST", "/api/auth/mfa/enrol/start"): {
        "access": "sign-in ticket",
        "summary": "An admin or manager with no second factor, straight after their password: set up an authenticator "
                   "app. Rate limited per account."},
    ("DELETE", "/api/auth/mfa/totp"): {
        "summary": "Removes the authenticator app (not an admin's or manager's last factor)." + STEP_UP[:-1]
                   + "; ends every other session and returns this device's new `token`."},
    ("POST", "/api/auth/mfa/totp/confirm"): {
        "summary": "Sets up or replaces the app, from the session that started the set-up, after a recent step-up; "
                   "every other session ends and this device gets a new `token`." + STEP_UP[:-1]
                   + "; a set-up from another session, older than 10 minutes, or from before the sessions were ended "
                     "is refused (409). Rate limited per account."},
    ("POST", "/api/auth/mfa/totp/setup"): {"summary": "A new pending authenticator secret." + STEP_UP},
    ("POST", "/api/auth/mfa/verify"): {
        "access": "sign-in ticket",
        "summary": "Step two for an admin or manager: a code from their authenticator app, or a recovery code. Codes "
                   "are limited like passwords, on their own key per account (5 in 15 minutes; 20 per address across "
                   "all keys)."},
    ("POST", "/api/auth/passkey/options"): {
        "summary": "A passkey sign-in challenge. Limited per address (5 unfinished in 15 minutes); each verify uses one."},
    ("POST", "/api/auth/passkeys/register/options"): {"summary": "Starts adding a passkey." + STEP_UP},
    ("DELETE", "/api/auth/passkeys/{passkey_id}"): {
        "summary": "Ends every session of the account; this device gets a new one (`token`)." + STEP_UP},
    ("POST", "/api/auth/step-up"): {
        "summary": "Confirm it's you before changing sign-in factors: a code if you have an authenticator app, "
                   "otherwise your password. Passkey-only accounts sign in with the passkey again instead. Returns a "
                   "renewed token."},
}


def _routes():
    for r in server.app.routes:
        if isinstance(r, APIRoute):
            yield r
        # FastAPI 0.165 keeps an included router as one entry; its effective routes carry the full path.
        for ctx in getattr(r, "effective_route_contexts", lambda: [])():
            if isinstance(ctx.original_route, APIRoute):
                yield ctx


def _deps(route) -> set:
    names, stack = set(), list(route.dependant.dependencies)
    while stack:
        d = stack.pop()
        names.add(getattr(d.call, "__name__", ""))
        stack.extend(d.dependencies)
    return names


def access_of(route) -> str:
    deps = _deps(route)
    label = next((text for need, text in LABELS if deps & need), "no session")
    if "_public_valuation_on" in deps:
        return label + " (public valuation switched on)"
    return label + (" (Rewards switched on)" if "_rewards_on" in deps else "")


def rows() -> list:
    """(section, path, method, access, summary) for every route, sorted. Stops on no routes, a duplicate, or a stale
    override."""
    out, seen = [], set()
    for r in _routes():
        if r.path == "/{full_path:path}":  # optional local Expo static file handler
            continue
        doc = inspect.getdoc(r.endpoint) or ""
        summary = doc.split("\n\n")[0].replace("\n", " ").strip()[:160]
        parts = r.path.split("/")
        section = (parts[2] if len(parts) > 2 and r.path.startswith("/api") else "") or "root"
        if section == "admin" and len(parts) > 3:
            section = "admin/" + parts[3]
        for m in sorted(r.methods - {"HEAD", "OPTIONS"}):
            if (m, r.path) in seen:
                sys.exit(f"Route listed twice: {m} {r.path}")
            seen.add((m, r.path))
            o = OVERRIDES.get((m, r.path), {})
            out.append((section, r.path, m, o.get("access") or access_of(r), o.get("summary", summary)))
    if not out:
        sys.exit("No routes found: API_REFERENCE.md left as it was.")
    stale = sorted(set(OVERRIDES) - seen)
    if stale:
        sys.exit(f"Overrides for routes that no longer exist: {stale}")
    return sorted(out)


def render(table: list) -> str:
    out = ["# TradeAPP API reference", "",
           "Generated from the app's routes by `backend/scripts/gen_api_reference.py` (`cd backend && python "
           "scripts/gen_api_reference.py`); CI fails while it is out of date (`--check`). Interactive documentation: "
           "`<backend>/docs`.", "",
           f"{len(table)} operations. Access is the least a route's dependencies require: no session, "
           "signed in (any user), signed in with a recent step-up, signed in or a download grant (a five-minute "
           "`?access_token=` from `POST /api/auth/download-grant`, for that one path only), cover agent, admin, security "
           "operator, partner key, a sign-in ticket, or a signed webhook. It is not the whole authorisation: handlers also check the "
           "dealership, manager rights, the row's owner and feature switches, as each route's documentation says.", ""]
    groups = defaultdict(list)
    for section, path, m, access, summary in table:
        groups[section].append((path, m, access, summary))
    for section in sorted(groups):
        out += [f"## {section}", "", "| Method | Path | Access | Summary |", "|---|---|---|---|"]
        for path, m, access, summary in groups[section]:
            out.append(f"| {m} | `{path}` | {access} | {summary.replace('|', '/')} |")
        out.append("")
    return "\n".join(out)


if __name__ == "__main__":
    table = rows()
    text = render(table)
    if "--check" in sys.argv:
        try:
            with open(TARGET, encoding="utf-8", newline="") as f:
                current = f.read()
        except FileNotFoundError:
            current = ""
        if current != text:
            sys.exit("API_REFERENCE.md is out of date: run `cd backend && python scripts/gen_api_reference.py`.")
        print("API_REFERENCE.md is current")
    else:
        with open(TARGET, "w", encoding="utf-8", newline="\n") as f:
            f.write(text)
        print("written", os.path.abspath(TARGET), len(table), "operations")
