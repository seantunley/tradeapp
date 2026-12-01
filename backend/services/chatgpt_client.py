"""One AI call on the connected ChatGPT subscription: the Responses API on the ChatGPT backend.

`chatgpt.com/backend-api/codex/responses` is NOT OpenAI's public API. The request shape follows the Codex CLI and
OpenClaw (via the owner's CRM, src/lib/codex.ts) and can change without notice: a change shows up as a clear
"AI unavailable: ..." error on the AI feature, never as a crash. The backend only streams and requires
`store: false`; the stream is read to the end and folded into text by chatgpt_protocol.parse_stream.

A model the backend refuses (retired, not on this plan) is not the end of the call: the next model in
chatgpt_protocol.MODELS is tried, and whichever answers is saved as the chosen model, on the audit trail.
"""
from __future__ import annotations

import uuid

import httpx

import governance
from core.config import logger
from services import ai_settings, chatgpt_auth
from services import chatgpt_protocol as proto
from services.ai_settings import AiUnavailable

RESPONSES_URL = "https://chatgpt.com/backend-api/codex/responses"


async def respond(instructions: str, items: list, configured: str, timeout: float = 120) -> tuple[str, str]:
    """(reply text, model that answered) for these Responses `input` items, trying the `configured` model first.
    Raises AiUnavailable."""
    access, account_id = await chatgpt_auth.access_token()
    session_id = str(uuid.uuid4())

    async def send(token: str, account: str | None, model: str) -> httpx.Response:
        headers = {"Authorization": f"Bearer {token}", "Accept": "text/event-stream", "session-id": session_id}
        if account:
            headers["chatgpt-account-id"] = account
        body = {"model": model, "instructions": instructions or "You are a helpful assistant.", "input": items,
                "tools": [], "tool_choice": "auto", "parallel_tool_calls": False, "store": False, "stream": True}
        async with chatgpt_auth.http(timeout) as h:
            return await h.post(RESPONSES_URL, json=body, headers=headers)

    refused: list[str] = []
    for model in proto.model_candidates(configured):
        try:
            res = await send(access, account_id, model)
            if res.status_code == 401:  # revoked before its stated expiry: renew once; a second 401 is an answer
                access, account_id = await chatgpt_auth.access_token(force_refresh=True)
                res = await send(access, account_id, model)
        except httpx.HTTPError:
            logger.warning("ChatGPT responses request failed", exc_info=True)
            raise AiUnavailable("could not reach ChatGPT.")
        if res.status_code >= 400:
            if proto.is_model_rejection(res.status_code, res.text):
                refused.append(f"{model} ({res.status_code})")
                continue
            logger.warning("ChatGPT backend refused the request (%s): %s", res.status_code, res.text[:300])
            if res.status_code == 429:
                raise AiUnavailable("ChatGPT is over its plan's usage limit (429). It lifts on its own; try later.")
            if res.status_code == 401:
                raise AiUnavailable("ChatGPT refused the sign-in (401). An admin must sign in again (cockpit > AI).")
            raise AiUnavailable(f"ChatGPT refused the request ({res.status_code}).")
        parsed = proto.parse_stream(res.text)
        if parsed["failed"]:
            if proto.is_model_rejection(400, parsed["failed"]):
                refused.append(f"{model} ({parsed['failed'][:60]})")
                continue
            raise AiUnavailable(f"ChatGPT could not answer: {parsed['failed'][:120]}")
        if parsed["incomplete"]:
            raise AiUnavailable("ChatGPT's answer was cut off before it finished.")
        if model != configured:
            await _switch_model(configured, model, refused)
        return parsed["text"], model
    raise AiUnavailable(f"ChatGPT refused every model ({', '.join(refused)}). Choose one your plan offers (cockpit > AI).")


async def _switch_model(before: str, after: str, refused: list[str]) -> None:
    doc = await ai_settings.load()
    await ai_settings.save({"models": {**doc["models"], "chatgpt": after}})
    await governance.record("ai.model_switched", f"ChatGPT model switched automatically from {before} to {after}",
                            entity_type=ai_settings.COLLECTION, entity_id=ai_settings.DOC_ID,
                            details={"provider": "chatgpt", "from": before, "to": after, "refused": refused})
