"""Which view of the car a photo shows, checked once after its upload (#1036). It RECORDS ONLY: no photo is moved and
no dealer sees a result, until the owner has seen how often it is right on real photos.

PHOTO_VIEW_CHECK=record switches it on; empty, or anything else, is off. The dealer's upload is answered first and
never waits for a check, nor fails with one. What is sent is a 640 px copy of the photo made from its pixels: no
metadata, and no name, reference or dealership. Number plates stay visible in it.

`photo_view_checks`: one row per photo, `_id` the key of its display copy (a content hash), so the same photo sent
again (a draft opened again, a retry) is never checked twice, whatever became of the first check. The row names the
view asked for (`slot`), what was seen, and where it would be filed (`suggests`, the same as `slot` when that is fair).
Rows are deleted after KEEP_DAYS.
"""
from __future__ import annotations

import asyncio
import base64
import io
import json
import os
import time
from datetime import datetime, timezone
from typing import Optional

from PIL import Image
from pymongo.errors import DuplicateKeyError

from core.config import logger
from core.db import db

COLLECTION = "photo_view_checks"
PURPOSE = "photo_view"
SLOTS = ("front_quarter", "front", "driver_side", "passenger_side", "rear", "interior")
VIEWS = ("front", "front_quarter", "side", "rear_quarter", "rear", "interior", "other", "no_car")
EDGE = 640       # px, long edge: what the accuracy was measured with (14 December 2026)
WAITING_MAX = 60  # photos waiting for their turn, each ~80 KB in memory; more are not checked
TIMEOUT_S = 30
KEEP_DAYS = 90
ASK = """Look at this photo a car dealer took. Answer only with JSON:
{"view": one of
   "front" (the nose straight on), "front_quarter" (from a front corner: the nose and one side together),
   "side" (one side, square on, the nose and tail not facing the camera),
   "rear_quarter" (from a back corner: the tail and one side together), "rear" (the tail straight on),
   "interior" (the cabin: seats or dashboard), "other" (only one part or item, such as a wheel, engine, boot, licence disc,
   document or a single panel), "no_car",
 "front_points": "left" or "right": for every photo of the outside that shows a side of the car, even from a corner, the
   direction in the picture that the bonnet points to, away from the tail. "none" when no side can be seen,
 "usable": true or false (false only when too dark, blurred or cut off to tell the view)}"""

# ponytail: one at a time, and a restart loses the photos waiting (they are simply not checked). A queue in the
# database when a result has to reach the dealer.
_turn = asyncio.Semaphore(1)
_tasks: set = set()
_ttl_set = [False]


def enabled() -> bool:
    return os.environ.get("PHOTO_VIEW_CHECK", "").strip().lower() == "record"


def place(answer: dict, slot: str) -> str:
    """Where this photo belongs: `slot` itself when the photo is a fair one for it, else the best place, or the view
    when there is none ("other", "no_car"). The side comes from the way the bonnet points: seen from its right, a car
    points right, and the driver sits on the right."""
    view = answer["view"]
    side = {"right": "driver_side", "left": "passenger_side"}.get(answer["front_points"])
    fair = {"front": ["front"], "front_quarter": ["front_quarter", side], "side": [side],
            "rear_quarter": ["rear", side], "rear": ["rear"], "interior": ["interior"]}.get(view)
    if not fair or fair[0] is None:
        return view
    return slot if slot in fair else fair[0]


def read_answer(text: str) -> dict:
    """The three fields of the reply, checked. Raises ValueError for anything else."""
    got = json.loads(text[text.find("{"):text.rfind("}") + 1])
    out = {k: got.get(k) if isinstance(got, dict) else None for k in ("view", "front_points", "usable")}
    if out["view"] not in VIEWS or out["front_points"] not in ("left", "right", "none") or not isinstance(out["usable"], bool):
        raise ValueError("not an answer in the agreed form")
    return out


def _small(raw: bytes) -> bytes:
    with Image.open(io.BytesIO(raw)) as im:
        img = im.convert("RGB")
    img.thumbnail((EDGE, EDGE))
    out = io.BytesIO()
    img.save(out, "JPEG", quality=75)  # no exif=: nothing but pixels
    return out.getvalue()


def start(slot: Optional[str], key: str, shown: bytes, user_id: str) -> None:
    """Check one uploaded photo in the background, when the check is on and `slot` is one of the car's six views.
    `key` and `shown`: its display copy."""
    if slot not in SLOTS or not enabled() or len(_tasks) >= WAITING_MAX:
        return
    task = asyncio.create_task(_run(slot, key, shown, user_id), name="photo-view")
    _tasks.add(task)  # a strong reference: asyncio may drop a task nobody holds
    task.add_done_callback(_tasks.discard)


async def _run(slot: str, key: str, shown: bytes, user_id: str) -> None:
    try:
        async with _turn:
            await _check(slot, key, shown, user_id)
    except Exception as e:  # a check never matters to the upload it follows
        logger.warning("photo view check not recorded (%s)", type(e).__name__)


async def _check(slot: str, key: str, shown: bytes, user_id: str) -> None:
    from llm_compat import ImageContent, LlmChat, UserMessage
    if not _ttl_set[0]:
        await db[COLLECTION].create_index("at", expireAfterSeconds=KEEP_DAYS * 86400)
        _ttl_set[0] = True
    try:  # claimed before anything is sent: two uploads of the same photo can't both pay
        await db[COLLECTION].insert_one({"_id": key, "id": key, "slot": slot, "state": "checking",
                                         "at": datetime.now(timezone.utc)})
    except DuplicateKeyError:
        return
    began = time.monotonic()
    try:
        jpeg = await asyncio.to_thread(_small, shown)
        chat = LlmChat(system_message="You sort car photos. Answer only with JSON.").with_model("openai", "")
        chat.for_purpose(PURPOSE, user_id)
        reply = await asyncio.wait_for(chat.send_message(UserMessage(
            text=ASK, file_contents=[ImageContent(image_base64=base64.b64encode(jpeg).decode("ascii"))])), TIMEOUT_S)
        answer = read_answer(reply)
    except Exception as e:  # never tried again: it may have been paid for
        logger.warning("photo view check failed (%s)", type(e).__name__)
        await db[COLLECTION].update_one({"_id": key}, {"$set": {"state": "failed", "why": type(e).__name__}})
        return
    suggests = place(answer, slot)
    ms = int((time.monotonic() - began) * 1000)
    await db[COLLECTION].update_one({"_id": key}, {"$set": {
        **answer, "state": "done", "suggests": suggests, "ms": ms, "sent_bytes": len(jpeg), "model": chat.model_used}})
    logger.info("photo view check asked=%s saw=%s would_file=%s sent_bytes=%d ms=%d", slot, answer["view"], suggests, len(jpeg), ms)
