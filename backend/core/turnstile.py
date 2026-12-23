"""The anti-bot check (Cloudflare Turnstile), shared by every public form: the public valuation, sign-in, request
access and forgot password (#895, part of #436).

`verify` is the canonical server-side check, moved here from routes/public_valuation.py unchanged. One call to
Cloudflare per form submit, made only when the form is sent (never on page load), and never retried.

`require_for_web` guards the sign-in forms. The phone app has no Turnstile SDK, so it can't send a token. The server
has no strong way to tell the phone app from the web app, so a request counts as the web app's when it carries a
header only a browser sends (Origin, Sec-Fetch-Site) or the web app's own X-Session-Transport. A script can leave
those off and pass as the phone app: this stops browsers and lazy bots, not a determined one, until app attestation
(#898) gives the phone app a real proof. Nothing here claims more than that.
"""
from __future__ import annotations

import asyncio
import time
from collections import Counter
import hmac
import logging
import os
from contextlib import nullcontext
from http.cookiejar import CookieJar, DefaultCookiePolicy
from typing import Optional

import httpx
from fastapi import HTTPException, Request

from core.config import IS_PRODUCTION

logger = logging.getLogger("turnstile")

TURNSTILE_SECRET = os.getenv("TURNSTILE_SECRET", "").strip()
TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify"
TURNSTILE_EXPECTED_HOSTNAMES = {
    h.strip().lower()
    for h in (os.getenv("TURNSTILE_HOSTNAMES") or "").split(",")
    if h.strip()
}
# One action name per form: a token minted for one form is refused on another.
ACTION_PUBLIC_VALUATION = "public_valuation"
ACTION_LOGIN = "login"
ACTION_ACCESS_REQUEST = "access_request"
ACTION_FORGOT_PASSWORD = "forgot_password"
ACTION_SUPPORT_REQUEST = "support_request"

# Only these fixed labels may reach logs. A failure can carry several codes.
_UNAVAILABLE_CODES = {"missing-input-secret", "invalid-input-secret", "internal-error"}
_KNOWN_CODES = _UNAVAILABLE_CODES | {
    "missing-input-response", "invalid-input-response", "bad-request", "timeout-or-duplicate",
}

# Live wall, scoped to this API process like the other local security controls.
# Fixed form names and outcomes only. An anonymous signal cannot set a server outcome.
_FORMS = (ACTION_LOGIN, ACTION_ACCESS_REQUEST, ACTION_FORGOT_PASSWORD, "onboarding", ACTION_SUPPORT_REQUEST, ACTION_PUBLIC_VALUATION)
_WINDOW = 900
_buckets: dict[int, Counter] = {}
_started = int(time.time())


def record(surface: str, outcome: str) -> None:
    if surface not in _FORMS:
        return
    now = int(time.time())
    slot = now % _WINDOW
    bucket = _buckets.get(slot)
    if bucket is None or bucket["at"] != now:
        bucket = _buckets[slot] = Counter(at=now)
    bucket[surface, outcome] += 1


def reading(end: int) -> dict:
    forms = {form: {} for form in _FORMS}
    for bucket in _buckets.values():
        if end - _WINDOW < bucket["at"] <= end:
            for key, value in bucket.items():
                if key == "at":
                    continue
                form, event = key
                counts = forms[form]
                counts[event] = counts.get(event, 0) + value
                if event in ("load", "timeout", "widget", "rejected", "invalid", "unavailable", "mismatch"):
                    counts["last"] = max(counts.get("last", 0), bucket["at"])
    return {"since": max(end - _WINDOW, _started), "forms": forms}


TOKEN_HEADER = "x-turnstile-token"
# Headers only a browser sends on a request it makes: the web app is a browser, the phone app is not.
_BROWSER_HEADERS = ("origin", "sec-fetch-site", "x-session-transport")


class _NoCookies(DefaultCookiePolicy):
    def set_ok(self, cookie, request):
        return False


_clients: dict[asyncio.AbstractEventLoop, httpx.AsyncClient] = {}


def start() -> None:
    """Prepare the TLS context once per server loop. No outbound call until a form arrives."""
    loop = asyncio.get_running_loop()
    if TURNSTILE_SECRET and loop not in _clients:
        _clients[loop] = httpx.AsyncClient(
            timeout=10.0, cookies=CookieJar(policy=_NoCookies()),
            limits=httpx.Limits(max_connections=100, max_keepalive_connections=8, keepalive_expiry=30))


async def close() -> None:
    client = _clients.pop(asyncio.get_running_loop(), None)
    if client is not None:
        await client.aclose()


async def verify(token: Optional[str], ip: str, expected_action: str = ACTION_PUBLIC_VALUATION,
                 *, surface: Optional[str] = None) -> None:
    """Canonical Cloudflare siteverify.

    - Fail closed in production (secret set): requires success, matching
      action, and hostname on the allowlist.
    - Dev shortcut: if TURNSTILE_SECRET is unset, verification is skipped
      with a warning log so local dev is unblocked.
    """
    if not TURNSTILE_SECRET:
        if IS_PRODUCTION:  # fail closed: an unconfigured check must not wave everyone through
            logger.error("TURNSTILE_SECRET is not set in production: public form refused")
            record(surface or expected_action, "unavailable")
            raise HTTPException(503, "This form is temporarily unavailable. Please try again later.")
        logger.warning("Turnstile secret is not set — allowing (development only)")
        return
    # Test bypass — only takes effect when the operator explicitly sets
    # TURNSTILE_TEST_BYPASS_TOKEN. Lets CI/integration tests drive the
    # happy path without solving a real browser challenge.
    bypass = os.getenv("TURNSTILE_TEST_BYPASS_TOKEN", "").strip()
    if bypass and token and not IS_PRODUCTION and hmac.compare_digest(token, bypass):
        logger.info("Turnstile bypass token accepted (CI/test only)")
        return
    if not token or not isinstance(token, str) or len(token) == 0 or len(token) > 2048:
        record(surface or expected_action, "invalid")
        raise HTTPException(400, "Turnstile challenge missing or invalid")
    if not TURNSTILE_EXPECTED_HOSTNAMES:
        # Refuse to run without an allowlist in production — prevents
        # tokens from arbitrary domains from being accepted.
        logger.error("TURNSTILE_HOSTNAMES is empty — refusing to verify")
        record(surface or expected_action, "unavailable")
        raise HTTPException(500, "Anti-abuse configuration missing")
    # Outside the API lifespan the caller owns a single short-lived connection.
    shared = _clients.get(asyncio.get_running_loop())
    async with (nullcontext(shared) if shared is not None else httpx.AsyncClient(timeout=10.0)) as cli:
        try:
            r = await cli.post(
                TURNSTILE_VERIFY_URL,
                data={
                    "secret": TURNSTILE_SECRET,
                    "response": token,
                    "remoteip": ip,
                },
                headers={"Content-Type": "application/x-www-form-urlencoded"},
            )
            if r.status_code != 200:
                raise RuntimeError(f"siteverify http {r.status_code}")
            data = r.json()
        except Exception as e:
            logger.warning("Turnstile verification unavailable (%s)", type(e).__name__)
            record(surface or expected_action, "unavailable")
            raise HTTPException(502, "Anti-abuse verification unavailable")
    if not data.get("success"):
        raw = data.get("error-codes")
        codes = {c for c in raw if isinstance(c, str) and c in _KNOWN_CODES} if isinstance(raw, list) else set()
        unavailable = bool(codes & _UNAVAILABLE_CODES)
        outcome = "unavailable" if unavailable else "rejected"
        logger.log(logging.WARNING if unavailable else logging.INFO, "Turnstile %s (%s)",
                   outcome, ", ".join(sorted(codes)) or "unknown")
        record(surface or expected_action, outcome)
        raise HTTPException(403, "Anti-abuse check failed. Please refresh and retry.")
    # Enforce action — a token minted for a different surface must not be
    # accepted here.
    if data.get("action") and data.get("action") != expected_action:
        logger.info("Turnstile action mismatch: got=%s want=%s", data.get("action"), expected_action)
        record(surface or expected_action, "mismatch")
        raise HTTPException(403, "Anti-abuse token action mismatch")
    # Enforce hostname allowlist.
    host = (data.get("hostname") or "").lower()
    if host and host not in TURNSTILE_EXPECTED_HOSTNAMES:
        logger.info("Turnstile hostname mismatch: %s not in allowlist", host)
        record(surface or expected_action, "mismatch")
        raise HTTPException(403, "Anti-abuse token from unexpected host")
    record(surface or expected_action, "verified")


def is_web_request(request: Request) -> bool:
    """Whether the request says it came from a browser (the web app). See the module note: a claim, not a proof."""
    return any(request.headers.get(h) for h in _BROWSER_HEADERS)


# What a dealer sees when the check stops a sign-in form: plain words, whatever the cause.
_UNAVAILABLE = "This form is temporarily unavailable. Please try again later."
_FRIENDLY = {502: "The security check is unavailable right now. Please try again in a moment.",
             503: _UNAVAILABLE, 500: _UNAVAILABLE}
_CHECK_FAILED = "The security check didn't pass. Please try again."


async def require_for_web(request: Request, action: str) -> None:
    """The sign-in forms' check: a browser request needs a valid token for `action` (header X-Turnstile-Token); the
    phone app, which can't make one, is let through. Call it before any work on the form."""
    if not is_web_request(request):
        return
    if not TURNSTILE_SECRET:
        # Unlike the public valuation form, sign-in doesn't fail closed here: a server switched on before its secret is
        # set would lock every dealer out of the web app. This is no weaker than before the check existed, and the
        # error below shows in the logs on every sign-in until the secret is set.
        if IS_PRODUCTION:
            logger.error("TURNSTILE_SECRET is not set: sign-in forms run without the security check")
        return
    import governance
    try:
        surface = "onboarding" if request.url.path == "/api/access-requests/draft" else action
        await verify(request.headers.get(TOKEN_HEADER), governance.request_ip(request) or "unknown", action, surface=surface)
    except HTTPException as e:
        raise HTTPException(e.status_code, _FRIENDLY.get(e.status_code, _CHECK_FAILED)) from None
