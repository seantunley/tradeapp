"""Contract tests for the two AI SDKs as installed (#580, the review holds on #53 and #56): `llm_compat._openai`
and `llm_compat._gemini` run the real openai and google-genai clients, over their own HTTP layer, against a stand-in
for the provider on 127.0.0.1. Nothing reaches a provider and no real key is used. The other AI tests replace the SDK
objects with fakes, so they can't show that an SDK upgrade still builds the same request, reads the answer the same
way, makes no retries, honours the deadline, closes its connections and keeps the key out of the logs."""
import asyncio
import base64
import json
import logging
import os
import time

import pytest
from aiohttp import web

os.environ.setdefault("DATABASE_URL", "postgresql://unused")  # importing the app's modules doesn't connect

KEY = "sk-contract-test-NOT-A-REAL-KEY-7f3a"
PRIVATE = "PROVIDER-PRIVATE-TEXT-q9z"  # in the provider's error bodies: it must never reach a log line
IMAGE = bytes(range(256)) * 4  # every byte value, so a base64 alphabet slip shows


class Provider:
    """The provider's HTTP API on 127.0.0.1: each request gets the next scripted reply; what arrived is kept."""

    def __init__(self, *replies):
        self.replies, self.requests = list(replies), []

    async def _handle(self, request):
        body = await request.read()
        self.requests.append({"path": request.path, "query": request.query_string, "headers": dict(request.headers),
                              "json": json.loads(body) if body else None})
        return await self.replies.pop(0)(request)

    async def __aenter__(self):
        app = web.Application(client_max_size=16 * 1024 * 1024)
        app.router.add_route("*", "/{tail:.*}", self._handle)
        self._runner = web.AppRunner(app, handler_cancellation=True, shutdown_timeout=0.5)
        await self._runner.setup()
        await web.TCPSite(self._runner, "127.0.0.1", 0).start()
        self.url = "http://127.0.0.1:%d" % self._runner.addresses[0][1]
        return self

    async def __aexit__(self, *exc):
        await self._runner.cleanup()


def reply(data, status=200, headers=None):
    async def send(request):
        return web.json_response(data, status=status, headers=headers)
    return send


def silent(seconds=5):
    async def send(request):
        await asyncio.sleep(seconds)
        return web.json_response({})
    return send


def trickle(seconds=5):
    """Headers at once, then a byte every 0.1 s: a read timeout never fires, only an absolute deadline does."""
    async def send(request):
        resp = web.StreamResponse(headers={"content-type": "application/json"})
        await resp.prepare(request)
        for _ in range(int(seconds * 10)):
            await resp.write(b" ")
            await asyncio.sleep(0.1)
        return resp
    return send


def dropped():
    async def send(request):
        request.transport.close()
        await asyncio.sleep(0.2)
        return web.Response()
    return send


def unpadded_b64decode(s: str) -> bytes:
    return base64.b64decode(s.replace("-", "+").replace("_", "/") + "=" * (-len(s) % 4))


@pytest.fixture(autouse=True)
def _env(monkeypatch):
    for name in ("OPENAI_ORG_ID", "OPENAI_PROJECT_ID", "GOOGLE_API_KEY", "GOOGLE_GENAI_USE_VERTEXAI",
                 "GOOGLE_CLOUD_PROJECT", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("NO_PROXY", "127.0.0.1,localhost")
    from services import ai_guard
    ai_guard.reset()
    yield
    ai_guard.reset()


# ----------------------------------------------------------------------------------------------------- openai

def openai_answer(content="Clean Polo", finish="stop", refusal=None, model="gpt-answered-1"):
    return {"id": "chatcmpl-1", "object": "chat.completion", "created": 1, "model": model,
            "choices": [{"index": 0, "logprobs": None, "finish_reason": finish,
                         "message": {"role": "assistant", "content": content, "refusal": refusal}}],
            "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2}}


def openai_error(status):
    return {"error": {"message": f"{PRIVATE} {KEY}", "type": "server_error", "code": status}}


def use_openai(monkeypatch, provider):
    """The real AsyncOpenAI, pointed at the stand-in; every client llm_compat makes is kept, with its arguments."""
    import openai
    made = []

    class Kept(openai.AsyncOpenAI):
        def __init__(self, *args, **kw):
            super().__init__(*args, **kw)
            made.append((self, kw))

    monkeypatch.setattr(openai, "AsyncOpenAI", Kept)
    monkeypatch.setenv("OPENAI_API_KEY", KEY)
    monkeypatch.setenv("OPENAI_BASE_URL", provider.url + "/v1")
    return made


def chat(system="You value cars."):
    from llm_compat import LlmChat
    return LlmChat(system_message=system).with_max_tokens(321)


def test_openai_text_and_image_request_and_answer(monkeypatch):
    from llm_compat import API_TIMEOUT_SEC, ImageContent, UserMessage
    from services import ai_guard

    async def scenario():
        async with Provider(reply(openai_answer())) as provider:
            made = use_openai(monkeypatch, provider)
            msg = UserMessage(text="Value this car", file_contents=[
                ImageContent(image_base64=base64.b64encode(IMAGE).decode(), mime_type="image/png")])
            answer = await chat()._openai(msg, "gpt-test")
            return provider.requests, made, answer

    requests, made, answer = asyncio.run(scenario())
    assert answer == ("Clean Polo", "gpt-answered-1")  # the content, and the model that really answered
    assert len(requests) == 1 and requests[0]["path"] == "/v1/chat/completions"
    req = requests[0]
    assert req["headers"]["Authorization"] == f"Bearer {KEY}" and KEY not in req["query"]
    body = req["json"]
    assert body["model"] == "gpt-test" and body["max_completion_tokens"] == 321 and "max_tokens" not in body
    assert body["messages"][0] == {"role": "system", "content": "You value cars."}
    text, image = body["messages"][1]["content"]
    assert body["messages"][1]["role"] == "user" and text == {"type": "text", "text": "Value this car"}
    url = image["image_url"]["url"]
    assert image["type"] == "image_url" and url.startswith("data:image/png;base64,")
    assert base64.b64decode(url.split(",", 1)[1]) == IMAGE
    (client, kw), = made
    assert kw["max_retries"] == 0 and kw["timeout"] == API_TIMEOUT_SEC and client.max_retries == 0
    assert client.is_closed()
    assert "openai_api" not in ai_guard._breaker


def test_openai_text_only_history_is_plain_strings(monkeypatch):
    from llm_compat import UserMessage

    async def scenario():
        async with Provider(reply(openai_answer("first")), reply(openai_answer("second"))) as provider:
            use_openai(monkeypatch, provider)
            c = chat()
            c.provider, c.purpose = "openai", "ad_blurb"
            first = await c._openai(UserMessage(text="one"), "gpt-test")
            c._history.append((UserMessage(text="one"), first[0]))
            await c._openai(UserMessage(text="two"), "gpt-test")
            return provider.requests

    requests = asyncio.run(scenario())
    assert [m["content"] for m in requests[1]["json"]["messages"]] == ["You value cars.", "one", "first", "two"]
    assert [m["role"] for m in requests[1]["json"]["messages"]] == ["system", "user", "assistant", "user"]


@pytest.mark.parametrize("answer, says", [
    (openai_answer(content=None, refusal="I can't help with that."), "declined"),
    (openai_answer(content="Clean Po", finish="length"), "cut off"),
])
def test_openai_refused_and_cut_off_answers_are_not_returned(monkeypatch, answer, says):
    from llm_compat import UserMessage
    from services.ai_settings import AiUnavailable

    async def scenario():
        async with Provider(reply(answer)) as provider:
            made = use_openai(monkeypatch, provider)
            with pytest.raises(AiUnavailable) as e:
                await chat()._openai(UserMessage(text="hi"), "gpt-test")
            return e.value, made

    error, made = asyncio.run(scenario())
    assert says in str(error) and made[0][0].is_closed()


@pytest.mark.parametrize("status, headers, counted, pause", [
    (429, {"retry-after": "7"}, True, 7),    # the provider's wait is honoured by the breaker
    (429, {}, True, None),
    (500, {}, True, None),
    (503, {"retry-after": "7"}, True, None),  # retry-after is only read on a 429
    (400, {}, False, None),                   # a refusal of this input, not a provider failure
    (401, {}, False, None),
])
def test_openai_status_mapping_one_request_no_retry(monkeypatch, caplog, status, headers, counted, pause):
    import llm_compat
    from services import ai_guard
    from services.ai_settings import AiUnavailable
    caplog.set_level(logging.INFO)  # the app's level (core.config)

    async def scenario():
        async with Provider(*[reply(openai_error(status), status, headers)] * 3) as provider:
            made = use_openai(monkeypatch, provider)
            with pytest.raises(AiUnavailable) as e:
                await chat()._openai(llm_compat.UserMessage(text="hi"), "gpt-test")
            llm_compat.public_error(e.value)  # what callers do with it: logs our own wording
            return provider.requests, made, e.value

    requests, made, error = asyncio.run(scenario())
    assert len(requests) == 1  # max_retries=0: never sent twice
    assert str(error).endswith(f"the OpenAI API refused the request ({status}).")
    state = ai_guard._breaker.get("openai_api")
    assert bool(state and state["failures"]) is counted
    if pause:
        assert pause - 2 < state["open_until"] - time.time() <= pause
    elif state:
        assert state["open_until"] == 0
    assert made[0][0].is_closed()
    for text in (caplog.text, str(error), repr(error)):
        assert KEY not in text and PRIVATE not in text


def test_openai_unreachable_counts_as_a_failure(monkeypatch):
    import llm_compat
    from services import ai_guard
    from services.ai_settings import AiUnavailable

    async def scenario():
        async with Provider() as provider:
            made = use_openai(monkeypatch, provider)
        with pytest.raises(AiUnavailable) as e:  # the stand-in has gone: nothing listens on its port
            await chat()._openai(llm_compat.UserMessage(text="hi"), "gpt-test")
        return e.value, made

    error, made = asyncio.run(scenario())
    assert "(unreachable)" in str(error) and ai_guard._breaker["openai_api"]["failures"] == 1
    assert made[0][0].is_closed()


def test_openai_absolute_deadline_and_cleanup(monkeypatch):
    """A provider that keeps the connection alive a byte at a time defeats a read timeout; the whole-call deadline
    (asyncio.wait_for) still ends it, counts a failure and closes the client."""
    import llm_compat
    from services import ai_guard
    from services.ai_settings import AiUnavailable
    monkeypatch.setattr(llm_compat, "API_TIMEOUT_SEC", 0.6)

    async def scenario():
        async with Provider(trickle(5)) as provider:
            made = use_openai(monkeypatch, provider)
            started = time.monotonic()
            with pytest.raises(AiUnavailable) as e:
                await chat()._openai(llm_compat.UserMessage(text="hi"), "gpt-test")
            return e.value, time.monotonic() - started, provider.requests, made

    error, took, requests, made = asyncio.run(scenario())
    assert "did not answer within 0.6 seconds" in str(error) and took < 2.5
    assert len(requests) == 1 and ai_guard._breaker["openai_api"]["failures"] == 1
    assert made[0][0].is_closed()


def test_openai_cancellation_closes_the_client_and_is_not_a_failure(monkeypatch):
    import llm_compat
    from services import ai_guard

    async def scenario():
        async with Provider(silent(5)) as provider:
            made = use_openai(monkeypatch, provider)
            task = asyncio.ensure_future(chat()._openai(llm_compat.UserMessage(text="hi"), "gpt-test"))
            while not provider.requests:
                await asyncio.sleep(0.02)
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
            return made

    made = asyncio.run(scenario())
    assert made[0][0].is_closed() and "openai_api" not in ai_guard._breaker


# ----------------------------------------------------------------------------------------------- google-genai

GEMINI_OK = {"candidates": [{"index": 0, "finishReason": "STOP",
                             "content": {"role": "model", "parts": [{"text": '{"vin": "AAAA"}'}]}}],
             "modelVersion": "m-test"}


def gemini_error(status, name):
    return {"error": {"code": status, "message": f"{PRIVATE} {KEY}", "status": name}}


def use_gemini(monkeypatch, provider):
    """The real genai.Client, pointed at the stand-in; every client llm_compat makes is kept."""
    from google import genai
    made = []

    class Kept(genai.Client):
        def __init__(self, *args, **kw):
            super().__init__(*args, **kw)
            made.append(self)

    monkeypatch.setattr(genai, "Client", Kept)
    monkeypatch.setenv("GEMINI_API_KEY", KEY)
    monkeypatch.setenv("GOOGLE_GEMINI_BASE_URL", provider.url + "/")
    return made


def gemini_closed(client) -> bool:
    """Its connection pools closed: the aiohttp sessions it opened (the transport it uses while aiohttp is installed,
    as in production) and its httpx client."""
    api = client._api_client
    sessions = list((getattr(api, "_aiohttp_sessions", None) or {}).values())
    httpx_client = getattr(api, "_async_httpx_client", None)
    return all(s.closed for s in sessions) and (httpx_client is None or httpx_client.is_closed)


def reader(system="Read the disc."):
    from llm_compat import LlmChat
    return LlmChat(system_message=system).with_model("gemini", "m-test").with_max_tokens(77)


def disc():
    from llm_compat import ImageContent, UserMessage
    return UserMessage(text="Return JSON", file_contents=[ImageContent(image_base64=base64.b64encode(IMAGE).decode())])


def test_gemini_text_and_image_request_answer_and_history(monkeypatch, caplog):
    from llm_compat import UserMessage
    caplog.set_level(logging.INFO)

    async def scenario():
        async with Provider(reply(GEMINI_OK), reply(GEMINI_OK)) as provider:
            made = use_gemini(monkeypatch, provider)
            c = reader()
            first = await c.send_message(disc())
            second = await c.send_message(UserMessage(text="And the plate?"))
            return provider.requests, made, first, second, c

    requests, made, first, second, c = asyncio.run(scenario())
    assert first == second == '{"vin": "AAAA"}' and (c.provider_used, c.model_used) == ("gemini", "m-test")
    assert len(requests) == 2
    for req in requests:
        # google-genai 3 moved its default to /v1/; llm_compat keeps the endpoint the app has always used.
        assert req["path"] == "/v1beta/models/m-test:generateContent"
        assert req["headers"]["x-goog-api-key"] == KEY and KEY not in req["query"]
        assert req["json"]["systemInstruction"]["parts"] == [{"text": "Read the disc."}]
        assert req["json"]["generationConfig"]["maxOutputTokens"] == 77
    image, text = requests[0]["json"]["contents"][0]["parts"]
    assert requests[0]["json"]["contents"][0]["role"] == "user" and text == {"text": "Return JSON"}
    # 2.x sends `mimeType`, 3.x the proto field name `mime_type`: Google's JSON parsing accepts either spelling.
    blob = image["inlineData"]
    assert (blob.get("mimeType") or blob.get("mime_type")) == "image/jpeg" and unpadded_b64decode(blob["data"]) == IMAGE
    history = requests[1]["json"]["contents"]
    assert [c["role"] for c in history] == ["user", "model", "user"]
    assert history[1]["parts"] == [{"text": '{"vin": "AAAA"}'}] and history[2]["parts"] == [{"text": "And the plate?"}]
    assert len(made) == 2 and all(gemini_closed(m) for m in made)
    assert all(m._api_client._use_aiohttp() for m in made)  # the production transport, not a test-only one
    assert KEY not in caplog.text and "AAAA" not in caplog.text  # neither the key nor the disc's text is logged


@pytest.mark.parametrize("answer", [
    {"promptFeedback": {"blockReason": "SAFETY"}},                        # the prompt refused
    {"candidates": [{"index": 0, "finishReason": "SAFETY"}]},             # the answer withheld
    {"candidates": [{"index": 0, "finishReason": "MAX_TOKENS", "content": {"role": "model", "parts": []}}]},
])
def test_gemini_refused_answers_come_back_empty(monkeypatch, answer):
    """No text is "": the OCR caller then says the disc couldn't be read (routes/licence_disc)."""
    async def scenario():
        async with Provider(reply(answer)) as provider:
            made = use_gemini(monkeypatch, provider)
            return await reader().send_message(disc()), provider.requests, made

    text, requests, made = asyncio.run(scenario())
    assert text == "" and len(requests) == 1 and gemini_closed(made[0])


def test_gemini_malformed_answer_raises(monkeypatch):
    async def send(request):
        return web.Response(text="<html>not json</html>", content_type="text/html")

    async def scenario():
        async with Provider(send) as provider:
            made = use_gemini(monkeypatch, provider)
            with pytest.raises(Exception) as e:
                await reader().send_message(disc())
            return e.value, provider.requests, made

    error, requests, made = asyncio.run(scenario())
    assert not isinstance(error, AssertionError) and len(requests) == 1 and gemini_closed(made[0])


@pytest.mark.parametrize("status, name", [(403, "PERMISSION_DENIED"), (404, "NOT_FOUND"),
                                          (429, "RESOURCE_EXHAUSTED"), (500, "INTERNAL"), (503, "UNAVAILABLE")])
def test_gemini_errors_carry_the_status_one_request_no_retry(monkeypatch, caplog, status, name):
    """licence_disc reads `.code` (403/404: the model is refused, a setting to fix) and logs only the type."""
    from google.genai import errors
    caplog.set_level(logging.INFO)

    async def scenario():
        async with Provider(*[reply(gemini_error(status, name), status)] * 3) as provider:
            made = use_gemini(monkeypatch, provider)
            with pytest.raises(errors.APIError) as e:
                await reader().send_message(disc())
            return e.value, provider.requests, made

    error, requests, made = asyncio.run(scenario())
    assert error.code == status and len(requests) == 1 and gemini_closed(made[0])
    assert KEY not in caplog.text and PRIVATE not in caplog.text


def test_gemini_sdk_timeout_ends_a_silent_call_once(monkeypatch):
    import llm_compat
    monkeypatch.setattr(llm_compat, "API_TIMEOUT_SEC", 0.5)

    async def scenario():
        async with Provider(silent(5), silent(5)) as provider:
            made = use_gemini(monkeypatch, provider)
            started = time.monotonic()
            with pytest.raises(Exception) as e:
                await reader().send_message(disc())
            return e.value, time.monotonic() - started, provider.requests, made

    error, took, requests, made = asyncio.run(scenario())
    assert not isinstance(error, AssertionError) and took < 2.5
    assert len(requests) == 1 and gemini_closed(made[0])


def test_gemini_callers_deadline_cancels_and_closes(monkeypatch):
    """The OCR caller bounds the whole read with asyncio.wait_for (OCR_TIMEOUT_S, TOPUP_TIMEOUT_S)."""
    async def scenario():
        async with Provider(trickle(5)) as provider:
            made = use_gemini(monkeypatch, provider)
            started = time.monotonic()
            with pytest.raises(asyncio.TimeoutError):
                await asyncio.wait_for(reader().send_message(disc()), 0.5)
            return time.monotonic() - started, provider.requests, made

    took, requests, made = asyncio.run(scenario())
    assert took < 2 and len(requests) == 1 and gemini_closed(made[0])


def test_gemini_dropped_connection_is_not_resent(monkeypatch):
    """google-genai 3 lets HttpRetryOptions(attempts=1) switch off its hidden resend of a dropped connection (2.x
    always resent it once, after a 1-10 s sleep); a resent request can be paid twice."""
    from google import genai
    if int(genai.__version__.split(".")[0]) < 3:
        pytest.skip("google-genai 2.x always resends a dropped connection once")

    async def scenario():
        async with Provider(dropped(), reply(GEMINI_OK)) as provider:
            made = use_gemini(monkeypatch, provider)
            with pytest.raises(Exception) as e:
                await reader().send_message(disc())
            return e.value, provider.requests, made

    error, requests, made = asyncio.run(scenario())
    assert not isinstance(error, AssertionError) and len(requests) == 1 and gemini_closed(made[0])
