"""
Minimal chat client (LlmChat, UserMessage, ImageContent) used by server.py's AI features. It calls the
providers directly with your own API keys.

    OPENAI_API_KEY  -> with_model("openai", ...)   used for the AI text features (gpt-5.2)
    GEMINI_API_KEY  -> with_model("gemini", ...)   used for licence-disc photo reading (gemini-2.5-flash)

The `api_key` argument callers pass is ignored; keys come from the environment.
`llm_enabled()` is what server.py uses to decide whether AI features are switched on.
"""
from __future__ import annotations

import base64
import os
from dataclasses import dataclass, field


def llm_enabled() -> bool:
    return bool(os.environ.get("OPENAI_API_KEY") or os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY"))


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
            reply = await self._openai(message)
        elif self.provider == "gemini":
            reply = await self._gemini(message)
        else:
            raise RuntimeError(f"llm_compat: provider '{self.provider}' is not configured")
        self._history.append((message, reply))
        return reply

    async def _openai(self, message: UserMessage) -> str:
        key = os.environ.get("OPENAI_API_KEY")
        if not key:
            raise RuntimeError("OPENAI_API_KEY is not set")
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
        resp = await AsyncOpenAI(api_key=key).chat.completions.create(model=self.model, messages=messages, **kwargs)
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
        return resp.text or ""
