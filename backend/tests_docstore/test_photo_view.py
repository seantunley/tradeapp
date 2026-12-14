"""#1036, part 2: an uploaded car photo is checked once against the view asked for, and the result only recorded. The
upload never waits for it or fails with it, and the photo is sent with nothing that names a dealer or a car."""
import asyncio
import base64
import io
import json

import pytest
from PIL import Image
from test_ai_provider import choose, connect, fake  # noqa: F401  (fake: the app loaded, and the ChatGPT backend faked)
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)
from test_photo_uploads import _jpeg, _ready

SEEN = {"view": "rear", "front_points": "none", "usable": True}


@pytest.mark.parametrize("view, points, slot, expected", [
    ("front", "none", "front", "front"),
    ("rear", "none", "front_quarter", "rear"),            # the owner's example: the back, for the front quarter
    ("side", "right", "driver_side", "driver_side"),      # seen from its right, a car points right
    ("side", "left", "driver_side", "passenger_side"),
    ("front_quarter", "right", "driver_side", "driver_side"),   # a side photo taken at an angle is a fair one
    ("front_quarter", "left", "driver_side", "front_quarter"),  # unless it shows the other side
    ("rear_quarter", "left", "passenger_side", "passenger_side"),
    ("rear_quarter", "left", "rear", "rear"),
    ("rear_quarter", "left", "interior", "rear"),
    ("interior", "none", "rear", "interior"),
    ("side", "none", "driver_side", "side"),              # which side can't be told: no place is suggested
    ("other", "none", "front", "other"),
    ("no_car", "none", "front", "no_car"),
])
def test_where_a_photo_belongs(view, points, slot, expected):
    from services.photo_view import place
    assert place({"view": view, "front_points": points}, slot) == expected


@pytest.mark.parametrize("text", ["", "no", "[]", '{"view": "roof", "front_points": "none", "usable": true}',
                                  '{"view": "front", "front_points": "up", "usable": true}',
                                  '{"view": "front", "front_points": "none", "usable": "yes"}'])
def test_any_other_answer_is_refused(text):
    from services.photo_view import read_answer
    with pytest.raises(ValueError):
        read_answer(text)


def test_an_answer_in_a_code_block_is_read():
    from services.photo_view import read_answer
    assert read_answer("```json\n" + json.dumps({**SEEN, "more": 1}) + "\n```") == SEEN


async def _finish():
    from services import photo_view
    while photo_view._tasks:
        await asyncio.gather(*photo_view._tasks, return_exceptions=True)
        await asyncio.sleep(0)


def _openai(monkeypatch, reply, sent):
    """The API-key provider, faked: `reply` is its text, or the exception it raises."""
    import openai

    class Fake:
        def __init__(self, api_key, **kw):
            self.chat = self.completions = self

        async def create(self, model, messages, **kw):
            sent.append(messages)
            if isinstance(reply, Exception):
                raise reply
            msg = type("M", (), {"content": reply, "refusal": None})
            return type("R", (), {"model": model, "choices": [type("C", (), {"message": msg, "finish_reason": "stop"})]})

        async def close(self):
            pass

    monkeypatch.setattr(openai, "AsyncOpenAI", Fake)
    monkeypatch.setenv("OPENAI_API_KEY", "sk-test-placeholder")


def _upload(api, headers, body, slot=None):
    return api.post("/api/photo-uploads" + (f"?slot={slot}" if slot else ""),
                    headers={**headers, "Content-Type": "image/jpeg"}, content=body)


def test_a_photo_is_checked_once_and_nothing_moves(monkeypatch, fake):  # noqa: F811
    monkeypatch.setenv("PHOTO_VIEW_CHECK", "record")
    sent = []
    _openai(monkeypatch, json.dumps(SEEN), sent)

    async def scenario(api, tokens, db):
        await _ready(db)
        a, body = auth(tokens["a"]), _jpeg(exif_text="secret")
        first = await _upload(api, a, body, "front_quarter")
        await _finish()
        again = await _upload(api, a, body, "front_quarter")  # a draft opened again: the same photo
        no_slot = await _upload(api, a, _jpeg((900, 700)))     # a recon line's or a panel's photo
        unknown = await _upload(api, a, _jpeg((800, 600)), "boot")
        await _finish()
        rows = await db.photo_view_checks.find({}, {"_id": 0}).to_list(None)
        counts = await db.ai_usage.find({}, {"_id": 0, "scope": 1, "n": 1}).to_list(None)
        return [first, again, no_slot, unknown], rows, counts

    answers, rows, counts = run(monkeypatch, scenario)
    assert [r.status_code for r in answers] == [200] * 4
    assert set(answers[0].json()) == {"ref", "w", "h"}  # the dealer's answer says nothing of the check
    assert len(sent) == 1 and len(rows) == 1
    row = rows[0]
    assert (row["state"], row["slot"], row["view"], row["suggests"]) == ("done", "front_quarter", "rear", "rear")
    assert set(row) == {"id", "at", "slot", "state", "view", "front_points", "usable", "suggests", "ms", "sent_bytes", "model"}
    assert {c["scope"]: c["n"] for c in counts} == {"photo": 1, "total": 1}  # never the dealer's other requests
    text, picture = sent[0][-1]["content"][0]["text"], sent[0][-1]["content"][1]["image_url"]["url"]
    raw = base64.b64decode(picture.split(",", 1)[1])
    assert max(Image.open(io.BytesIO(raw)).size) == 640 and b"secret" not in raw
    assert "ua" not in text.split() and "Motors" not in text


@pytest.mark.parametrize("reply", [RuntimeError("down"), "not json"], ids=["provider down", "unreadable answer"])
def test_a_failed_check_never_reaches_the_dealer_and_is_not_repeated(monkeypatch, fake, reply):  # noqa: F811
    monkeypatch.setenv("PHOTO_VIEW_CHECK", "record")
    sent = []
    _openai(monkeypatch, reply, sent)

    async def scenario(api, tokens, db):
        await _ready(db)
        a, codes = auth(tokens["a"]), []
        for _ in range(2):
            codes.append((await _upload(api, a, _jpeg(), "front")).status_code)
            await _finish()
        return codes, await db.photo_view_checks.find({}, {"_id": 0}).to_list(None)

    codes, rows = run(monkeypatch, scenario)
    assert codes == [200, 200] and len(sent) == 1
    assert [r["state"] for r in rows] == ["failed"] and "suggests" not in rows[0]


def test_off_means_nothing_is_sent_or_kept(monkeypatch, fake):  # noqa: F811
    monkeypatch.delenv("PHOTO_VIEW_CHECK", raising=False)
    sent = []
    _openai(monkeypatch, json.dumps(SEEN), sent)

    async def scenario(api, tokens, db):
        await _ready(db)
        code = (await _upload(api, auth(tokens["a"]), _jpeg(), "front")).status_code
        await _finish()
        return code, await db.photo_view_checks.count_documents({})

    assert run(monkeypatch, scenario) == (200, 0) and not sent


def test_only_this_check_may_send_a_picture_to_the_subscription(monkeypatch, fake):  # noqa: F811
    """Owner's decision, 14 December 2026: the subscription reads photos for this check only, where it is allowed."""
    from llm_compat import ImageContent, LlmChat, UserMessage

    async def scenario(api, tokens, db):
        await connect(api, tokens, fake, db)
        assert (await choose(api, tokens, db, provider="chatgpt")).status_code == 200

        async def ask(purpose):
            chat = LlmChat().with_model("openai", "").for_purpose(purpose, "ua")
            return await chat.send_message(UserMessage(text="hi", file_contents=[ImageContent(image_base64="QUJD")]))

        await ask("photo_view")
        with pytest.raises(RuntimeError) as refused:
            await ask("vehicle_insights")
        return str(refused.value)

    assert "images are not sent" in run(monkeypatch, scenario)
    calls = fake.requests_to("/codex/responses")
    assert len(calls) == 1
    assert json.loads(calls[0].content)["input"][0]["content"][0] == {
        "type": "input_image", "image_url": "data:image/jpeg;base64,QUJD"}
