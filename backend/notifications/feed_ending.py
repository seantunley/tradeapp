"""The day before a car leaves the live feed, its dealer gets an email (#1130 part C, `feed_ending`).

Covers have no timer (#454): the car's days in the feed end, the covers it has stay valid. So the email names when
the car leaves the feed and says the covers stay; it never counts down a cover.

Cost (design principle, 8 Dec 2026): nothing at all while the notification layer is off, not even a read. While it is
on, one pass an hour on the shared schedule (economy mode waits for the shared wake-up, so an idle database still
sleeps). The read is narrowed inside Postgres to the open cars whose days in the feed aren't over, with the few fields
the check needs; the "ends within a day" test runs on those rows, from the same rule the feed uses (deals.feed_until).
Each car is emailed once per stretch in the feed: the key carries the feed's end, so a car whose feed restarts (a
confirmed condition change, a re-submission) gets one more email for its new end, and a second pass queues nothing.
The read goes in pages of PAGE cars, at most BUDGET a pass; past that it logs and the next hour carries on.

The email is news only until the car leaves the feed (review of PR 1138): it expires at the feed's end, and dispatch
asks still_due() again before sending, so a car sold, relisted, withdrawn or moved to another dealership by then
gets nothing.
"""
from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone
from typing import Optional
from zoneinfo import ZoneInfo

EVERY_S = 3600
PAGE = 500     # cars read at a time
BUDGET = 20000  # cars looked at in one pass, at most
_resume = ""    # where a pass that hit BUDGET stopped: the next one starts there (one worker)
NOTICE_S = 24 * 3600  # how long before the car's last moment in the feed the email goes
TIMEZONE = ZoneInfo("Africa/Johannesburg")  # dealers read the time in South African time
_FIELDS = ("id", "dealer_id", "dealership_id", "reference", "year", "make_name", "model_name", "status", "deal",
           "retracted", "resubmit_in_progress", "created_at", "submitted_at", "priced_at", "declined_at",
           "cover_relisted_at", "feed_days")

log = logging.getLogger(__name__)


def when(until: str) -> str:
    """"Wednesday 16 December at 14:00", South African time."""
    at = datetime.fromisoformat(until).astimezone(TIMEZONE)
    return f"{at:%A} {at.day} {at:%B} at {at:%H:%M}"


def _covers_line(count: int) -> str:
    if not count:
        return "It has no covers yet."
    return "It has 1 active cover." if count == 1 else f"It has {count} active covers."


async def once() -> int:
    """Queue the email for each open car that leaves the live feed within NOTICE_S. Returns how many were queued."""
    import notifications
    from core.car_name import car_name
    from core.db import db
    from core.deals import deal_open, feed_until, in_feed_now
    if not notifications.enabled():
        return 0
    now = datetime.now(timezone.utc)
    soon = now + timedelta(seconds=NOTICE_S)
    query = {"$and": [in_feed_now(), {"status": {"$in": ["pending", "priced"]}}, {"deal.done": None}]}
    global _resume
    due, last, seen = [], _resume, 0
    _resume = ""
    while seen < BUDGET:
        rows = await db.submissions.find({**query, "id": {"$gt": last}}, {"_id": 0, **{f: 1 for f in _FIELDS}}) \
            .sort("id", 1).limit(PAGE).to_list(PAGE)
        for sub in rows:
            until = feed_until(sub)
            if sub.get("dealer_id") and until and deal_open(sub) and now < datetime.fromisoformat(until) <= soon:
                due.append((sub, until))
        seen += len(rows)
        if len(rows) < PAGE:
            break
        last = rows[-1]["id"]
    else:
        log.warning("feed_ending: stopped after %d cars this pass; the next pass carries on from there", seen)
        _resume = last
    if not due:
        return 0  # Idle pass. Never query the delivery log with an empty set of keys.
    # Already queued on an earlier pass (the key is the delivery's id, kept 180 days): one small indexed read instead of
    # a user read and a refused insert per car, every hour of its last day.
    keys = {sub["id"]: f"email:feed-ending:{sub['id']}:{until}" for sub, until in due}
    done = {r["id"] for r in await db[notifications.deliveries.COLL].find(
        {"id": {"$in": list(keys.values())}}, {"_id": 0, "id": 1}).to_list(None)}
    due = [(sub, until) for sub, until in due if keys[sub["id"]] not in done]
    if not due:
        return 0
    counts = {}
    ids = [sub["id"] for sub, _ in due]
    for row in await db.cover_offers.find({"submission_id": {"$in": ids}, "status": "active"},
                                          {"_id": 0, "submission_id": 1}).to_list(None):
        counts[row["submission_id"]] = counts.get(row["submission_id"], 0) + 1
    queued = 0
    for sub, until in due:
        car = car_name(sub.get("year"), sub.get("make_name"), sub.get("model_name")) or sub.get("reference") or "Your car"
        try:
            key = await notifications.email("feed_ending", user_id=sub["dealer_id"], dealership_id=sub.get("dealership_id"),
                                            key=f"feed-ending:{sub['id']}:{until}", expires_at=until,
                                            data={"car": car, "until": when(until),
                                                  "covers": _covers_line(counts.get(sub["id"], 0)),
                                                  "path": f"/vehicle/{sub['id']}",
                                                  "submission_id": sub["id"], "feed_until": until})
        except Exception:  # noqa: BLE001 - one car's failure must not stop the others; the next pass tries again
            log.exception("feed_ending: could not queue the email for %s", sub["id"])
            continue
        queued += bool(key)
    return queued


async def still_due(data: dict, to: dict) -> Optional[dict]:
    """Asked by dispatch just before sending: the car is still open, still the same dealership's, its feed still ends
    when the email says, and that moment hasn't passed. A relisted car has a new end (and its own email). None when
    it is no longer due; otherwise the values read again now (the count of active covers), which the email uses in
    place of those queued (re-review of PR 1138)."""
    from core.db import db
    from core.deals import deal_open, feed_until
    sid, until = data.get("submission_id"), data.get("feed_until")
    if not sid or not until:
        return None
    sub = await db.submissions.find_one({"id": sid}, {"_id": 0, **{f: 1 for f in _FIELDS}})
    if not deal_open(sub) or feed_until(sub) != until or sub.get("dealership_id") != to.get("dealership"):
        return None
    if datetime.now(timezone.utc) >= datetime.fromisoformat(until):
        return None
    return {"covers": _covers_line(await db.cover_offers.count_documents({"submission_id": sid, "status": "active"}))}


def start(background: set) -> None:
    from core import job_loop

    async def run():
        n = await once()
        if n:
            log.info("Feed ending emails queued: %d", n)
    job_loop.start("feed_ending_email", EVERY_S, run, background, log)
