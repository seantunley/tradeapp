"""The pure half of the ChatGPT-subscription AI provider: model table, token timing, JWT claims and the
Responses event stream. No network and no database, so tests execute it directly. services/chatgpt_auth.py and
services/chatgpt_client.py do the I/O.

Ported from the owner's CRM (src/lib/codexProtocol.ts), which follows the Codex CLI and OpenClaw.
"""
from __future__ import annotations

import base64
import json
import re
import time
from datetime import date
from typing import Optional

# The model a fresh connection uses. Chosen on evidence in the CRM (23 Sep 2026): the strongest model every
# ChatGPT-signed-in account was being rolled onto. An account without it is refused and falls through the list.
DEFAULT_MODEL = "gpt-6-sol"

# What the picker offers and what a refused model falls back to, in order. MODELS RETIRE ON A SCHEDULE AND A
# STORED CHOICE DOES NOT KNOW: when OpenAI publishes a new lineup, update this table (most broadly available
# first) and rebuild the AI Layer PDF.
MODELS: list[tuple[str, str]] = [
    ("gpt-6-sol", "GPT-6 Sol (best quality, rolling out)"),
    ("gpt-5.6-terra", "GPT-5.6 Terra (every ChatGPT plan)"),
    ("gpt-6-astra", "GPT-6 Astra (richer, slower)"),
    ("gpt-6-luna", "GPT-6 Luna (fast)"),
    ("gpt-5.6-luna", "GPT-5.6 Luna (fastest)"),
]
MODEL_IDS = [m for m, _ in MODELS]

# Withdrawn from ChatGPT-authenticated Codex, from the date given: a stored choice of one is skipped, not tried.
RETIRED: dict[str, str] = {"gpt-5.4": "2026-08-31", "gpt-5.4-mini": "2026-08-31", "gpt-5.5": "2026-10-14"}

# Renew this long before stated expiry, so a token cannot lapse mid-request.
REFRESH_MARGIN_SEC = 5 * 60


def is_retired(model: str, today: Optional[date] = None) -> bool:
    when = RETIRED.get(model.strip().lower())
    return bool(when) and (today or date.today()).isoformat() >= when


def model_candidates(configured: Optional[str], today: Optional[date] = None) -> list[str]:
    """The configured model first (unless retired), then the fallbacks, without repeats."""
    chosen = (configured or "").strip()
    first = [chosen] if chosen and not is_retired(chosen, today) else []
    return list(dict.fromkeys(first + MODEL_IDS))


def is_model_rejection(status: int, message: str) -> bool:
    """The backend refusing the MODEL (retired, unknown, not on this plan), as opposed to a usage limit, an outage
    or an expired sign-in, which fail the same whatever model is asked for."""
    if status in (401, 429) or status >= 500:
        return False
    return bool(re.search(r"model", message, re.I) and re.search(
        r"not (found|supported|available)|unsupported|unknown|invalid|retired|does not exist|no longer|deprecated|access",
        message, re.I))


def needs_refresh(expires_at: Optional[float], now: Optional[float] = None) -> bool:
    return not expires_at or expires_at - (now or time.time()) < REFRESH_MARGIN_SEC


def jwt_claims(token: Optional[str]) -> dict:
    """The payload of an OpenAI token, DECODED, never verified: it came straight from auth.openai.com over TLS and
    is only used to label the connection and address our own requests back to OpenAI."""
    try:
        part = (token or "").split(".")[1]
        return json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))
    except Exception:
        return {}


def account_info(id_token: Optional[str], access_token: Optional[str]) -> dict:
    """Account id (sent as `chatgpt-account-id`), e-mail and plan, from whichever token carries them."""
    out: dict = {"account_id": None, "email": None, "plan": None}
    for claims in (jwt_claims(id_token), jwt_claims(access_token)):
        auth = claims.get("https://api.openai.com/auth") or {}
        profile = claims.get("https://api.openai.com/profile") or {}
        out["account_id"] = out["account_id"] or auth.get("chatgpt_account_id")
        out["plan"] = out["plan"] or auth.get("chatgpt_plan_type")
        out["email"] = out["email"] or claims.get("email") or profile.get("email")
    return out


def _output_text(response) -> str:
    output = (response or {}).get("output") if isinstance(response, dict) else None
    if not isinstance(output, list):
        return ""
    return "".join(part.get("text") or "" for item in output if isinstance(item, dict) and item.get("type") == "message"
                   for part in (item.get("content") or []) if isinstance(part, dict) and part.get("type") == "output_text")


def _error_text(source) -> Optional[str]:
    if not isinstance(source, dict):
        return None
    err = source.get("error")
    msg = (err.get("message") if isinstance(err, dict) else None) or source.get("message")
    return msg if isinstance(msg, str) and msg else None


def parse_stream(raw: str) -> dict:
    """Fold a Responses API event stream into {text, incomplete, failed}.

    With `store: false` the ChatGPT backend sends `response.completed` with an EMPTY output (measured live in the
    CRM), so the text is taken, in order of authority: the completed output, the finished output items, the raw
    deltas. Only a terminal event means finished: a stream that just stops is `incomplete` and must not be used."""
    deltas = items = completed = ""
    incomplete = terminal = False
    failed = None
    for line in raw.splitlines():
        if not line.startswith("data:"):
            continue
        data = line[5:].strip()
        if not data or data == "[DONE]":
            continue
        try:
            event = json.loads(data)
        except ValueError:
            continue
        kind = event.get("type") if isinstance(event, dict) else None
        if kind == "response.output_text.delta" and isinstance(event.get("delta"), str):
            deltas += event["delta"]
        elif kind == "response.output_item.done":
            items += _output_text({"output": [event.get("item")]})
        elif kind in ("response.completed", "response.incomplete"):
            terminal = True
            incomplete = incomplete or kind == "response.incomplete"
            completed = _output_text(event.get("response"))
        elif kind == "response.failed":
            terminal, failed = True, _error_text(event.get("response")) or "response.failed"
        elif kind == "error":
            terminal, failed = True, _error_text(event) or "error"
    return {"text": (completed or items or deltas).strip(), "incomplete": incomplete or not terminal, "failed": failed}
