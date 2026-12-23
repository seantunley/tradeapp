"""The tyre estimate and recall check: the Trust Report's "Tyres and recall analysis" (owner, 23 Dec 2026, #1479).

Made only when the dealer picks it for the car's Trust Report (`request`): one job per car ("<car>:picked", the row id
is the claim), charged when both results are delivered and still for the car as it is, in the same write that marks the
job done (tyres_recall). Picked again after the car's details changed, the same job runs again, without a second charge.
Until #1479 a job followed every ownership report (`enqueue`, #633); those rows still run as they did, uncharged.

The rules below hold for both kinds of job (owner, 8 Dec 2026, #633; review of #634).

- **Durable, one per order:** the job row ("<car>:<order guid>") is written in the callback's own transaction
  (enqueue), so a report applied is never left without its job, and the same order delivered again adds none.
- **One at a time:** a tracked worker (core/job_loop) claims a due row with a lease (compare-and-set on its token, as
  core/notify_outbox does) and makes the two results one after the other. Each paid call also holds the car's
  per-result claim (submission_ai._one_at_a_time), so the dealer's own button and this job never pay twice at once.
- **Checked inside the claim, just before every paid call** (on the handler's own read of the car: _make's guard): the
  order is still the car's current, completed one; the result isn't already current (the same inputs and prompt
  version); and the user who ordered the report may act now, through the checks a request makes (the account, its
  home dealership, a group's reach for the car's dealership: _actor). The save checks the account again and is fenced
  to the order (submission_ai._store).
- **Bounded:** each call is stopped at submission_ai.CALL_DEADLINE_S, before its claim can run out; a job's lease
  outlasts both calls; every claim of a job counts as an attempt, so workers lost mid-job can't retry it forever.
- **Retries:** a failure that may pass (the AI tool failing or busy, the car being made by someone else, a security
  hold) backs off from a minute, doubling, for at most MAX_ATTEMPTS. A refusal (the user may not act, the order was
  replaced) ends the job at once. Either end is kept on the row as "failed" and logged as an error (the System Log);
  the dealer's Tyre Estimate and Recalls buttons still work.
"""
from __future__ import annotations

import asyncio
import os
import uuid
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import HTTPException
from pymongo.errors import DuplicateKeyError

import docstore
from core.auth import WITHOUT_PHOTOS, account_refusal, home_dealership
from core.config import logger
from core.db import db

JOB = "report_ai_jobs"
KEYS = ("tyre_estimate", "vehicle_insights")
LEASE_S = 600             # past both calls' deadlines (2 x submission_ai.CALL_DEADLINE_S) and the reads around them
MAX_ATTEMPTS = 4
EVERY_S = 60
BATCH = 10
FINAL = (401, 403, 404)   # refused: trying again won't change it


def _now() -> datetime:
    return datetime.now(timezone.utc)


async def enqueue(sub_id: str, client_guid: str) -> None:
    """The job for this car's ownership-report order. Call inside the transaction that completes the report; the same
    order again is a no-op (the row id is its key; only _id is unique in the store), through a savepoint."""
    key = f"{sub_id}:{client_guid}"
    doc = {"_id": key, "id": key, "submission_id": sub_id, "client_guid": client_guid, "status": "pending",
           "attempts": 0, "next_at": _now().isoformat(), "lease_token": None, "lease_until": None,
           "created_at": _now().isoformat()}
    try:
        async with docstore.transaction(db):
            await db.report_ai_jobs.insert_one(doc)
        docstore.after_commit(_nudge)
    except DuplicateKeyError:
        pass


async def request(sub_id: str, actor: dict, charge: bool = True) -> str:
    """The car's tyres and recall analysis, picked for its Trust Report (#1479), as `actor` (the dealer who picked it).
    One job per car: its row id is the claim, so two requests never make two. One that failed or finished may be asked
    for again (compare-and-set on its status: one request restarts it); it pays only for a result that is no longer
    current (_make's guard). `charge` False: the car's Trust Report has it already. Returns the job's status."""
    from core.trust_sections import TYRES_JOB
    key, now = TYRES_JOB.format(sub_id), _now().isoformat()
    doc = {"id": key, "submission_id": sub_id, "client_guid": None, "ordered_by_id": actor["id"],
           "ordered_by_role": actor.get("role"), "charge": charge, "status": "pending", "attempts": 0, "next_at": now,
           "lease_token": None, "lease_until": None, "created_at": now}
    try:
        async with docstore.transaction(db):
            await db.report_ai_jobs.insert_one({"_id": key, **doc})
        docstore.after_commit(_nudge)
        return "pending"
    except DuplicateKeyError:
        again = await db.report_ai_jobs.update_one({"id": key, "status": {"$in": ["failed", "done"]}}, {"$set": doc})
        if again.modified_count:
            _nudge()
            return "pending"
        row = await db.report_ai_jobs.find_one({"id": key}, {"_id": 0, "status": 1}) or {}
        return row.get("status") or "pending"


async def _actor(user_id: Optional[str], sub: dict) -> dict:
    """The user who ordered the report, as a request of theirs would be checked now: the account and its home
    dealership (account_refusal), and for a group manager the group's reach, acting for the car's dealership."""
    me = await db.users.find_one({"id": user_id}, WITHOUT_PHOTOS) if user_id else None
    if not me:
        raise HTTPException(401, "the user who ordered the report no longer exists")
    me.pop("password_hash", None)
    refused = account_refusal(me, await home_dealership(me))
    if refused:
        raise refused
    if me.get("dealer_group_id") and me.get("role") == "dealer":
        from core.tenancy import attach_group
        await attach_group(me, sub.get("dealership_id"), True)
    return me


def _order(row: dict, sub: Optional[dict]) -> dict:
    """The car's ownership report, if it is still this job's order and completed; else refused (404)."""
    report = ((sub or {}).get("reports") or {}).get("kredo_cartrust") or {}
    if report.get("status") != "completed" or (report.get("ack") or {}).get("client_guid") != row["client_guid"]:
        raise HTTPException(404, "the ownership report was re-ordered or removed")
    return report


async def _make(row: dict) -> None:
    """Both results for the job's order. Raises on any failure.

    Each goes through the same claim as the dealer's buttons (submission_ai._one_at_a_time), as the orderer read now
    (who must be allowed the car before the claim is taken). Inside the claim, on the handler's own read of the car just
    before the call (`guard`): still this order, the result not already current (the same inputs and prompt version:
    then nothing is paid, even if an admin made it a moment ago), and the orderer still allowed. The save is fenced to
    this order, so a re-order during the call keeps the result out (submission_ai._store)."""
    from routes import submission_ai as ai
    from core.report_carry import refuse_replaced
    sid = row["submission_id"]
    picked = row.get("client_guid") is None  # the Trust Report's pick (#1479): as its dealer, tied to no order
    if picked:  # an edit moves the job to the new version (#1499); while it is being saved, this waits
        await refuse_replaced(sid)
    fence = None if picked else {"reports.kredo_cartrust.status": "completed",
                                 "reports.kredo_cartrust.ack.client_guid": row["client_guid"]}

    def orderer(sub: Optional[dict]) -> Optional[str]:
        if picked:
            if not sub:
                raise HTTPException(404, "the car was removed")
            return row.get("ordered_by_id")
        return _order(row, sub).get("ordered_by_id")

    for key in KEYS:
        sub = await db.submissions.find_one({"id": sid}, {"_id": 0, "id": 1, "dealership_id": 1, "dealer_id": 1,
                                                          "reports.kredo_cartrust": 1})
        me = await _actor(orderer(sub), sub)

        async def guard(fresh: dict, key: str = key) -> Optional[dict]:
            by = orderer(fresh)
            done = fresh.get(key)
            if (isinstance(done, dict) and done.get("input_fp") == ai._result_fp(key, fresh)
                    and done.get("prompt_version") == ai.AI_PROMPT_VERSION):
                return None
            return await _actor(by, fresh)
        handler = getattr(ai, f"_{key}")
        await ai._one_at_a_time(sid, key, me, lambda: handler(sid, me, guard=guard, fence=fence))


async def _run(row: dict, token: str) -> bool:
    """One claimed job, its outcome recorded under its lease token. True when both results are there."""
    attempts = int(row.get("attempts") or 0) + 1  # every claim counts, so a worker lost mid-job counts too
    try:
        if attempts > MAX_ATTEMPTS:  # claimed this often already, by workers that never recorded an outcome
            raise RuntimeError(f"stopped after {attempts - 1} attempts without an outcome")
        await _make(row)
        update = {"status": "done", "done_at": _now().isoformat(), "lease_until": None}
        if row.get("client_guid") is None:
            return await _delivered(row, token, update)
    except Exception as e:  # noqa: BLE001  # silent-ok: kept on the row and logged below
        status = getattr(e, "status_code", None)
        why = f"{status}: {getattr(e, 'detail', '')}" if status else f"{type(e).__name__}: {e}"[:300]
        if status in FINAL or attempts >= MAX_ATTEMPTS:
            update = {"status": "failed", "failed_at": _now().isoformat(), "lease_until": None, "last_error": why}
            logger.error("ownership report on car %s: its tyre estimate and recall check were not made (%s); the "
                         "dealer's own buttons still make them", row["submission_id"], why)
        else:
            wait = min(60 * 2 ** (attempts - 1), 3600)
            update = {"next_at": (_now() + timedelta(seconds=wait)).isoformat(), "lease_until": None,
                      "last_error": why}
            logger.warning("ownership report on car %s: tyre estimate / recall check failed (%s); again in %s s",
                           row["submission_id"], why, wait)
    await db.report_ai_jobs.update_one({"id": row["id"], "lease_token": token}, {"$set": update})
    return update.get("status") == "done"


async def _delivered(row: dict, token: str, update: dict) -> bool:
    """A picked analysis made (#1479): the job done, the section on the car's Trust Report and its charge, in one
    write, under the job's lease (a worker that lost it changes nothing). Refused, to be made again, when the car's
    details changed after a result was made: the PDF wouldn't print it, so it isn't delivered or charged."""
    from billing import capture
    from core import trust_sections
    from routes.submission_ai import analysis_complete
    sid = row["submission_id"]
    await docstore.prepare(db, (JOB, "submissions", *capture.tables()))
    async with docstore.transaction(db):
        done = await db.report_ai_jobs.update_one({"id": row["id"], "lease_token": token}, {"$set": update})
        if not done.matched_count:
            return False
        sub = (await db.submissions.find_locked({"id": sid}, trust_sections.PROJECTION) or [{"id": sid}])[0]
        if not await analysis_complete(sub):
            raise RuntimeError("the car's details changed while the analysis was made")
        await db.submissions.update_one({"id": sid}, {"$addToSet": {trust_sections.FIELD: {
            "$each": sorted({"tyres"} | trust_sections.legacy(sub))}}})  # a car from before #1479 keeps its spec too
        if row.get("charge", True):
            await trust_sections.charge("tyres", sub, {"id": row.get("ordered_by_id"), "role": row.get("ordered_by_role")})
    return True


async def drain(limit: int = BATCH) -> int:
    """Run what is due, one job at a time; returns how many finished."""
    now = _now().isoformat()
    due = await db.report_ai_jobs.find(
        {"status": "pending", "next_at": {"$lte": now}, "$or": [{"lease_until": None}, {"lease_until": {"$lt": now}}]},
        {"_id": 0}).sort("next_at", 1).to_list(limit)
    finished = 0
    for row in due:
        token, at = uuid.uuid4().hex, _now().isoformat()
        claim = await db.report_ai_jobs.update_one(  # the lease runs from this claim; still due and unleased now
            {"id": row["id"], "status": "pending", "lease_token": row.get("lease_token"), "next_at": {"$lte": at},
             "$or": [{"lease_until": None}, {"lease_until": {"$lt": at}}]},
            {"$set": {"lease_token": token, "lease_until": (_now() + timedelta(seconds=LEASE_S)).isoformat()},
             "$inc": {"attempts": 1}})
        if claim.modified_count:
            finished += await _run(row, token)
    return finished


_wake: Optional[asyncio.Event] = None


def _nudge() -> None:
    if _wake is not None:
        _wake.set()


async def _next_wait() -> float:
    """EVERY_S, or in economy mode until the earliest pending job is due, else the shared wake-up (as notify_outbox)."""
    from core import economy
    if not economy.enabled():
        return EVERY_S
    wait = economy.until_shared_wake()
    first = await db.report_ai_jobs.find({"status": "pending"}, {"_id": 0, "next_at": 1}).sort("next_at", 1).to_list(1)
    if first:
        due = (datetime.fromisoformat(first[0]["next_at"]) - _now()).total_seconds()
        wait = min(wait, max(EVERY_S, due))
    return wait


def start(background: set) -> Optional[asyncio.Task]:
    """The worker, through the shared tracked job loop (recorded, in the operations console, woken by enqueue)."""
    global _wake
    if os.environ.get("APP_ENV") == "test":  # tests call drain themselves
        return None
    from core import job_loop
    _wake = asyncio.Event()
    return job_loop.start(JOB, EVERY_S, drain, background, logger, next_wait=_next_wait, wake=_wake)
