"""Boundary of the Cape Town development deployment. The host provides two read-only, bounded files."""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import time

ROOT = Path("/run/tradeapp-dev")
SITE = "https://dev.tradeapp.co.za"
NAMESPACE = "aws-cpt-dev"
HEALTH = ("gateway", "tunnel", "api", "market", "notifications", "lago", "timer")
NOTES = {
    "operations": "Cape Town · Cloudflare Tunnel → AWS · RDS and Valkey",
    "security": "Cloudflare Tunnel · local security events only. Worker analytics belong to the original site.",
    "billing": "Cape Town · isolated Lago test billing · no real payments",
    "costs": "AWS primary · R2 media · Railway and Neon recovery. Legacy provider readings may predate migration.",
    "backups": "Cape Town → Frankfurt · Railway holds an initial cold copy. Recovery is manual.",
}


def selected():
    return (os.getenv("TRADEAPP_SCALE_NAMESPACE") == NAMESPACE
            or os.getenv("APP_PUBLIC_URL", "").rstrip("/") == SITE or ROOT.is_dir())


def active():
    return (os.getenv("APP_STAGE") == "development" and os.getenv("TRADEAPP_SCALE_NAMESPACE") == NAMESPACE
            and os.getenv("APP_PUBLIC_URL", "").rstrip("/") == SITE)


def _read(name):
    try:
        with (ROOT / name).open("rb") as f:
            raw = f.read(4097)
        value = json.loads(raw) if len(raw) <= 4096 else None
        return value if type(value) is dict else {}
    except (OSError, ValueError, RecursionError):
        return {}  # silent-ok: no recipients and no positive evidence when unavailable


def allowed(channel, recipient):
    """Check the actual final destination. A missing mount, invalid identity or empty list denies delivery."""
    if not selected():
        return True
    if not active() or not isinstance(recipient, str):
        return False
    expected = _read("recipients.json").get(channel)
    if not isinstance(expected, str) or not expected:
        return False
    if channel == "sms":
        return bool(re.fullmatch(r"\+[1-9][0-9]{7,14}", expected) and recipient == expected)
    if channel == "email":
        return bool(re.fullmatch(r"[a-zA-Z0-9._+-]+@[a-zA-Z0-9.-]+", expected)
                    and expected.isascii() and recipient.isascii() and recipient.lower() == expected.lower())
    return False


def queued():
    """Do not drain historic Railway jobs, unrelated in-app workflows or push registrations on the mirror."""
    if not selected():
        return {}
    return {"aws_development_notice": True, "channel": {"$in": ["email", "helpdesk_email", "notify.v1"]}}


def evidence(now=None):
    now = int(time.time()) if now is None else now
    x = _read("health.json") if active() else {}
    at = x.get("at")
    if x.get("version") != 1 or type(at) is not int or not 0 <= now - at <= 180:
        return {}
    out = {"at": at}
    for key in HEALTH:
        if type(x.get(key)) is bool:
            out[key] = x[key]
    for key in ("copy", "restore", "media", "bytes", "count", "release"):
        v = x.get(key)
        if type(v) is int and 0 < v <= (10**14 if key in ("media", "bytes", "count") else at):
            out[key] = v
    for key in ("matched", "last_failed", "restore_failed", "web_verified", "db_backup", "ops_backup"):
        if type(x.get(key)) is bool:
            out[key] = x[key]
    return out
