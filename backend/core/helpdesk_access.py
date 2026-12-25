"""The complete set of operations dedicated helpdesk staff can reach with a session.

Legacy dealer endpoints sometimes need only a signed-in user. Deny everything
outside this list before a route receives one. Ticket handlers still check who
can perform each operation, including manager-only changes.
"""
import re

from fastapi import HTTPException

HELPDESK_ROLES = frozenset({"helpdesk_agent", "helpdesk_manager"})
_ACCOUNT = frozenset({
    ("GET", "/api/auth/session"), ("GET", "/api/auth/me"), ("GET", "/api/auth/devices"),
    ("GET", "/api/auth/mfa"), ("GET", "/api/auth/passkeys"),
    ("POST", "/api/auth/access"), ("POST", "/api/auth/renew"), ("POST", "/api/auth/logout"),
    ("POST", "/api/auth/step-up"), ("POST", "/api/auth/change-password"),
    ("POST", "/api/auth/mfa/totp/setup"), ("POST", "/api/auth/mfa/totp/confirm"),
    ("DELETE", "/api/auth/mfa/totp"),
    ("POST", "/api/auth/passkeys/register/options"), ("POST", "/api/auth/passkeys/register/verify"),
    # Notifications on their own devices, and their switch (#1562).
    ("POST", "/api/register-push"), ("POST", "/api/unregister-push"),
    ("GET", "/api/notifications/preferences"), ("PUT", "/api/notifications/preferences"),
})
_TICKET = r"/api/helpdesk/tickets/HD-[A-F0-9]{16}"
_READ = re.compile(_TICKET + r"(?:/attachments/[0-9a-f]{32})?")
_PUSH = re.compile(r"/api/push/events/[\w-]{1,64}")
_WRITE = re.compile(_TICKET + r"(?:/(?:issue|sync|link|preview|unlink))?")
_REMOVE = re.compile(r"/api/auth/(?:devices|passkeys)/[^/]+")


def check_request(method: str | None, path: str | None) -> None:
    if (method, path) in _ACCOUNT:
        return
    if method == "GET" and (path in ("/api/helpdesk/tickets", "/api/helpdesk/agents", "/api/helpdesk/updates")
                            or _READ.fullmatch(path or "") or _PUSH.fullmatch(path or "")):
        return
    if method == "POST" and _WRITE.fullmatch(path or ""):
        return
    if method == "DELETE" and _REMOVE.fullmatch(path or ""):
        return
    raise HTTPException(403, "This account can only use the helpdesk and its own settings.")
