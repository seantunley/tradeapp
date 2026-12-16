"""
Minimal chat client (LlmChat, UserMessage, ImageContent) used by the app's AI features. It calls the providers
directly.

    with_model("openai", ...)  the app's text AI (market analysis, tyre estimate, insights, ad copy). Routed to
                               the provider and model an admin chose in the cockpit (services/ai_settings.py):
                                 openai_api     OPENAI_API_KEY, pay per token (the default)
                                 anthropic_api  Claude, with the key loaded in the cockpit, pay per token
                                                (services/anthropic_client.py)
                                 chatgpt        a ChatGPT subscription, for testing (services/chatgpt_client.py)
                               Every call names its purpose (ai_settings.PURPOSES) and who it is for
                               (`for_purpose`), passes services/ai_guard (quotas, in-flight cap, breaker), and
                               records what really answered: `provider_used`, `model_used`.
    with_model("gemini", ...)  licence-disc photo reading (GEMINI_API_KEY, the model the caller names)

Inputs are capped (MAX_INPUT_CHARS, MAX_HISTORY turns); the subscription provider takes text only. The `api_key`
argument callers pass is ignored; keys come from the environment. When the text AI can't run, the error says why,
starting "AI unavailable: ", in our own words, for the log and the cockpit; `public_error` is the plain line a caller
may show a dealer (no AI wording, #378).
"""
from __future__ import annotations

import asyncio
import base64
import os
import re
from dataclasses import dataclass, field
from typing import Optional

from core.running_costs import tokens as cost_tokens

MAX_INPUT_CHARS = 60_000
MAX_IMAGE_B64 = 8_000_000  # base64 characters of images in one request (~6 MB)
MAX_HISTORY = 4
DEFAULT_MAX_TOKENS = 2_000
API_TIMEOUT_SEC = 90

# Data minimisation before any text leaves for a provider: free-text fields typed by dealers can hold personal
# details. E-mail addresses, phone numbers and South African ID numbers are masked; a VIN keeps its first 11
# characters (maker, model, year, plant: what a valuation needs) and loses its serial, which identifies one car.
_EMAIL = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")
_PHONE = re.compile(r"(?<!\w)(?:\+27|0)[\s-]?\d{2}[\s-]?\d{3}[\s-]?\d{4}(?!\d)")
_ID_NUMBER = re.compile(r"(?<!\d)\d{13}(?!\d)")
_VIN = re.compile(r"\b([A-HJ-NPR-Z0-9]{11})[A-HJ-NPR-Z0-9]{6}\b", re.IGNORECASE)


async def _close(client) -> None:
    """Close an SDK client (its connection pool) whatever the call's outcome; a failure to close is not the call's."""
    close = getattr(client, "aclose", None) or getattr(client, "close", None)  # genai's async client: aclose
    if close:
        try:
            await close()
        except Exception:  # silent-ok: closing a connection that is already gone
            pass


def minimise(text: str) -> str:
    text = _EMAIL.sub("[email removed]", text)
    text = _ID_NUMBER.sub("[ID number removed]", text)
    text = _PHONE.sub("[phone removed]", text)
    return _VIN.sub(r"\1******", text)


@dataclass
class ImageContent:
    image_base64: str
    mime_type: str = "image/jpeg"


@dataclass
class UserMessage:
    text: str
    file_contents: list = field(default_factory=list)


PUBLIC_ERROR = "it can't be made right now. Try again later."


def public_error(e: Exception) -> str:
    """What a caller may show a user: one plain line, never the provider's text nor ours (which names the AI and its
    provider). Dealers never see AI wording (owner's rule, 5 December 2026, #378); the reason stays in the log and
    the admin cockpit's AI status."""
    from core.config import logger
    from services.ai_settings import AiUnavailable

    if isinstance(e, AiUnavailable):  # our own wording, never a provider's text: safe to log
        logger.warning("AI request not answered: %s", e)
    return PUBLIC_ERROR


class LlmChat:
    def __init__(self, api_key: str | None = None, session_id: str | None = None, system_message: str = ""):
        self.session_id = session_id
        self.system_message = system_message
        self.provider, self.model = "openai", "gpt-5.2"
        self.provider_used: str | None = None
        self.model_used: str | None = None
        self.max_tokens: int | None = None
        self.purpose: Optional[str] = None
        self.user_id: Optional[str] = None
        self.dealership_id: Optional[str] = None
        self._history: list[tuple[UserMessage, str]] = []  # same session = same conversation, as before

    def with_model(self, provider: str, model: str) -> "LlmChat":
        self.provider, self.model = provider, model
        return self

    def with_max_tokens(self, n: int) -> "LlmChat":
        self.max_tokens = n
        return self

    def for_purpose(self, purpose: str, user_id: Optional[str] = None,
                    dealership_id: Optional[str] = None) -> "LlmChat":
        self.purpose, self.user_id, self.dealership_id = purpose, user_id, dealership_id
        return self

    async def send_message(self, message: UserMessage) -> str:
        if self.provider == "openai":
            # Masked once, here, so the conversation history keeps the masked text too.
            message = UserMessage(text=minimise(message.text), file_contents=message.file_contents)
            reply = await self._text_ai(message)
        elif self.provider == "gemini":
            async with cost_tokens.capture("gemini", self.model, "licence_disc"):
                reply = await self._gemini(message)
        else:
            raise RuntimeError(f"llm_compat: provider '{self.provider}' is not configured")
        # Kept masked: a reply can echo the input, and history is sent again with the next turn.
        self._history = (self._history + [(message, minimise(reply) if self.provider == "openai" else reply)])[-MAX_HISTORY:]
        return reply

    async def _text_ai(self, message: UserMessage) -> str:
        from services import ai_guard, ai_settings
        from services.ai_settings import AiUnavailable

        if self.purpose not in ai_settings.PURPOSES:
            raise AiUnavailable(f"this AI request has no approved purpose ({self.purpose or 'none'}).")
        turns = self._history + [(message, "")]
        size = len(self.system_message) + sum(len(m.text) + len(r) for m, r in turns)
        image_bytes = sum(len(f.image_base64) for m, _ in turns for f in m.file_contents)
        if size > MAX_INPUT_CHARS or image_bytes > MAX_IMAGE_B64:
            raise AiUnavailable("the request is too large for the AI.")
        chosen = await ai_settings.load()
        provider = "anthropic_api" if chosen["provider"] == "anthropic_api" else "openai_api"
        conn = chosen.get("chatgpt") or {}
        owner = conn.get("connected_by")
        expect = None
        if chosen["provider"] == "chatgpt" and owner and (self.user_id == owner or ai_settings.subscription_enabled()):
            # Where the subscription is allowed (development and local servers, never the commercial service,
            # subscription_enabled), it serves every user's requests, so the owner can test every screen (owner's
            # decision, 5 December 2026). Where it isn't, the admin who connected it is refused plainly, never sent
            # to another provider, and everyone else stays on the API key.
            if not ai_settings.subscription_enabled():
                raise AiUnavailable("ChatGPT subscription mode is switched off on this server. Choose the OpenAI API "
                                    "key (cockpit > AI).")
            if conn.get("generation") is None:  # a connection from before generations: reconnect it
                raise AiUnavailable("the ChatGPT connection needs reconnecting (cockpit > AI).")
            provider = "chatgpt"
            # The connection this request was routed on: if another operator reconnects before its token is
            # fetched, the request is refused, never sent on someone else's subscription.
            expect = (owner, conn.get("generation"))
        model = chosen["models"][provider]
        if provider == "chatgpt" and image_bytes:
            raise AiUnavailable("images are not sent to the ChatGPT subscription.")
        async with (ai_guard.admitted(provider, self.user_id, self.dealership_id),
                    cost_tokens.capture(provider, model, self.purpose)):
            if provider == "chatgpt":
                reply, answered = await self._chatgpt(message, model, expect)
            elif provider == "anthropic_api":
                reply, answered = await self._claude(message, model, chosen)
            else:
                reply, answered = await self._openai(message, model)
        self.provider_used, self.model_used = provider, answered
        return reply

    async def _chatgpt(self, message: UserMessage, model: str, expect: tuple) -> tuple[str, str]:
        from services import chatgpt_client

        def user(m: UserMessage) -> dict:
            return {"type": "message", "role": "user", "content": [{"type": "input_text", "text": m.text}]}

        items = []
        for m, r in self._history:
            items += [user(m), {"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": r}]}]
        items.append(user(message))
        # The backend's own output cap is unverified, so the answer is capped as it streams: ~4 characters a token.
        return await chatgpt_client.respond(minimise(self.system_message), items, model, expect=expect,
                                            max_chars=4 * (self.max_tokens or DEFAULT_MAX_TOKENS))

    async def _claude(self, message: UserMessage, model: str, chosen: dict) -> tuple[str, str]:
        from services import anthropic_client
        from services.ai_settings import AiUnavailable

        key = anthropic_client.stored_key(chosen)
        if not key:
            raise AiUnavailable("no Anthropic API key is loaded. Load one in the admin cockpit (AI).")
        turns = [(m.text, m.file_contents, r) for m, r in self._history] + [(message.text, message.file_contents, "")]
        return await anthropic_client.respond(key, model, minimise(self.system_message), turns,
                                              self.max_tokens or DEFAULT_MAX_TOKENS)

    async def _openai(self, message: UserMessage, model: str) -> tuple[str, str]:
        from services import ai_guard
        from services.ai_settings import AiUnavailable

        key = os.environ.get("OPENAI_API_KEY")
        if not key:
            raise AiUnavailable("OPENAI_API_KEY is not set. Set it, or (for testing) connect ChatGPT in the admin "
                                "cockpit (AI) and choose it as the provider.")
        import openai

        def content(m: UserMessage):
            if not m.file_contents:
                return m.text
            parts = [{"type": "text", "text": m.text}]
            for f in m.file_contents:
                parts.append({"type": "image_url", "image_url": {"url": f"data:{f.mime_type};base64,{f.image_base64}"}})
            return parts

        messages = [{"role": "system", "content": minimise(self.system_message)}] if self.system_message else []
        for m, r in self._history:
            messages += [{"role": "user", "content": content(m)}, {"role": "assistant", "content": r}]
        messages.append({"role": "user", "content": content(message)})
        client = openai.AsyncOpenAI(api_key=key, timeout=API_TIMEOUT_SEC, max_retries=0)
        try:  # one absolute deadline for the whole call; no SDK retries (the breaker decides about trying again)
            resp = await asyncio.wait_for(client.chat.completions.create(
                model=model, messages=messages, max_completion_tokens=self.max_tokens or DEFAULT_MAX_TOKENS),
                API_TIMEOUT_SEC)
            cost_tokens.observe(getattr(resp, "usage", None), getattr(resp, "model", None))
        except asyncio.TimeoutError:
            ai_guard.failed("openai_api")
            raise AiUnavailable(f"the OpenAI API did not answer within {API_TIMEOUT_SEC} seconds.") from None
        except Exception as e:  # the SDK's errors carry the provider's text: only the status is kept
            status = getattr(e, "status_code", None)
            retry = getattr(getattr(e, "response", None), "headers", {}).get("retry-after") if status == 429 else None
            if status == 429 or status is None or status >= 500:
                ai_guard.failed("openai_api", retry_after=float(retry) if retry and retry.isdigit() else None)
            raise AiUnavailable(f"the OpenAI API refused the request ({status or 'unreachable'}).") from None
        finally:
            await _close(client)  # every path, cancellation included
        choice = resp.choices[0]
        if getattr(choice, "finish_reason", None) == "length":
            raise AiUnavailable("the AI's answer was cut off before it finished.")
        if getattr(choice.message, "refusal", None):
            raise AiUnavailable("the AI declined to answer this request.")
        ai_guard.succeeded("openai_api")
        answered = getattr(resp, "model", None)
        return choice.message.content or "", answered if isinstance(answered, str) and len(answered) <= 64 else model

    async def _gemini(self, message: UserMessage) -> str:
        key = os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY")
        if not key:
            raise RuntimeError("GEMINI_API_KEY is not set")
        from google import genai
        from google.genai import types

        def parts(m: UserMessage):
            out = [types.Part.from_bytes(data=base64.b64decode(f.image_base64), mime_type=f.mime_type) for f in m.file_contents]
            out.append(types.Part.from_text(text=m.text))
            return out

        contents = []
        for m, r in self._history:
            contents += [types.Content(role="user", parts=parts(m)), types.Content(role="model", parts=[types.Part.from_text(text=r)])]
        contents.append(types.Content(role="user", parts=parts(message)))
        config = types.GenerateContentConfig(
            system_instruction=self.system_message or None,
            max_output_tokens=self.max_tokens,
        )
        # No SDK retries (a resent request is paid twice); the caller bounds the whole read (routes/licence_disc).
        # v1beta: the endpoint the app has always used (google-genai 3 moved its default to v1).
        client = genai.Client(api_key=key, http_options=types.HttpOptions(
            api_version="v1beta", timeout=int(API_TIMEOUT_SEC * 1000),
            retry_options=types.HttpRetryOptions(attempts=1)))
        try:
            resp = await client.aio.models.generate_content(model=self.model, contents=contents, config=config)
            cost_tokens.observe(getattr(resp, "usage_metadata", None), getattr(resp, "model_version", None))
        finally:
            await _close(client.aio)  # its connection pool, every path, cancellation included
        self.provider_used, self.model_used = "gemini", self.model
        return resp.text or ""
