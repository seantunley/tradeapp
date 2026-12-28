"""Admin review of dealer submissions: the pricing queue and counts, pricing, declining, deleting, VIN history and BMW spec lookups."""
from __future__ import annotations

import re
import uuid
from datetime import datetime, timezone
from typing import Annotated, Literal, Optional

import docstore
import trash
from fastapi import APIRouter, Depends, Header, HTTPException, Query
from pydantic import BaseModel, Field

from core import business_events, cover_browse
from core.auth import require_admin
from core.car_fields import car_fields
from core.config import ARCHIVE_AFTER_DAYS, COVER_FEED_DAYS, MAX_FEED_DAYS, logger, rewards_enabled
from core.db import db
from core.dealerships import name_cars
from core.deals import _enrich_submissions_with_covers, compute_bucket, open_for_cover
from core.list_thumbnails import reuse_thumbnails
from core.media_safety import listed_photo
from core.notifications import send_push_gated
from core.read_pair import read_pair
from core.report_carry import charge_id
from core.rewards import points_already_spent
from core.util import now_utc, parse_iso
from core.value_estimate import latest_no_price
from core.vin import VIN_RE, clean_vin, typed_vin
from services import tu_guide

router = APIRouter()


async def award_reward_point_for_submission(sub: dict) -> None:
    """Award 1 point to the submitter when their submission is priced (a retracted one earns nothing).
    Idempotent — safe to call multiple times for the same submission; the
    `sub_id` unique index on the ledger prevents duplicate awards.

    ALSO awards a matching 1 point to the submitter's referrer (if any),
    using a `referral_of_user_id` + `referral_of_reference` tag so the
    Rewards screen can render it as "Referred point from FB-000XXX" — no
    car details, no dealership leaks between accounts.
    """
    if not sub or sub.get("retracted") or not rewards_enabled():  # no points while the module is off (#440)
        return
    user_id = sub.get("submitted_by_user_id") or sub.get("dealer_id")
    if not user_id:
        return
    sub_id = sub.get("id")
    reference = sub.get("reference") or (sub_id[:8] if sub_id else "?")
    # Idempotency guard — check if an "earn" event already exists for this sub.
    existing = await db.reward_ledger.find_one({"type": "earn", "sub_id": sub_id})
    if not existing:
        doc = {
            "id": str(uuid.uuid4()),
            "user_id": user_id,
            "dealership_id": sub.get("dealership_id"),
            "type": "earn",
            "delta": 1,
            "sub_id": sub_id,
            "note": f"Billable valuation · {reference}",
            "at": now_utc(),
        }
        try:
            await db.reward_ledger.insert_one(doc)
        except Exception as e:  # silent-ok: a duplicate means the point was already awarded; every other failure is logged below
            # Partial unique index (type=earn, sub_id) blocks concurrent duplicates.
            # Anything else we log and swallow — rewards must never break pricing.
            if "duplicate" not in str(e).lower():
                logger.warning("Reward award insert failed (non-blocking): %s", e)

    # Mirror the point onto the submitter's referrer (if they have one).
    submitter = await db.users.find_one({"id": user_id}, {"_id": 0, "referred_by_user_id": 1})
    referrer_id = (submitter or {}).get("referred_by_user_id")
    if not referrer_id:
        return
    # Idempotency on the referrer side — one referral point per submission.
    existing_ref = await db.reward_ledger.find_one({"type": "referral_earn", "sub_id": sub_id})
    if existing_ref:
        return
    ref_doc = {
        "id": str(uuid.uuid4()),
        "user_id": referrer_id,
        "type": "referral_earn",
        "delta": 1,
        "sub_id": sub_id,
        # Deliberately NO car details — only the reference number.
        "referral_of_reference": reference,
        "referral_of_user_id": user_id,
        "note": f"Referred point · {reference}",
        "at": now_utc(),
    }
    try:
        await db.reward_ledger.insert_one(ref_doc)
    except Exception as e:  # silent-ok: a duplicate means the referral point already exists; every other failure is logged below
        if "duplicate" not in str(e).lower():
            logger.warning("Referral point insert failed (non-blocking): %s", e)


class DeclineOffer(BaseModel):
    admin_note: Optional[str] = None  # internal note, not shown to the dealer


@router.post("/admin/submissions/{sub_id}/bimmer-spec")
async def fetch_bimmer_spec_endpoint(sub_id: str, current: dict = Depends(require_admin)):
    """Fetch BMW / MINI / Rolls-Royce / ALPINA factory spec via the
    Bimmervin API for the submission's VIN.

    Admin-only, on-demand. The response is CACHED on the submission
    (``bimmer_spec`` field), so a second click on the same VIN is instant
    and doesn't spend credits (~€3 per real call). If the previous
    attempt errored, retrying is allowed and always hits Bimmervin
    fresh.

    Returns 400 for unsupported makes (non-BMW group), 404 if the
    submission has no VIN yet.
    """
    from services.bimmervin_client import (
        describe_option_code,
        fetch_bimmer_spec,
        is_bimmer_supported_make,
    )

    sub = await db.submissions.find_one({"id": sub_id}, car_fields("vin", "make_name", "make", "bimmer_spec"))  # #555
    if not sub:
        raise HTTPException(404, "Submission not found")

    vin = typed_vin(sub.get("vin"))  # checked as stored, never upper-cased first (#456)
    if not VIN_RE.match(vin):  # #456
        raise HTTPException(400, "Submission has no valid 17-character VIN yet.")

    make = sub.get("make_name") or sub.get("make") or ""
    if not is_bimmer_supported_make(make):
        raise HTTPException(
            400,
            "Bimmervin only supports BMW, MINI, Rolls-Royce and ALPINA vehicles.",
        )

    def _reapply_descriptions(spec: dict) -> dict:
        """Refresh every option's ``description`` from the local dictionary
        so any codes we've added to `bmw_sa_codes.json` since the snapshot
        was captured get their labels retroactively — no extra credit."""
        opts = spec.get("options") if isinstance(spec, dict) else None
        if not isinstance(opts, list):
            return spec
        unknown: list[str] = []
        described = 0
        for o in opts:
            if isinstance(o, dict) and o.get("code"):
                desc = describe_option_code(o["code"])
                o["description"] = desc
                if desc:
                    described += 1
                else:
                    unknown.append(o["code"])
        spec["unknown_codes"] = unknown
        counts = spec.get("option_counts") or {}
        counts["described"] = described
        counts["unknown"] = len(unknown)
        spec["option_counts"] = counts
        return spec

    # Admin lookups are TradeAPP's cost and are never billed to the dealer (client decision 2026-11-30, RPT-8:
    # this used to write an R10 order the dealer hadn't agreed to, with no report data in it).

    # Cached OK snapshot for the same VIN? Return instantly. Cached error
    # snapshots still let the admin retry with a fresh Bimmervin call.
    existing = sub.get("bimmer_spec") or {}
    if isinstance(existing, dict) and existing.get("status") == "ok" and existing.get("vin") == vin:
        enriched = _reapply_descriptions(existing)
        # Persist the refreshed descriptions too so the mobile GET picks
        # them up on its next load (single Mongo write, no external call).
        await db.submissions.update_one({"id": sub_id}, {"$set": {"bimmer_spec": enriched}})
        return {"bimmer_spec": enriched, "cached": True}

    logger.info("bimmervin: fetching spec for sub=%s vin=%r (admin=%s)", sub_id, vin, current.get("id"))
    spec = await fetch_bimmer_spec(vin)

    # Persist regardless of success / failure — a failure snapshot with an
    # ``error`` string lets the UI surface a specific message and the admin can
    # retry when appropriate (transient/network error, etc.). We only persist
    # if the result is a genuine spec or a proper error; for ``needs_full_vin``
    # we return it live so the admin can supply the correct VIN first.
    if spec.get("status") == "ok" or spec.get("status") == "error":
        await db.submissions.update_one(
            {"id": sub_id},
            {"$set": {"bimmer_spec": spec}},
        )

    return {"bimmer_spec": spec, "cached": False}


ADMIN_QUEUE_CAP = 4000


QUEUE_STATES = ("live", "no_outcome", "done", "nodeal", "archived", "attention")
# What queue_state reads beyond what compute_bucket and the feed rule read (core.car_fields.DEAL).
_STATE_EXTRA = {"deal.done": 1, "tu_values_trade": 1, "resubmit_in_progress": 1, "tu_values_fetched_at": 1,
                **dict.fromkeys(("tu_values_attempt.at", "tu_values_attempt.trade", "tu_values_attempt.retail",
                                 "tu_values_attempt.list_price"), 1)}  # latest_no_price's fields


def _with_state(fields: dict) -> dict:
    """A list projection plus what queue_state reads, for the counts snapshot and every page read alike."""
    return {**{k: v for k, v in _STATE_EXTRA.items() if k.split(".")[0] not in fields}, **fields}


ATTENTION_REASONS = ("no_value", "check")


def attention_reasons(sub: dict) -> tuple[str, ...]:
    """Why a car with no outcome needs the admin (#1126), for the Overview's rows: `no_value` (no current TransUnion
    trade value) and `check` (declined: "Check valuation"). A car can have both. Archived and withdrawn cars are left out
    by queue_state, which calls this only for the others."""
    if (sub.get("deal") or {}).get("done") is not None:
        return ()
    no_value = sub.get("tu_values_trade") is None or latest_no_price(sub)
    return tuple(r for r, hit in zip(ATTENTION_REASONS, (no_value, sub.get("status") == "declined")) if hit)


def queue_state(sub: dict, bucket: str) -> tuple[Optional[str], bool]:
    """The admin queue's state for a car, and whether it needs attention (#1126). One state per car, from the dealer app's
    model (mobile/src/redesign/carStatus.ts): `archived` (the bucket), `done` / `nodeal` (the recorded outcome), `live`
    (no outcome and still taking covers: the server's own rule, core.deals.open_for_cover) or `no_outcome`. A car
    withdrawn for an edit (`retracted`) has none. `attention` overlaps live and no_outcome: a car not archived, with no
    outcome recorded, that has no current TransUnion trade value or was declined ("Check valuation"). No current value
    includes a newer answer without a price over an older valuation (core.value_estimate.latest_no_price, the app's
    rule): the older figure is kept by design but no longer stands. A finished car is past acting on, so it never needs
    attention."""
    if bucket == "retracted":
        return None, False
    if bucket == "archived":
        return "archived", False
    done = (sub.get("deal") or {}).get("done")
    attention = bool(attention_reasons(sub))
    if done is True:
        return "done", attention
    if done is False:
        return "nodeal", attention
    return ("live" if open_for_cover(sub) else "no_outcome"), attention


def _classify(sub: dict) -> None:
    sub["bucket"] = compute_bucket(sub)
    sub["state"], sub["attention"] = queue_state(sub, sub["bucket"])


def _in_state(sub: dict, state: Optional[str]) -> bool:
    return state is None or (sub["attention"] if state == "attention" else sub["state"] == state)


def _has_price(path: str) -> str:
    return f"(CASE WHEN jsonb_typeof(doc #> '{path}') = 'number' THEN (doc #>> '{path}')::numeric > 0 ELSE false END)"


def _queue_sql(table: str) -> str:
    """compute_bucket and queue_state as one row of plain columns per car (#1444): the counts cover every car, and a page
    reads only its own rows. test_admin_queue_sql holds the two together, and the list judges each row it shows again.
    `cars` unpacks each car once: Postgres otherwise does it again for every field read."""
    date, status = cover_browse._date, "coalesce(nullif(doc->>'status', ''), 'pending')"
    sent = "coalesce(nullif(doc->>'created_at', ''), nullif(doc->>'submitted_at', ''))"
    decided = "CASE doc->>'status' WHEN 'declined' THEN doc->>'declined_at' ELSE doc->>'priced_at' END"
    no_price = " AND ".join(f"NOT {_has_price('{tu_values_attempt,' + k + '}')}" for k in ("trade", "retail", "list_price"))
    return f"""
        SELECT id, created, sent, bucket, done, unvalued,
               status = 'declined' AS declined,
               id <> '' AND bucket IN ('incoming', 'priced') AND status IN ('pending', 'priced') AND done IS NULL AND NOT resending
                 AND coalesce(relisted, made) + feed > now() AS open
          FROM (SELECT *, CASE WHEN retracted THEN 'retracted' WHEN status NOT IN ('priced', 'declined') THEN 'incoming'
                               WHEN coalesce(made, decided) + interval '{ARCHIVE_AFTER_DAYS * 24} hours' < now()
                                    AND coalesce(relisted + feed < now(), true) THEN 'archived' ELSE 'priced' END AS bucket
                  FROM (SELECT doc->>'id' AS id, doc->>'created_at' AS created,
                               coalesce(nullif(doc->>'submitted_at', ''), doc->>'created_at', '') AS sent,
                               {status} AS status, (doc->'retracted') IS NOT DISTINCT FROM 'true'::jsonb AS retracted,
                               coalesce(doc->>'resubmit_in_progress', '') NOT IN ('', 'false') AS resending,
                               doc #>> '{{deal,done}}' AS done, {date(sent)} AS made,
                               CASE WHEN {sent} IS NULL THEN {date("(" + decided + ")")} END AS decided,
                               CASE WHEN length(doc->>'cover_relisted_at') > 10 THEN {date("doc->>'cover_relisted_at'")} END AS relisted,
                               interval '24 hours' * coalesce(CASE WHEN jsonb_typeof(doc->'feed_days') = 'number' AND doc->>'feed_days' ~ '^[0-9]{{1,3}}$'
                                 AND (doc->>'feed_days')::int BETWEEN 1 AND {MAX_FEED_DAYS} THEN (doc->>'feed_days')::int END, {COVER_FEED_DAYS}) AS feed,
                               doc->>'tu_values_trade' IS NULL OR (coalesce(doc #>> '{{tu_values_attempt,at}}', '')
                                 > coalesce(doc->>'tu_values_fetched_at', '') COLLATE "C" AND {no_price}) AS unvalued
                          FROM (SELECT doc || '{{}}'::jsonb AS doc FROM {table} OFFSET 0) cars OFFSET 0) facts OFFSET 0) judged"""


_ACTIVE = "bucket IN ('incoming', 'priced')"
_NEEDS = f"({_ACTIVE} AND done IS NULL AND (unvalued OR declined))"
_STATE_SQL = {"live": "open", "no_outcome": f"({_ACTIVE} AND coalesce(done, '') NOT IN ('true', 'false') AND open IS NOT TRUE)",
              "done": f"({_ACTIVE} AND done = 'true')", "nodeal": f"({_ACTIVE} AND done = 'false')",
              "archived": "bucket = 'archived'", "attention": _NEEDS}
_COUNTS_SQL = {**{f"b_{b}": f"bucket = '{b}'" for b in ("incoming", "priced", "archived", "retracted")},
               **{f"s_{s}": _STATE_SQL[s] for s in QUEUE_STATES},
               "r_no_value": f"{_NEEDS} AND unvalued", "r_check": f"{_NEEDS} AND declined"}


async def _queue(*, bucket: Optional[str] = None, state: Optional[str] = None, recent: bool = False, offset: int = 0, size: int = 0):
    """The counts of every car, and one page of the ids that match, newest first, in one statement."""
    cars = db.submissions
    pool = await cars._conn_pool()
    picked = " AND ".join(["id <> ''", *([_COUNTS_SQL[f"b_{bucket}"]] if bucket else []), *([_COUNTS_SQL[f"s_{state}"]] if state else [])])
    order = ("sent" if recent else "created") + ' COLLATE "C" DESC NULLS LAST, id COLLATE "C"'
    counts = ", ".join(f"count(*) FILTER (WHERE {rule}) AS {name}" for name, rule in _COUNTS_SQL.items())
    async with docstore._acquire(pool) as conn:
        row = await conn.fetchrow(f"""WITH queue AS MATERIALIZED ({_queue_sql(cars._light_tbl)})
            SELECT {counts}, ARRAY(SELECT id FROM queue WHERE {picked} ORDER BY {order} OFFSET $1 LIMIT $2) AS ids FROM queue""", offset, size)
    told = {kind: {k[2:]: row[k] for k in _COUNTS_SQL if k[0] == kind} for kind in "bsr"}
    return {"counts": told["b"], "state_counts": told["s"], "attention_reasons": told["r"], "counts_truncated": False}, row["ids"]


@router.get("/admin/submissions")
async def admin_list_submissions(
    bucket: Optional[Literal["incoming", "priced", "archived", "all"]] = "all",
    current: dict = Depends(require_admin),
    limit: Optional[int] = Query(None, ge=1, le=200),
    offset: int = Query(0, ge=0, le=100000),
    recent: bool = False,
    omit_images: bool = False,
    state: Optional[Literal["live", "no_outcome", "done", "nodeal", "archived", "attention"]] = None,
):
    """Page through the admin queue. Bucket and state counts cover every submission (#1444). `state` (#1126) filters
    by the car's real state (queue_state) beside `bucket`, which still works as before; each row carries both. Photos come
    with a page (`limit`), never with the whole queue, which was up to 4,000 of them in one answer (#1459). A row without
    its photo says `thumbnail_pending`, and the app asks for the ones on screen (/admin/submissions/photos)."""
    from core.cover_view import without_vendor_report
    from routes.submissions import _LIST_FIELDS
    page_size = limit if limit is not None else ADMIN_QUEUE_CAP
    omit_images = omit_images or limit is None
    fields = _with_state({k: v for k, v in _LIST_FIELDS.items() if k != "thumbnail"} if omit_images else _LIST_FIELDS)
    bucket = None if bucket == "all" else bucket
    # The four rows on cockpit Home use submission time, which may differ from creation time.
    counts, ids = await _queue(bucket=bucket, state=state, recent=recent and bucket == "incoming", offset=offset, size=page_size + 1)
    truncated, ids = len(ids) > page_size, ids[:page_size]
    by_id = {row["id"]: row for row in await db.submissions.find({"id": {"$in": ids}}, fields).to_list(None)} if ids else {}
    subs = [by_id[sid] for sid in ids if sid in by_id]
    await name_cars(subs)
    for sub in subs:
        without_vendor_report(sub)
        _classify(sub)
        sub["front_photo"] = listed_photo(sub.pop("thumbnail", None))
        if omit_images:
            sub["thumbnail_pending"] = True
        sub["dealership_name"] = sub.get("company_name")
        sub["submitter_name"] = sub.get("submitted_by_name") or sub.get("dealer_name")
        # The trade value that stands now (#1126 review): a newer answer without a price supersedes the older figure,
        # by the same rule that flags the car for attention, so the queue and its CSV never show a value that no
        # longer stands. `tu_values_trade` stays as stored.
        sub["tu_trade_current"] = None if latest_no_price(sub) else sub.get("tu_values_trade")
        deal = sub.get("deal") or {}
        sub["outcome"] = {"done": deal.get("done"), "buyer_kind": (deal.get("buyer") or {}).get("kind"),
                          "no_deal_reason": deal.get("no_deal_reason")}
    if bucket:
        subs = [sub for sub in subs if sub["bucket"] == bucket]
    subs = [sub for sub in subs if _in_state(sub, state)]
    await _enrich_submissions_with_covers(subs)  # one read of every cover on the page: cover_count, top_cover_zar, feed_until...
    return {"submissions": subs, **counts, "archive_after_days": ARCHIVE_AFTER_DAYS,
            "truncated": truncated, "limit": page_size, "offset": offset,
            "has_more": truncated, "next_offset": offset + page_size if truncated else None}


@router.get("/admin/submissions/counts")
async def admin_submission_counts(current: dict = Depends(require_admin)):
    """How many cars are in each part of the admin queue, and the TransUnion guide lookups use now (#1593)."""
    return {**(await _queue())[0], "tu_guide": await tu_guide.in_use()}


@router.get("/admin/submissions/photos")
async def admin_submission_photos(ids: Annotated[list[Annotated[str, Field(min_length=1, max_length=128)]],
                                                 Query(min_length=1, max_length=12)],
                                  current: dict = Depends(require_admin), accept: Optional[str] = Header(None)):
    """The small photos of the cars on screen, for queue rows sent without them (#1459)."""
    rows = await db.submissions.find({"id": {"$in": ids}}, {"_id": 0, "id": 1, "thumbnail": 1}).to_list(len(ids))
    for row in rows:
        row["thumbnail"] = listed_photo(row.get("thumbnail"))
    reuse_thumbnails(rows, "thumbnail", accept, current["id"])
    return {"submissions": rows}


# No TradeAPP pricing (#331): a car is valued at its TransUnion trade value when it is submitted
# (services/tu_valuation.py). POST /admin/submissions/{id}/price is gone.


@router.post("/admin/submissions/{sub_id}/decline")
async def admin_decline(
    sub_id: str,
    payload: Optional[DeclineOffer] = None,
    current: dict = Depends(require_admin),
):
    """Mark a submission as DECLINED — TradeAPP will not make an offer.

    The R50 submission fee still applies (every submission is charged on creation). The dealer sees
    a standard message on the vehicle detail screen. The admin may attach an internal note (not shown
    to the dealer).
    """
    sub = await db.submissions.find_one({"id": sub_id})
    if not sub:
        raise HTTPException(404, "Submission not found")
    if sub.get("status") == "priced":
        raise HTTPException(
            400,
            "This submission has already been priced. Delete or edit the offer first if you need to decline it.",
        )
    update = {
        "status": "declined",
        "declined_at": now_utc(),
        "decline_note": (payload.admin_note if payload else None),
        # Wipe any stale price data to keep the record clean.
        "price": None,
        "price_notes": None,
        "priced_at": None,
    }
    async with business_events.change():  # the change and its named event commit together (#326)
        await db.submissions.update_one({"id": sub_id}, {"$set": update})
        await business_events.emit("submission.declined", f"{sub.get('reference') or sub_id} declined: no offer will be made",
                                   "submissions", sub_id, dealership_id=sub.get("dealership_id"))
    try:
        await send_push_gated([sub["dealer_id"]], "valuation_declined", data={
            "title": "Valuation Update",
            "message": f"We're unable to make an offer on your {sub.get('year')} {sub.get('make_name')} {sub.get('model_name')}.",
            "action_url": f"/vehicle/{sub_id}", "kind": "valuation", "dealership_id": sub.get("dealership_id"),
        })
    except Exception as e:
        logger.warning(f"Push failed (non-blocking): {e}")
    return {"status": "declined"}


@router.delete("/admin/submissions/{sub_id}")
async def admin_delete_submission(sub_id: str, current: dict = Depends(require_admin)):
    sub = await db.submissions.find_one({"id": sub_id}, {"_id": 0, "reference": 1, "year": 1, "make_name": 1, "model_name": 1})
    if not sub:
        raise HTTPException(404, "Submission not found")
    # The submission and everything that belongs to it move to the trash together, so a restore brings
    # back its report orders, cover offers, stock record, reward points and stored PDFs (#383) and earlier market estimates (#371) as they were. A point already
    # spent on a voucher can't be taken back, so that submission stays (owner's decision, #230). Its photo manifest goes
    # with it (core/photo_store); the photo bytes are deleted by the start-up sweep once no manifest, live or trashed,
    # names them.
    from core import photo_store
    await photo_store.tables()
    async with business_events.change():  # the move and its named event commit together (#326)
        if await points_already_spent(sub_id):
            raise HTTPException(409, "A reward point from this submission has already been spent on a voucher, "
                                     "so it can't be deleted.")
        entry = await trash.move_to_trash(
            db, "submissions", {"id": sub_id},
            label=f"Submission {sub.get('reference')} · {sub.get('year')} {sub.get('make_name')} {sub.get('model_name')}",
            reason="Deleted by an admin",
            related=[("report_orders", {"submission_id": sub_id}), ("cover_offers", {"submission_id": sub_id}),
                     ("cover_declines", {"submission_id": sub_id}), ("saved_cars", {"submission_id": sub_id}),
                     ("cover_vehicle_views", {"submission_id": sub_id}),
                     ("stock_items", {"submission_id": sub_id}),
                     ("reward_ledger", {"sub_id": sub_id}), ("stored_documents", {"submission_id": sub_id}),
                     ("market_estimate_history", {"submission_id": sub_id})],
        )
        await business_events.emit("submission.deleted", f"Submission {sub.get('reference') or sub_id} moved to the trash",
                                   "submissions", sub_id, trash_id=entry and entry["id"])
    return {"status": "deleted", "trash_id": entry and entry["id"]}


async def _same_vin(sub_id: str) -> tuple:
    """(this car's VIN, the ids of the cars whose VIN is the same but for case), or (None, None) when there is no such
    car. Compared in Postgres: a pattern in a filter is matched in Python, which read every car's row (#1444)."""
    cars = db.submissions
    pool = await cars._conn_pool()
    w = cars._where()
    this = w.filter({"id": sub_id})
    async with docstore._acquire(pool) as conn:
        row = await conn.fetchrow(f"""
            WITH this AS MATERIALIZED (SELECT doc->>'vin' AS vin FROM {cars._light_tbl} WHERE {this})
            SELECT vin, ARRAY(SELECT other.doc->>'id' FROM {cars._light_tbl} AS other
                              WHERE lower(other.doc->>'vin') = lower(btrim(this.vin, E' \\t\\r\\n'))) AS ids FROM this""", *w.args)
    return (row["vin"], [i for i in row["ids"] if i and i != sub_id]) if row else (None, None)


def _highest_covers(matches: list, offers: list) -> None:
    """`highest_cover_zar` for the compare card (#1126): the highest standing cover (not declined or cancelled, the
    lists' rule in core.deals) of each earlier valuation, from `offers`, two fields of each. Not the lists' enrichment,
    which reads seven fields of every cover and looks up the agents' names (#1126 review)."""
    high: dict = {}
    for c in offers:
        price = c.get("price_zar")
        if isinstance(price, (int, float)) and price > (high.get(c["submission_id"]) or 0):
            high[c["submission_id"]] = price
    for m in matches:
        m["highest_cover_zar"] = high.get(m.get("id"))


@router.get("/admin/submissions/{sub_id}/vin-history")
async def admin_submission_vin_history(
    sub_id: str,
    current: dict = Depends(require_admin),
):
    """Return previous submissions that share this submission's VIN.

    Used by the admin cockpit to pop a side-by-side compare when the
    same car is submitted for valuation a second (or third) time —
    lets TradeAPP see if the story has changed (condition ratings,
    mileage, dealer, notes, etc.) since the last time it went through
    the desk.

    Matches are:
      • Same normalised VIN (case-insensitive, whitespace-stripped)
      • Any dealership (a resold vehicle by a different dealer is the
        most interesting case)
      • Any status EXCEPT drafts (drafts weren't formally submitted)
      • Excludes the caller's own submission (the one we're comparing
        FROM).
    """
    vin, ids = await _same_vin(sub_id)
    if ids is None:
        raise HTTPException(404, "Submission not found")
    vin = clean_vin(vin)
    if not vin or len(vin) < 5:
        return {"vin": None, "matches": []}
    if not ids:  # the usual answer: nothing more to read
        return {"vin": vin, "matches": [], "match_count": 0}

    # Case-insensitive VIN match — regex anchored, upper-case source.
    vin_regex = {"$regex": f"^{re.escape(vin)}$", "$options": "i"}
    projection = {
        "_id": 0,
        "id": 1,
        "reference": 1,
        "status": 1,
        "created_at": 1,
        "priced_at": 1,
        "price": 1,
        "price_notes": 1,
        "year": 1,
        "make_name": 1,
        "model_name": 1,
        "derivative_name": 1,
        "colour": 1,
        "mileage": 1,
        "vin": 1,
        "photos": 1,
        "mechanical_condition": 1,
        "cosmetic_condition": 1,
        "interior_condition": 1,
        "history_condition": 1,
        "unseen": 1,
        # The car page's compare card (#1126): the overall word, accident damage, TransUnion's trade value.
        "overall_condition": 1,
        "accident_damage": 1,
        "accident_damage_types": 1,
        "tu_values_trade": 1,
        "price_source": 1,
        "dealer_id": 1,
        "dealership_id": 1,
        "submitted_by_name": 1,
        "dealer_name": 1,
        "company_name": 1,
        "deal": 1,
        "notes": 1,
    }
    from core import photo_store
    from core.auth import sign_photo_grant
    matches, manifests, offers, homes = await docstore.read_together(db, [
        ("submissions", {"vin": vin_regex, "id": {"$in": ids}}), (photo_store.MEDIA, {"id": {"$in": ids}}),
        ("cover_offers", {"submission_id": {"$in": ids}, "status": {"$nin": ["declined", "cancelled"]}}),
        ("dealerships", {"id": docstore.Via(0, "dealership_id")}),
    ], projections=[projection, {"_id": 0, "id": 1, "photos": 1}, {"_id": 0, "submission_id": 1, "price_zar": 1},
                    {"_id": 0, "id": 1, "name": 1}])
    matches = docstore._sorted(matches, [("created_at", -1)])[:50]
    _highest_covers(matches, offers)
    names = {h["id"]: h["name"] for h in homes if (h.get("name") or "").strip()}
    for m in matches:  # each dealership as it is called now (core.dealerships.name_cars, in the read above)
        m["company_name"] = names.get(m.get("dealership_id")) or m.get("company_name")
    manifests = {m["id"]: m for m in manifests}

    # Hoist deal.dealer_offer_zar to top level so the frontend compare
    # card can render "Dealer Offer" without walking the deal object,
    # matching the enrichment other list endpoints do.
    for m in matches:
        if "photos" not in m:  # links to the display copies (core/photo_store, #546); a record not moved yet has its own
            m["photos"] = (photo_store._display_links(
                m["id"], manifests.get(m["id"]), lambda p: sign_photo_grant(p, current.get("_session") or {}, current),
                ("photos",), False) or {}).get("photos")
        deal = (m.get("deal") or {}) if isinstance(m.get("deal"), dict) else {}
        if m.get("dealer_offer_zar") is None and deal.get("dealer_offer_zar") is not None:
            m["dealer_offer_zar"] = deal.get("dealer_offer_zar")

    return {"vin": vin, "matches": matches, "match_count": len(matches)}


RECORDS_CAP = 100


def _text(value) -> Optional[str]:
    """A stored time as ISO text (most are text already; the TransUnion log keeps a datetime)."""
    return value.isoformat() if hasattr(value, "isoformat") else (value or None)


def _newest(rows: list, key: str) -> list:
    """Newest first, capped. Times are stored UTC; the screens show SAST."""
    floor = datetime.min.replace(tzinfo=timezone.utc)
    return sorted(rows, key=lambda r: parse_iso(r.get(key)) or floor, reverse=True)[:RECORDS_CAP]


async def _names(collection: str, ids) -> dict:
    ids = [i for i in dict.fromkeys(ids) if i]
    if not ids:
        return {}
    rows = await db[collection].find({"id": {"$in": ids}}, {"_id": 0, "id": 1, "name": 1}).to_list(len(ids))
    return {r["id"]: r.get("name") for r in rows}


async def _record_documents(sub: dict) -> list:
    """The latest stored copy of each PDF kind and audience, with how many versions are kept. Metadata only: the
    `stored` field (the PDF, or its pointer) is never read, a projection trimmed in Postgres."""
    rows = await db.stored_documents.find(
        {"submission_id": sub["id"]}, {"_id": 0, "kind": 1, "audience": 1, "version": 1, "created_at": 1, "size_bytes": 1},
    ).to_list(300)  # at most MAX_PER_CAR (80) are kept per car
    groups: dict = {}
    for r in rows:
        groups.setdefault((r.get("kind"), r.get("audience")), []).append(r)
    agents = [a[6:] for _, a in groups if isinstance(a, str) and a.startswith("agent:")]
    user_dealership = {u["id"]: u.get("dealership_id") for u in await db.users.find(
        {"id": {"$in": agents}}, {"_id": 0, "id": 1, "dealership_id": 1}).to_list(len(agents) or 1)} if agents else {}
    dealerships = await _names("dealerships", [*user_dealership.values(), sub.get("dealership_id")])
    out = []
    for (kind, audience), versions in groups.items():
        latest = max(versions, key=lambda r: r.get("version") or 0)
        base, _, edition = (kind or "").partition(":")
        if audience and audience.startswith("agent:"):
            for_name = dealerships.get(user_dealership.get(audience[6:]))
        else:
            for_name = dealerships.get(sub.get("dealership_id")) or sub.get("company_name")
        out.append({"kind": base, "edition": (edition or "standard") if base == "valuation" else (edition or None),
                    "audience": "agent" if (audience or "").startswith("agent:") else "owner", "for_name": for_name,
                    "version": latest.get("version"), "versions": len(versions), "created_at": _text(latest.get("created_at")),
                    "size_bytes": latest.get("size_bytes")})  # no seal state: stored rows don't record it
    return _newest(out, "created_at")


async def _record_charges(sub: dict) -> list:
    """Billing charges for this car. A charge row names no car, so they are found by their keys: `trust:<car>` (the
    version its reports were first ordered on: report_carry.charge_id) and
    `report:<order>` for the car's report orders and its ownership order (billing/capture.py). A repeat lookup of a
    supplier history report is keyed `report:<order>:<time>` and is not found. No amounts: prices live in Lago."""
    from billing import items
    guid = ((((sub.get("reports") or {}).get("kredo_cartrust") or {}).get("ack")) or {}).get("client_guid")
    orders = await db.report_orders.find({"submission_id": sub["id"]}, {"_id": 0, "id": 1}).to_list(200)
    keys = [f"trust:{charge_id(sub)}", *([f"report:{guid}"] if guid else []), *(f"report:{o['id']}" for o in orders if o.get("id"))]
    rows = await db["billing_charges"].find(
        {"id": {"$in": keys}}, {"_id": 0, "item": 1, "at": 1, "payer": 1}).to_list(len(keys))
    pay = lambda r: (r.get("payer") or "")  # noqa: E731
    dealerships = await _names("dealerships", [pay(r)[4:] for r in rows if pay(r).startswith("dlr-")])
    groups = await _names("dealer_groups", [pay(r)[4:] for r in rows if pay(r).startswith("grp-")])
    return _newest([{"item": items.ITEMS.get(r.get("item"), r.get("item")), "at": _text(r.get("at")),
                     "payer_name": (dealerships if pay(r).startswith("dlr-") else groups).get(pay(r)[4:])} for r in rows], "at")


async def _record_shares(sub: dict) -> list:
    """Shared links (#1092) for the car: when made, when they end, and whether they still work. A link's id is its
    secret's hash: never returned. Expired rows are deleted by the TTL, so older ones are gone; links aren't revoked or
    counted when opened."""
    rows = await db.share_links.find({"submission_id": sub["id"]}, {"_id": 0, "created_at": 1, "expires_at": 1}).sort(
        "created_at", -1).limit(RECORDS_CAP).to_list(RECORDS_CAP)  # the newest, chosen in the query before the cap
    now = datetime.now(timezone.utc)
    return _newest([{"created_at": r.get("created_at"), "expires_at": r.get("expires_at"),
                     "status": "active" if (parse_iso(r.get("expires_at")) or now) > now else "expired"} for r in rows], "created_at")


_CONTACT = re.compile(r"@|\+?\d[\d\s()-]{6,}")


def _display_name(name) -> Optional[str]:
    """A person's name for the records, or None. The lookup log falls back to the account's email when the name is blank
    (routes/market_values.py), and the records carry no contact details: such a name is dropped, old rows included."""
    name = name.strip() if isinstance(name, str) else ""
    return name if name and not _CONTACT.search(name) else None


def _lookup_result(r: dict) -> str:
    """found: a trade or retail value. no_match: TransUnion confirmed it found no car (MSG039). no_price: anything else
    without a value, such as a recognised car (a code, perhaps a list price) with no trade or retail value yet."""
    if r.get("trade") is not None or r.get("retail") is not None:
        return "found"
    return "no_match" if str(r.get("result_code") or "").upper() == "MSG039" else "no_price"


def _found_by(known: bool, mm_used) -> Optional[str]:
    """How a lookup asked TransUnion: by the car's M&M code, by the VIN, or None when the row doesn't say (#1182)."""
    return ("mm_code" if mm_used else "vin") if known else None


async def _record_tu_lookups(sub: dict) -> list:
    """TransUnion lookups for the car: the logged ones for its VIN and the quote it was valued at (`tu_lookup_log`), the
    car's own last answer (`tu_values_attempt`, or for a car valued before that was kept, its valuation's lookup time)
    and its last failure (`tu_values_failure`). Only the last lookup made from the car itself is kept, so earlier ones
    are not listed. `by` is `mm_code` or `vin` only when the row records the code it was asked by (`mm_used`, from #1122:
    null means by the VIN); a row from before that, or a failure from before #1182, has `by` null: unknown, never
    assumed to be the VIN (#1182). The valuation's own row, added when its lookup isn't otherwise listed, takes the way
    the car records for that valuation (`tu_values_found_by`), when it records one (#1184)."""
    vin = clean_vin(sub.get("vin"))
    match = [{"vin": vin}] if vin else []
    if sub.get("tu_quote_id"):
        match.append({"id": str(sub["tu_quote_id"])[:64]})
    logged = await db.tu_lookup_log.find(
        {"$or": match}, {"_id": 0, "id": 1, "timestamp": 1, "fetched_at": 1, "mm_used": 1, "trade": 1, "retail": 1,
                         "mm_code": 1, "result_code": 1, "user_name": 1},
    ).sort("timestamp", -1).limit(RECORDS_CAP).to_list(RECORDS_CAP) if match else []
    # A logged lookup's two times, as moments: the car copies a quote's `timestamp` to tu_values_fetched_at
    # (services/tu_valuation.py) a few ms after its `fetched_at`, so both forms identify it.
    seen = {parse_iso(_text(r.get(k))) for r in logged for k in ("fetched_at", "timestamp")} - {None}
    attempt = sub.get("tu_values_attempt") or {}
    rows = [{"at": _text(r.get("timestamp") or r.get("fetched_at")), "known": "mm_used" in r, "mm_used": r.get("mm_used"),
             "trade": r.get("trade"),
             "retail": r.get("retail"), "mm_code": r.get("mm_code"), "result_code": r.get("result_code"),
             "who": _display_name(r.get("user_name"))} for r in logged]
    quote_listed = bool(sub.get("tu_quote_id")) and str(sub["tu_quote_id"])[:64] in {r.get("id") for r in logged}
    if attempt.get("at") and parse_iso(attempt["at"]) not in seen:
        rows.append({"at": attempt["at"], "known": "mm_used" in attempt, "mm_used": attempt.get("mm_used"),
                     "trade": attempt.get("trade"),
                     "retail": attempt.get("retail"), "mm_code": attempt.get("mm_code"),
                     "result_code": attempt.get("result_code"), "who": None})
    elif (not attempt.get("at") and sub.get("tu_values_fetched_at") and not quote_listed
          and parse_iso(_text(sub["tu_values_fetched_at"])) not in seen):
        # A car valued before answers were kept (`tu_values_attempt`, #553), whose lookup isn't in the log, still has
        # its valuation's lookup on record.
        way = sub.get("tu_values_found_by")  # how this valuation was found, kept with it from #1122
        rows.append({"at": _text(sub["tu_values_fetched_at"]), "known": False, "mm_used": None,
                     "way": way if way in ("mm_code", "vin") else None,
                     "trade": sub.get("tu_values_trade"),
                     "retail": sub.get("tu_values_retail"), "mm_code": sub.get("tu_values_mm_code"),
                     "result_code": None, "who": None})
    out = [{"at": r["at"], "by": r.get("way") or _found_by(r["known"], r["mm_used"]), "mm_used": r["mm_used"] or None,
            "result": _lookup_result(r), "mm_code": r["mm_code"], "trade_zar": r["trade"], "retail_zar": r["retail"],
            "who": r["who"]}
           for r in rows]
    failure = sub.get("tu_values_failure") or {}
    if failure.get("at"):
        out.append({"at": failure["at"], "by": _found_by("mm_used" in failure, failure.get("mm_used")),
                    "mm_used": failure.get("mm_used") or None, "result": "error", "mm_code": None, "trade_zar": None,
                    "retail_zar": None,
                    "who": None})
    return _newest(out, "at")


@router.get("/admin/submissions/{sub_id}/records")
async def admin_submission_records(sub_id: str, current: dict = Depends(require_admin)):
    """What was made and spent for a car, for the admin car page's Documents tab and TransUnion lookups (#1126): the
    stored Trust Report copies, billing charges, shared links and TransUnion lookups, each newest first, at most 100.
    Metadata only: never a PDF, a link's secret, an ID number or a contact detail. One small read of the car
    and one small read of each source; nothing is fetched from a supplier."""
    sub = await db.submissions.find_one({"id": sub_id}, {
        "_id": 0, "id": 1, "vin": 1, "company_name": 1, "tu_quote_id": 1, "tu_values_attempt": 1, "tu_values_failure": 1,
        "tu_values_fetched_at": 1, "tu_values_trade": 1, "tu_values_retail": 1, "tu_values_mm_code": 1,
        "tu_values_found_by": 1, "reports.kredo_cartrust.ack.client_guid": 1, "report_car_id": 1})
    if not sub:
        raise HTTPException(404, "Submission not found")

    async def made():
        return await _record_documents(sub), await _record_charges(sub)

    async def asked():
        return await _record_shares(sub), await _record_tu_lookups(sub)
    (documents, charges), (shares, tu_lookups) = await read_pair(db, made, asked)
    return {"documents": documents, "charges": charges, "shares": shares, "tu_lookups": tu_lookups}
