"""
Minimal chat client (LlmChat, UserMessage, ImageContent) used by server.py's AI features. It calls the
providers directly.

    with_model("openai", ...)  the app's text AI (market analysis, tyre estimate, insights, ad copy). Routed to
                               the provider and model an admin chose in the cockpit (services/ai_settings.py):
                                 openai_api  OPENAI_API_KEY, pay per token (the default)
                                 chatgpt     an admin's ChatGPT subscription (services/chatgpt_client.py)
                               The model the caller names is replaced by the chosen one; `model_used` says which
                               model answered.
    with_model("gemini", ...)  licence-disc photo reading (GEMINI_API_KEY, the model the caller names)

The `api_key` argument callers pass is ignored; keys come from the environment. When the text AI can't run, the
error says why, starting "AI unavailable: " (no key, ChatGPT sign-in expired, usage limit), and callers report it.
"""
from __future__ import annotations

import base64
import os
from dataclasses import dataclass, field


@dataclass
class ImageContent:
    image_base64: str
    mime_type: str = "image/jpeg"


@dataclass
class UserMessage:
    text: str
    file_contents: list = field(default_factory=list)


class LlmChat:
    def __init__(self, api_key: str | None = None, session_id: str | None = None, system_message: str = ""):
        self.session_id = session_id
        self.system_message = system_message
        self.provider, self.model = "openai", "gpt-5.2"
        self.model_used: str | None = None
        self.max_tokens: int | None = None
        self._history: list[tuple[UserMessage, str]] = []  # same session = same conversation, as before

    def with_model(self, provider: str, model: str) -> "LlmChat":
        self.provider, self.model = provider, model
        return self

    def with_max_tokens(self, n: int) -> "LlmChat":
        self.max_tokens = n
        return self

    async def send_message(self, message: UserMessage) -> str:
        if self.provider == "openai":
            from services import ai_settings  # lazy: the database is only needed once a call is made

            chosen = await ai_settings.load()
            provider = chosen["provider"]
            model = chosen["models"]["chatgpt" if provider == "chatgpt" else "openai_api"]
            reply = await (self._chatgpt(message, model) if provider == "chatgpt" else self._openai(message, model))
        elif self.provider == "gemini":
            reply = await self._gemini(message)
        else:
            raise RuntimeError(f"llm_compat: provider '{self.provider}' is not configured")
        self._history.append((message, reply))
        return reply

    async def _chatgpt(self, message: UserMessage, model: str) -> str:
        from services import chatgpt_client

        def user(m: UserMessage) -> dict:
            parts = [{"type": "input_text", "text": m.text}]
            parts += [{"type": "input_image", "image_url": f"data:{f.mime_type};base64,{f.image_base64}"} for f in m.file_contents]
            return {"type": "message", "role": "user", "content": parts}

        items = []
        for m, r in self._history:
            items += [user(m), {"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": r}]}]
        items.append(user(message))
        # ponytail: max_tokens is not sent; the ChatGPT backend's support for an output cap is unverified.
        text, self.model_used = await chatgpt_client.respond(self.system_message, items, model)
        return text

    async def _openai(self, message: UserMessage, model: str) -> str:
        key = os.environ.get("OPENAI_API_KEY")
        if not key:
            raise RuntimeError("AI unavailable: OPENAI_API_KEY is not set. Set it, or connect ChatGPT in the "
                               "admin cockpit (AI) and choose it as the provider.")
        from openai import AsyncOpenAI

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
        kwargs = {"max_completion_tokens": self.max_tokens} if self.max_tokens else {}
        resp = await AsyncOpenAI(api_key=key).chat.completions.create(model=model, messages=messages, **kwargs)
        self.model_used = model
        return resp.choices[0].message.content or ""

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
        self.model_used = self.model
        return resp.text or ""
