"""Claude (Anthropic API) for the app's text AI: the "anthropic_api" provider an admin can choose in cockpit > AI.

The key is loaded in the cockpit (routes/admin_ai.py): checked with Anthropic before it is kept, stored encrypted
with AI_TOKEN_ENCRYPTION_KEY (ai_settings.encrypt), never returned, shown only by its last four characters. With no
key loaded there, ANTHROPIC_API_KEY on the server is used instead.

Each request goes through the official SDK with no SDK retries and one deadline (the breaker in ai_guard decides
about trying again). Thinking stays at the model's own setting with effort "medium", and the answer gets
THINKING_ALLOWANCE extra tokens on top of the caller's cap, so thinking can't cut a short answer off. Opus and
Sonnet re-run a request Claude's safety checks decline on Anthropic's own fallback model (server-side
fallbacks); Haiku has none. Every failure is reported in our own words ("AI unavailable: ..."): the provider's
text is never passed on, since it can echo the input.
"""
from __future__ import annotations

import asyncio
import os
import re
from typing import Optional

import anthropic

from services import ai_settings
from services.ai_settings import AiUnavailable

FALLBACK_MODELS = {"claude-opus-5-5", "claude-sonnet-5-5"}  # Haiku 5.5 has no server-side fallback
FALLBACK_BETA = "server-side-fallback-2026-07-01"
THINKING_ALLOWANCE = 8_000
TIMEOUT_SEC = 90
VERIFY_TIMEOUT_SEC = 15
KEY_PATTERN = re.compile(r"sk-ant-[A-Za-z0-9_-]{20,250}")


def _client(key: str, timeout: float) -> anthropic.AsyncAnthropic:
    return anthropic.AsyncAnthropic(api_key=key, timeout=timeout, max_retries=0)


def stored_key(doc: dict) -> Optional[str]:
    """The key loaded in the cockpit (decrypted), else the server's ANTHROPIC_API_KEY, else None."""
    return ai_settings.decrypt((doc.get("anthropic") or {}).get("api_key_enc")) or os.environ.get("ANTHROPIC_API_KEY") or None


async def verify(key: str) -> None:
    """Ask Anthropic whether the key works (listing models costs nothing). AiUnavailable says why not."""
    client = _client(key, VERIFY_TIMEOUT_SEC)
    try:
        await asyncio.wait_for(client.models.list(limit=1), VERIFY_TIMEOUT_SEC)
    except (anthropic.AuthenticationError, anthropic.PermissionDeniedError):
        raise AiUnavailable("Anthropic did not accept this key. Check it and try again.") from None
    except (asyncio.TimeoutError, anthropic.APIConnectionError):
        raise AiUnavailable("Anthropic could not be reached to check the key. Try again shortly.") from None
    except anthropic.APIStatusError as e:
        raise AiUnavailable(f"Anthropic could not check the key ({e.status_code}). Try again shortly.") from None
    finally:
        await client.close()


def _content(text: str, images: list) -> str | list:
    if not images:
        return text
    blocks = [{"type": "image", "source": {"type": "base64", "media_type": f.mime_type, "data": f.image_base64}}
              for f in images]
    return [*blocks, {"type": "text", "text": text}]


async def respond(key: str, model: str, system: str, turns: list[tuple], max_tokens: int) -> tuple[str, str]:
    """`turns`: (text, images, reply) oldest first; the last has reply "". Returns (answer, model that answered)."""
    from services import ai_guard

    messages = []
    for text, images, reply in turns:
        messages.append({"role": "user", "content": _content(text, images)})
        if reply:
            messages.append({"role": "assistant", "content": reply})
    extra = {"betas": [FALLBACK_BETA], "fallbacks": "default"} if model in FALLBACK_MODELS else {}
    client = _client(key, TIMEOUT_SEC)
    try:  # one absolute deadline for the whole call
        resp = await asyncio.wait_for(client.beta.messages.create(
            model=model, max_tokens=max_tokens + THINKING_ALLOWANCE, messages=messages,
            output_config={"effort": "medium"}, **({"system": system} if system else {}), **extra), TIMEOUT_SEC)
        from core.running_costs.tokens import observe
        observe(getattr(resp, "usage", None), getattr(resp, "model", None))
    except asyncio.TimeoutError:
        ai_guard.failed("anthropic_api")
        raise AiUnavailable(f"the Anthropic API did not answer within {TIMEOUT_SEC} seconds.") from None
    except anthropic.APIStatusError as e:  # carries Anthropic's text: only the status is kept
        retry = e.response.headers.get("retry-after") if e.status_code == 429 else None
        if e.status_code == 429 or e.status_code >= 500:
            ai_guard.failed("anthropic_api", retry_after=float(retry) if retry and retry.isdigit() else None)
        raise AiUnavailable(f"the Anthropic API refused the request ({e.status_code}).") from None
    except anthropic.APIConnectionError:
        ai_guard.failed("anthropic_api")
        raise AiUnavailable("the Anthropic API could not be reached.") from None
    finally:
        await client.close()  # every path, cancellation included
    if resp.stop_reason == "refusal":
        raise AiUnavailable("the AI declined to answer this request.")
    if resp.stop_reason == "max_tokens":
        raise AiUnavailable("the AI's answer was cut off before it finished.")
    ai_guard.succeeded("anthropic_api")
    answer = "".join(b.text for b in resp.content if b.type == "text")
    return answer, resp.model if isinstance(resp.model, str) and len(resp.model) <= 64 else model
