"""The pure half of the ChatGPT-subscription AI provider: model table, token timing, JWT claims and the
Responses event stream. No network and no database, so tests execute it directly. services/chatgpt_auth.py,
chatgpt_tokens.py and chatgpt_client.py do the I/O.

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
# ChatGPT-signed-in account was being rolled onto.
DEFAULT_MODEL = "gpt-6-sol"

# What the picker offers. MODELS RETIRE ON A SCHEDULE AND A STORED CHOICE DOES NOT KNOW: when OpenAI publishes a
# new lineup, update this table and rebuild the AI Layer PDF. A model the account can't use is reported, never
# swapped for another behind the admin's back: the admin chooses (cockpit > AI).
MODELS: list[tuple[str, str]] = [
    ("gpt-6-sol", "GPT-6 Sol (best quality, rolling out)"),
    ("gpt-5.6-terra", "GPT-5.6 Terra (every ChatGPT plan)"),
    ("gpt-6-astra", "GPT-6 Astra (richer, slower)"),
    ("gpt-6-luna", "GPT-6 Luna (fast)"),
    ("gpt-5.6-luna", "GPT-5.6 Luna (fastest)"),
]
MODEL_IDS = [m for m, _ in MODELS]

# Withdrawn from ChatGPT-authenticated Codex, from the date given.
RETIRED: dict[str, str] = {"gpt-5.4": "2026-08-31", "gpt-5.4-mini": "2026-08-31", "gpt-5.5": "2026-10-14"}

# Renew this long before stated expiry, so a token cannot lapse mid-request.
REFRESH_MARGIN_SEC = 5 * 60


def is_retired(model: str, today: Optional[date] = None) -> bool:
    when = RETIRED.get(model.strip().lower())
    return bool(when) and (today or date.today()).isoformat() >= when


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
    except Exception:  # silent-ok: a token that won't decode means not signed in (no claims): the caller is treated as anonymous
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


def _parts(response) -> list[dict]:
    output = (response or {}).get("output") if isinstance(response, dict) else None
    if not isinstance(output, list):
        return []
    return [part for item in output if isinstance(item, dict) and item.get("type") == "message"
            for part in (item.get("content") or []) if isinstance(part, dict)]


def _text(parts: list[dict]) -> str:
    return "".join(p.get("text") or "" for p in parts if p.get("type") == "output_text" and isinstance(p.get("text"), str))


def _refused(parts: list[dict]) -> bool:
    return any(p.get("type") == "refusal" for p in parts)


class StreamReader:
    """Folds a Responses API event stream, line by line, into text: so the caller can stop reading the moment the
    answer grows past `max_chars`, or the stream past its event cap, instead of buffering whatever arrives.

    With `store: false` the ChatGPT backend sends `response.completed` with an EMPTY output (measured live in the
    CRM), so the text is taken, in order of authority: the completed output, the finished output items, the raw
    deltas. Only a terminal event means finished: a stream that just stops is `incomplete` and must not be used.
    Error text from the backend is never kept (it can echo the input): only that the answer failed."""

    def __init__(self, max_chars: int = 20_000):
        self.max_chars = max_chars
        self.deltas = self.items = self.completed = ""
        self.events = 0
        self.terminal = self.incomplete = self.refused = self.too_long = False
        self.failed: Optional[str] = None  # a short code, never the backend's message
        self.model: Optional[str] = None  # the model that actually answered, as the backend reports it

    def feed(self, line: str) -> None:
        if not line.startswith("data:"):
            return
        data = line[5:].strip()
        if not data or data == "[DONE]":
            return
        try:
            event = json.loads(data)
        except ValueError:
            return
        self.events += 1
        kind = event.get("type") if isinstance(event, dict) else None
        if kind == "response.output_text.delta" and isinstance(event.get("delta"), str):
            self.deltas += event["delta"]
        elif kind in ("response.refusal.delta", "response.refusal.done"):
            self.refused = True
        elif kind == "response.output_item.done":
            parts = _parts({"output": [event.get("item")]})
            self.items += _text(parts)
            self.refused = self.refused or _refused(parts)
        elif kind in ("response.completed", "response.incomplete"):
            self.terminal = True
            self.incomplete = self.incomplete or kind == "response.incomplete"
            parts = _parts(event.get("response"))
            self.completed = _text(parts)
            model = (event.get("response") or {}).get("model") if isinstance(event.get("response"), dict) else None
            self.model = model if isinstance(model, str) and len(model) <= 64 else self.model
            if isinstance(event.get("response"), dict):
                from core.running_costs.tokens import observe
                observe(event["response"].get("usage"), self.model)
            self.refused = self.refused or _refused(parts)
        elif kind == "response.failed":
            self.terminal, self.failed = True, _error_code(event.get("response")) or "failed"
        elif kind == "error":
            self.terminal, self.failed = True, _error_code(event) or "error"
        self.too_long = max(len(self.deltas), len(self.items), len(self.completed)) > self.max_chars

    def result(self) -> dict:
        return {"text": (self.completed or self.items or self.deltas).strip(), "failed": self.failed,
                "incomplete": self.incomplete or not self.terminal, "refused": self.refused,
                "too_long": self.too_long, "model": self.model}


def _error_code(source) -> Optional[str]:
    """The error's machine code (`model_not_found`, `rate_limit_exceeded`...), never its message."""
    if not isinstance(source, dict):
        return None
    err = source.get("error")
    code = err.get("code") if isinstance(err, dict) else source.get("code")
    return code if isinstance(code, str) and re.fullmatch(r"[a-z0-9_.-]{1,60}", code) else None


def parse_stream(raw: str, max_chars: int = 20_000) -> dict:
    reader = StreamReader(max_chars)
    for line in raw.splitlines():
        reader.feed(line)
    return reader.result()
