"""
Minimal chat client (LlmChat, UserMessage, ImageContent) used by the app's AI features. It calls the providers
directly.

    with_model("openai", ...)  the app's text AI (market analysis, tyre estimate, insights, ad copy). Routed to
                               the provider and model an admin chose in the cockpit (services/ai_settings.py):
                                 openai_api  OPENAI_API_KEY, pay per token (the default, and production's)
                                 chatgpt     a ChatGPT subscription, for testing (services/chatgpt_client.py)
                               Every call names its purpose (ai_settings.PURPOSES) and who it is for
                               (`for_purpose`), passes services/ai_guard (quotas, in-flight cap, breaker), and
                               records what really answered: `provider_used`, `model_used`.
    with_model("gemini", ...)  licence-disc photo reading (GEMINI_API_KEY, the model the caller names)

Inputs are capped (MAX_INPUT_CHARS, MAX_HISTORY turns); the subscription provider takes text only. The `api_key`
argument callers pass is ignored; keys come from the environment. When the text AI can't run, the error says why,
starting "AI unavailable: ", in our own words: `public_error` is what a caller may show or store.
"""
from __future__ import annotations

import base64
import os
from dataclasses import dataclass, field
from typing import Optional

MAX_INPUT_CHARS = 60_000
MAX_HISTORY = 4
DEFAULT_MAX_TOKENS = 2_000
API_TIMEOUT_SEC = 90


@dataclass
class ImageContent:
    image_base64: str
    mime_type: str = "image/jpeg"


@dataclass
class UserMessage:
    text: str
    file_contents: list = field(default_factory=list)


def public_error(e: Exception) -> str:
    """What a caller may show a user or store: our own "AI unavailable: ..." wording, never a provider's text."""
    from services.ai_settings import AiUnavailable

    return str(e) if isinstance(e, AiUnavailable) else "AI unavailable: the AI provider failed. Try again later."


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
            reply = await self._text_ai(message)
        elif self.provider == "gemini":
            reply = await self._gemini(message)
        else:
            raise RuntimeError(f"llm_compat: provider '{self.provider}' is not configured")
        self._history = (self._history + [(message, reply)])[-MAX_HISTORY:]
        return reply

    async def _text_ai(self, message: UserMessage) -> str:
        from services import ai_guard, ai_settings
        from services.ai_settings import AiUnavailable

        if self.purpose not in ai_settings.PURPOSES:
            raise AiUnavailable(f"this AI request has no approved purpose ({self.purpose or 'none'}).")
        size = len(self.system_message) + len(message.text) + sum(len(m.text) + len(r) for m, r in self._history)
        if size > MAX_INPUT_CHARS:
            raise AiUnavailable("the request is too large for the AI.")
        chosen = await ai_settings.load()
        provider = chosen["provider"]
        model = chosen["models"]["chatgpt" if provider == "chatgpt" else "openai_api"]
        if provider == "chatgpt" and any(m.file_contents for m, _ in self._history + [(message, "")]):
            raise AiUnavailable("images are not sent to the ChatGPT subscription.")
        async with ai_guard.admitted(provider, self.user_id, self.dealership_id):
            reply = await (self._chatgpt(message, model) if provider == "chatgpt" else self._openai(message, model))
        self.provider_used, self.model_used = provider, model
        return reply

    async def _chatgpt(self, message: UserMessage, model: str) -> str:
        from services import chatgpt_client

        def user(m: UserMessage) -> dict:
            return {"type": "message", "role": "user", "content": [{"type": "input_text", "text": m.text}]}

        items = []
        for m, r in self._history:
            items += [user(m), {"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": r}]}]
        items.append(user(message))
        # The backend's own output cap is unverified, so the answer is capped as it streams: ~4 characters a token.
        return await chatgpt_client.respond(self.system_message, items, model,
                                            max_chars=4 * (self.max_tokens or DEFAULT_MAX_TOKENS))

    async def _openai(self, message: UserMessage, model: str) -> str:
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

        messages = [{"role": "system", "content": self.system_message}] if self.system_message else []
        for m, r in self._history:
            messages += [{"role": "user", "content": content(m)}, {"role": "assistant", "content": r}]
        messages.append({"role": "user", "content": content(message)})
        client = openai.AsyncOpenAI(api_key=key, timeout=API_TIMEOUT_SEC, max_retries=1)
        try:
            resp = await client.chat.completions.create(model=model, messages=messages,
                                                        max_completion_tokens=self.max_tokens or DEFAULT_MAX_TOKENS)
        except Exception as e:  # the SDK's errors carry the provider's text: only the status is kept
            status = getattr(e, "status_code", None)
            retry = getattr(getattr(e, "response", None), "headers", {}).get("retry-after") if status == 429 else None
            if status == 429 or status is None or status >= 500:
                ai_guard.failed("openai_api", retry_after=float(retry) if retry and retry.isdigit() else None)
            raise AiUnavailable(f"the OpenAI API refused the request ({status or 'unreachable'}).") from None
        choice = resp.choices[0]
        if getattr(choice, "finish_reason", None) == "length":
            raise AiUnavailable("the AI's answer was cut off before it finished.")
        if getattr(choice.message, "refusal", None):
            raise AiUnavailable("the AI declined to answer this request.")
        ai_guard.succeeded("openai_api")
        return choice.message.content or ""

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
        resp = await genai.Client(api_key=key).aio.models.generate_content(model=self.model, contents=contents, config=config)
        self.provider_used, self.model_used = "gemini", self.model
        return resp.text or ""
