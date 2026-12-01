"""One AI call on the connected ChatGPT subscription: the Responses API on the ChatGPT backend.

`chatgpt.com/backend-api/codex/responses` is NOT OpenAI's public API. The request shape follows the Codex CLI and
OpenClaw (via the owner's CRM, src/lib/codex.ts) and can change without notice: a change shows up as a clear
"AI unavailable: ..." error on the AI feature, never as a crash. The backend only streams and requires
`store: false`.

Bounded on every side: one absolute deadline for the whole call (renewal included), the stream read line by line
and abandoned past MAX_STREAM_BYTES or MAX_EVENTS, the answer abandoned past `max_chars`. One renewal on a 401, and
no other retry: a refused model is reported (the admin chooses another), never swapped. Nothing the backend sends
back is logged or passed on: it can echo the input. Failures are reported to services/ai_guard (the breaker).
"""
from __future__ import annotations

import asyncio
import uuid
from typing import Optional

import httpx

from core.config import logger
from services import ai_guard, chatgpt_auth, chatgpt_tokens
from services import chatgpt_protocol as proto
from services.ai_settings import AiUnavailable

RESPONSES_URL = "https://chatgpt.com/backend-api/codex/responses"
DEADLINE_SEC = 90
MAX_STREAM_BYTES = 2_000_000
MAX_EVENTS = 20_000
PROVIDER = "chatgpt"


async def respond(instructions: str, items: list, model: str, max_chars: int = 20_000,
                  expect: Optional[tuple] = None) -> tuple[str, str]:
    """(reply text, the model that actually answered) for these Responses `input` items on `model`. Raises
    AiUnavailable."""
    if proto.is_retired(model):
        raise AiUnavailable(f"the ChatGPT model {model} has been retired. Choose another (cockpit > AI).")
    try:
        return await asyncio.wait_for(_respond(instructions, items, model, max_chars, expect), DEADLINE_SEC)
    except asyncio.TimeoutError:
        ai_guard.failed(PROVIDER)
        raise AiUnavailable(f"ChatGPT did not answer within {DEADLINE_SEC} seconds.")


async def _respond(instructions: str, items: list, model: str, max_chars: int,
                   expect: Optional[tuple]) -> tuple[str, str]:
    access, account_id = await chatgpt_tokens.access_token(expect=expect)
    session_id = str(uuid.uuid4())
    result = await _send(access, account_id, model, instructions, items, session_id, max_chars)
    if result.get("status") == 401:  # revoked before its stated expiry: renew once; a second 401 is an answer
        access, account_id = await chatgpt_tokens.access_token(force_refresh=True, expect=expect)
        result = await _send(access, account_id, model, instructions, items, session_id, max_chars)
    status = result.get("status")
    if status:
        _fail(status, result)
    out = result["reply"]
    if out["too_long"]:
        raise AiUnavailable("ChatGPT's answer was longer than allowed and was not used.")
    if out["failed"]:
        ai_guard.failed(PROVIDER)
        raise AiUnavailable(f"ChatGPT could not answer ({out['failed']}).")
    if out["refused"]:
        raise AiUnavailable("ChatGPT declined to answer this request.")
    if out["incomplete"]:
        raise AiUnavailable("ChatGPT's answer was cut off before it finished.")
    if not out["text"]:
        raise AiUnavailable("ChatGPT returned an empty answer.")
    ai_guard.succeeded(PROVIDER)
    return out["text"], out["model"] or model


def _fail(status: int, result: dict) -> None:
    logger.warning("ChatGPT backend refused the request (%s, %s)", status, result.get("kind"))
    if result.get("kind") == "model":
        raise AiUnavailable("this ChatGPT account can't use the chosen model. Choose another (cockpit > AI).")
    if status == 429:
        ai_guard.failed(PROVIDER, retry_after=result.get("retry_after") or 300)
        raise AiUnavailable("ChatGPT is over its plan's usage limit (429). It lifts on its own; try later.")
    if status == 401:
        raise AiUnavailable("ChatGPT refused the sign-in (401). An admin must sign in again (cockpit > AI).")
    if status >= 500 or status == 599:
        ai_guard.failed(PROVIDER)
    raise AiUnavailable("could not reach ChatGPT." if status == 599 else f"ChatGPT refused the request ({status}).")


async def _send(token: str, account: Optional[str], model: str, instructions: str, items: list, session_id: str,
                max_chars: int) -> dict:
    """{"status": n, "kind": ..., "retry_after": s} for a refusal (599: unreachable), else {"reply": {...}}."""
    headers = {"Authorization": f"Bearer {token}", "Accept": "text/event-stream", "session-id": session_id}
    if account:
        headers["chatgpt-account-id"] = account
    body = {"model": model, "instructions": instructions or "You are a helpful assistant.", "input": items,
            "tools": [], "tool_choice": "auto", "parallel_tool_calls": False, "store": False, "stream": True}
    reader = proto.StreamReader(max_chars)
    size = 0
    try:
        async with chatgpt_auth.http(timeout=30) as h:
            async with h.stream("POST", RESPONSES_URL, json=body, headers=headers) as res:
                if res.status_code >= 400:
                    head = (await res.aread())[:4000].decode("utf-8", "replace")
                    kind = "model" if proto.is_model_rejection(res.status_code, head) else None
                    return {"status": res.status_code, "kind": kind, "retry_after": _seconds(res.headers.get("retry-after"))}
                async for line in res.aiter_lines():
                    size += len(line) + 1
                    if size > MAX_STREAM_BYTES or reader.events > MAX_EVENTS:
                        reader.too_long = True
                        break
                    reader.feed(line)
                    if reader.too_long or reader.terminal:
                        break
    except httpx.HTTPError:
        logger.warning("ChatGPT responses request failed (network)")
        return {"status": 599}
    return {"reply": reader.result()}


def _seconds(value: Optional[str]) -> Optional[float]:
    try:
        return float(value) if value else None
    except ValueError:
        return None
