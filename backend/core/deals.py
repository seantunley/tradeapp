"""Deal tracking: submission buckets, expiring stale deal outcomes, cover counts on lists."""
from __future__ import annotations

import json
import logging
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import HTTPException

from core.config import ARCHIVE_AFTER_DAYS, COVER_FEED_DAYS, MAX_FEED_DAYS


def _bad_date(sub: dict, value) -> None:
    """A stored date that can't be read is treated as "priced" so the list still shows the car; say so (#289), once
    an hour per submission, so the bad record can be found and fixed instead of staying hidden."""
    from core.util import warn_once
    warn_once(logging.getLogger(__name__), f"deals.date:{sub.get('id')}",
              "Submission %s has a date that can't be read (%r); treated as priced, never archived", sub.get("id"), str(value)[:40])
import docstore
from docstore.query import derived_digest
from core.db import db
from core.cover_versions import cover_time, latest_revision


# The no-deal reason for a car that should never have been loaded (owner, 30 December 2026, #1616). The car keeps its
# record and shows as No deal in the lists, but no figure of its dealership counts it.
LOADED_BY_MISTAKE = "Loaded by mistake"
COUNTED = {"deal.no_deal_reason": {"$ne": LOADED_BY_MISTAKE}}


def counted_sql(deal: str = "deal") -> str:
    """COUNTED in SQL, for a car's `deal` as jsonb."""
    return f"({deal}->>'no_deal_reason' IS DISTINCT FROM '{LOADED_BY_MISTAKE}')"


def _made(sub: dict) -> Optional[datetime]:
    try:
        made = datetime.fromisoformat(sub.get("created_at") or sub.get("submitted_at"))
    except (TypeError, ValueError):
        return None
    return made if made.tzinfo else made.replace(tzinfo=timezone.utc)


def open_until(sub: dict) -> Optional[str]:
    """When the car archives: its valuation stops holding (ARCHIVE_AFTER_DAYS from submission, as compute_bucket
    below). Shown as "Valuation valid N more days" (#211)."""
    made = _made(sub)
    if not made:
        return None
    normal = made + timedelta(days=ARCHIVE_AFTER_DAYS)
    return _through_feed(sub, normal).isoformat()


def feed_days(sub: dict) -> int:
    """How many days the car stays in the live feed: its dealer's choice when loading it (#1063), else the default."""
    days = sub.get("feed_days")
    return days if type(days) is int and 1 <= days <= MAX_FEED_DAYS else COVER_FEED_DAYS


def _through_feed(sub, normal):
    relisted = cover_time(sub.get("cover_relisted_at"))
    return max(normal, relisted + timedelta(days=feed_days(sub))) if relisted else normal


def feed_until(sub: dict) -> Optional[str]:
    """A confirmed condition change with standing covers restarts the feed without redating the car."""
    made = cover_time(sub.get("cover_relisted_at")) or _made(sub)
    return (made + timedelta(days=feed_days(sub))).isoformat() if made else None


def deal_open(sub: dict) -> bool:
    """A car whose deal is still open: awaiting or holding a valuation, not withdrawn for an edit, not archived, no
    outcome recorded, no re-submit under way (#231). Its owner may still decline or sell to the covers it has (#454).
    A car that isn't there (None, or a read that found nothing) is not open."""
    if not sub or not sub.get("id") or sub.get("resubmit_in_progress"):
        return False
    return ((sub.get("status") or "pending") in ("pending", "priced") and compute_bucket(sub) not in ("archived", "retracted")
            and (sub.get("deal") or {}).get("done") is None)


def open_for_cover(sub: dict) -> bool:
    """A car taking new covers and re-prices: its deal is open and it is still in the live feed (#454). A car with no
    readable submission date is not (fail closed). Read it under the car's cover lock before writing a cover."""
    if not deal_open(sub):
        return False
    until = feed_until(sub)
    return until is not None and datetime.now(timezone.utc) < datetime.fromisoformat(until)


def compute_bucket(sub: dict) -> str:
    """Return 'incoming', 'priced', 'archived' or 'retracted' based on
    status + created_at age.

    - retracted == True (Edit & Re-submit) → 'retracted' (still visible
      in History with a badge, but excluded from active workflows and
      Deal Outcomes).
    - status == 'pending'  → 'incoming'
    - status == 'priced' and created_at within ARCHIVE_AFTER_DAYS → 'priced'
    - status == 'priced' and created_at older than ARCHIVE_AFTER_DAYS → 'archived'
    - status == 'declined' — decisioned (no offer). Grouped into the 'priced'
      bucket so it lives with other decisioned cars, and archives after the
      same window using created_at as the reference so timing is consistent
      across the whole submission lifecycle.
    """
    if sub.get("retracted") is True:
        return "retracted"
    status = sub.get("status") or "pending"
    if status not in ("priced", "declined"):
        return "incoming"
    until = archives_at(sub)
    return "archived" if until is not None and datetime.now(timezone.utc) > until else "priced"


def archives_at(sub: dict) -> Optional[datetime]:
    """When a priced or declined car archives: ARCHIVE_AFTER_DAYS after it was loaded. None when it never does (any
    other status, or no date that can be read). The one archive rule: compute_bucket and the stored list_until use it.

    Anchor everything to created_at (raw submission date). Fall back to priced_at / declined_at only if the record is
    missing created_at (very old records from before the field existed)."""
    status = sub.get("status") or "pending"
    if status not in ("priced", "declined"):
        return None
    anchor_raw = sub.get("created_at") or sub.get("submitted_at") or sub.get(
        "declined_at" if status == "declined" else "priced_at")
    if not anchor_raw:
        return None
    try:
        if isinstance(anchor_raw, str) and "\x00" in anchor_raw:  # Python would read "…+00:00\x00" as the date
            raise ValueError("a NUL in the date")
        anchor = datetime.fromisoformat(anchor_raw)
        if anchor.tzinfo is None:
            anchor = anchor.replace(tzinfo=timezone.utc)
    except Exception:  # silent-ok: said by _bad_date on the line below, once an hour per submission
        _bad_date(sub, anchor_raw)
        return None
    try:
        return _through_feed(sub, anchor + timedelta(days=ARCHIVE_AFTER_DAYS))
    except OverflowError:  # a date at the end of the calendar: never older than the window
        return None



# #556: when a car leaves its dealership's live lists (My submissions), stored on the car, so the list filters in
# Postgres and archived cars aren't read at all. A time, not a yes/no, so it never goes stale as days pass: a car is
# listed while its time is from now on. Worked out from the car alone by the same rule as compute_bucket.
# It is only used while it is still right, checked by the read itself, row by row (docstore's `$derived`):
# - every write through docstore works it out (docstore.derive, below);
# - it ends in a digest of the fields it depends on (docstore.query.derived_digest), so a write by anything else (an
#   older release during a deploy or after a rollback, plain SQL, a replica session) that changes them leaves a value
#   that no longer matches: it counts as unknown;
# - it starts with the rule (LIST_RULE, with ARCHIVE_AFTER_DAYS): a value from another rule or setting is unknown.
# An unknown value means the car is judged by its dates, exactly as before #556, and the backfill works it out again.
# Format: "<rule>|<UTC time with microseconds>#<digest>", so this rule's values compare in time order.
LIST_UNTIL = "list_until"
LIST_DEPENDS = ("status", "retracted", "created_at", "submitted_at", "priced_at", "declined_at", "cover_relisted_at",
                "feed_days")
LIST_RULE = f"r3.{ARCHIVE_AFTER_DAYS}.{COVER_FEED_DAYS}|"  # r3: the feed window is the car's own (#1063)
_RULE_END = LIST_RULE[:-1] + "}"  # the first text after every value of this rule ("}" follows "|")
LIST_NEVER = "9999-12-31T23:59:59.999999+00:00"   # doesn't archive (incoming, or no readable date)
LIST_GONE = "0000-01-01T00:00:00.000000+00:00"    # retracted (Edit & Re-submit): never listed


def iso_us(at: datetime) -> str:
    return at.astimezone(timezone.utc).isoformat(timespec="microseconds")


def list_until(sub: dict) -> str:
    if sub.get("retracted") is True:
        at = LIST_GONE
    else:
        until = archives_at(sub)
        try:
            at = LIST_NEVER if until is None else iso_us(until)
        except OverflowError:
            at = LIST_NEVER
    return f"{LIST_RULE}{at}#{derived_digest(sub, LIST_DEPENDS)}"


def _fresh(fresh: bool) -> dict:
    return {"$derived": {"field": LIST_UNTIL, "depends": LIST_DEPENDS, "fresh": fresh}}


def _unknown() -> list:
    """The clauses for a value that can't be used: none, left behind by another writer, or from another rule."""
    return [_fresh(False), {LIST_UNTIL: {"$lt": LIST_RULE}}, {LIST_UNTIL: {"$gte": _RULE_END}}]


def listed_now() -> dict:
    """The filter for cars that may be listed now: a value that is fresh, of this rule and from now on, or an unknown
    one (judged by dates). Every clause narrows in SQL."""
    return {"$or": [{**_fresh(True), LIST_UNTIL: {"$gte": LIST_RULE + iso_us(datetime.now(timezone.utc)),
                                                  "$lt": _RULE_END}},
                    *_unknown()]}


def _by_days(clause) -> list:
    """`clause(cutoff)` for every number of days a car can have (feed_days), each with its own cutoff: that many days
    ago. Worked out from the car's own fields as they are now, never from a stored end, so a car written by another
    release or not yet backfilled is judged like any other (#1063 review)."""
    now = datetime.now(timezone.utc)
    def on(days):  # noqa: E306
        return clause((now - timedelta(days=days)).isoformat())
    chosen = [d for d in range(1, MAX_FEED_DAYS + 1) if d != COVER_FEED_DAYS]
    return [{"feed_days": {"$nin": chosen}, **on(COVER_FEED_DAYS)},
            # $ne first: one test settles the default, which most cars have, instead of one per number
            {"feed_days": {"$ne": COVER_FEED_DAYS, "$gte": 1}, "$or": [{"feed_days": d, **on(d)} for d in chosen]}]


def in_feed_now() -> dict:
    """feed_until as a filter: the cars whose own days in the live feed aren't over."""
    def after(cutoff):
        return {"$or": [{"cover_relisted_at": {"$gt": cutoff}}, {"created_at": {"$gt": cutoff}},
                        {"created_at": None, "submitted_at": {"$gt": cutoff}}]}
    longest = (datetime.now(timezone.utc) - timedelta(days=MAX_FEED_DAYS)).isoformat()
    return {"$and": [after(longest), {"$or": _by_days(after)}]}  # the first test spares older cars the rest


def _derive_list_until(doc: dict) -> dict:
    return {LIST_UNTIL: list_until(doc)}


async def backfill_list_until(batch: int = 200) -> int:
    """Work out list_until for the cars whose value can't be used (written before #556, left behind by another writer,
    or from another rule or setting), `batch` at a time, each through docstore's locked update (which works it out
    from the car as it is then), so no statement or lock runs long. Safe to re-run, to stop at any point and to run
    beside writes and other instances: until a car's value can be used, My submissions judges it by its dates.
    Returns the cars set."""
    import docstore
    if docstore.DERIVED.get("submissions") is not _derive_list_until:
        raise RuntimeError("list_until isn't worked out on writes here: nothing backfilled")
    unknown = {"$or": _unknown()}
    done, seen = 0, set()
    while True:
        rows = await db.submissions.find(unknown, {"_id": 1}).limit(batch).to_list(batch)
        fresh = [r["_id"] for r in rows if str(r["_id"]) not in seen]
        if not fresh:  # none left, or only cars whose value can't be set (never loops)
            return done
        for key in fresh:
            seen.add(str(key))
            res = await db.submissions.update_one({"_id": key, **unknown},
                                                  {"$set": {LIST_UNTIL: None}})  # the write works the value out
            done += res.modified_count


async def auto_expire_pending_deal_outcomes(scope_query: Optional[dict] = None, *, strict: bool = False) -> int:
    """Retroactively mark expired priced submissions as `no_deal`.

    Any submission that is:
      • status == 'priced'
      • created more than ARCHIVE_AFTER_DAYS ago
      • has no dealer-recorded outcome yet (deal missing or deal.done is null)
    …gets `deal.done = false` written by "System (expired)". The dealer
    can still override the outcome later from the vehicle detail screen.

    The sweep is idempotent (WHERE deal.done ∈ {null, missing}). A daily
    job runs it for every car (`start`, #1499). The Deal Outcomes
    stats/list endpoints also run it for their own cars, so their figures
    are right between two passes.

    `strict` (the job): a failure is raised, after the other cars, so
    Operations shows it. A page is never refused for it.

    `scope_query` lets callers restrict the sweep to a particular
    dealership (dealer scope) — matches whatever WHERE the caller
    already applies to the listing query.

    Returns the number of submissions updated (mainly for logging /
    testing).
    """
    cutoff_iso = (
        datetime.now(timezone.utc) - timedelta(days=ARCHIVE_AFTER_DAYS)
    ).isoformat()
    now_iso = datetime.now(timezone.utc).isoformat()

    query: dict = {
        "status": "priced",
        "created_at": {"$lt": cutoff_iso},
        # A relisted car waits for its own days in the feed.
        "$and": [{"$or": [{"cover_relisted_at": None}, *_by_days(lambda cutoff: {"cover_relisted_at": {"$lt": cutoff}})]}],
        # Skip retracted (Edit & Re-submit) originals — their `-vN`
        # replacement is what carries the outcome now.
        "retracted": {"$ne": True},
        # deal.done is null OR the deal object doesn't exist yet
        "$or": [
            {"deal": {"$exists": False}},
            {"deal.done": None},
            {"deal.done": {"$exists": False}},
        ],
    }
    if scope_query:
        # AND the caller's scope with ours as two separate conditions. The previous version merged
        # them with dict.update(), so a caller "$and" (every dealer request) overwrote our
        # "deal.done is null" condition and the sweep reset recorded deals (Done/Sold, prices) to
        # "No Deal" on every dealer stats load.
        query = {"$and": [query, scope_query]}

    update = {
        "$set": {
            "deal.done": False,
            "deal.auto_expired": True,
            "deal.expired_at": now_iso,
            "deal.updated_at": now_iso,
            "deal.updated_by_name": "System (expired)",
            # Clear any partial sale fields so the row renders as a clean
            # "No Deal". The purchase price is the dealer's buy-in and stays.
            "deal.sold": None,
            "deal.recon_cost_zar": None,
            "deal.sale_price_zar": None,
        }
    }
    try:
        ids = await _unanswered(scope_query or {}, cutoff_iso)
        if ids:
            ids = [s["id"] for s in await db.submissions.find({"$and": [{"id": {"$in": ids}}, query]},
                                                              {"_id": 0, "id": 1}).to_list(None)]
        if ids:
            import docstore
            await docstore.prepare(db, ["submissions", "cover_offers", "outside_sales"])
    except Exception as e:  # pragma: no cover — defensive; sweep is non-fatal
        if strict:
            raise
        logging.warning("auto_expire_pending_deal_outcomes failed: %s", e)
        return 0
    n = failed = 0
    import governance
    with governance.system_actor("outcome-expiry", in_request=True):  # nobody's doing, whoever opened the screen (#1499)
        for sub_id in ids:
            try:
                n += await _expire_one(sub_id, query, update)
            except Exception as e:  # this car is left as it was (rolled back) for the next sweep; the others go on
                failed += 1
                logging.warning("auto_expire_pending_deal_outcomes: %s not swept: %s", sub_id, e)
    if n:
        logging.info("auto_expire_pending_deal_outcomes: swept %s submission(s)", n)
    if failed and strict:
        raise RuntimeError(f"{failed} of {len(ids)} cars could not be closed")
    return n


def start(background: set) -> None:
    """Every car whose time is over is closed once a day, whether or not anybody opens a screen (#1499)."""
    from core import job_loop

    async def once():
        await auto_expire_pending_deal_outcomes({"status": "priced"}, strict=True)
    job_loop.start("outcome_expiry", 86400, once, background, logging.getLogger(__name__))


async def _unanswered(scope: dict, cutoff_iso: str) -> list[str]:
    """The cars in `scope` that may have expired: priced, old enough and without an outcome. Judged in Postgres on the
    light copy, each car unpacked once, so the answered cars, which only grow, are never sent here (#1444). The full
    question is asked of these cars alone."""
    cars = db.submissions
    pool = await cars._conn_pool()
    where = cars._where()
    mine = cars._filter_sql(where, scope)  # never narrower than the scope: what SQL can't judge is left to the full question
    where.args.append(cutoff_iso)
    async with docstore._acquire(pool) as conn:
        rows = await conn.fetch(f"""
            SELECT doc->>'id' AS id FROM (SELECT doc || '{{}}'::jsonb AS doc FROM {cars._light_tbl}
                                           WHERE {mine or "true"} OFFSET 0) cars
             WHERE doc->>'status' = 'priced' AND (doc->>'created_at') COLLATE "C" < ${len(where.args)}
               AND coalesce(doc #> '{{deal,done}}' NOT IN ('true', 'false'), true)""", *where.args)
    return [r["id"] for r in rows if r["id"]]


async def _expire_one(sub_id: str, query: dict, update: dict) -> int:
    """One car, under its cover lock in one transaction (#455 re-review): eligibility is checked again after the lock
    (an outcome a manager recorded meanwhile wins), then the no deal is written and the car's covers close, both or
    neither, as a recorded no deal closes them (#454 review). 1 when this car was swept."""
    import docstore
    from core import outside_sales
    from routes.submission_edits import OPEN_COVER, cover_state_lock
    async with docstore.transaction(db):
        await docstore.lock(cover_state_lock(sub_id))
        res = await db.submissions.update_one({"$and": [{"id": sub_id}, query]}, update)
        if not res.modified_count:
            return 0
        await db.cover_offers.update_many({"submission_id": sub_id, "status": {"$in": OPEN_COVER}},
                                          {"$set": {"status": "closed", "closed_reason": "outcome"}})
        await outside_sales.end_cover_requests(sub_id, None)
        return 1


def _cover_event_at(cover: dict) -> str | None:
    """When this cover last changed. A decline has its own time: updated_at stays the price's version (#442)."""
    return ((cover.get("declined_at") if cover.get("status") == "declined" else None)
            or cover.get("updated_at") or cover.get("created_at"))


def _cover_activity(last: dict, total: int) -> str:
    """Describe only the latest event. A later renewal must never reuse an earlier price change."""
    if last.get("status") == "declined":
        return "declined"
    if last.get("status", "active") != "active":
        return "updated"
    placed = cover_time(last.get("created_at"))
    updated = cover_time(last.get("updated_at") or last.get("created_at"))
    if placed and placed == updated:
        return "first" if total == 1 else "new"
    revision, uncertain = latest_revision(last)
    if (revision and not uncertain and cover_time(revision["at"]) == updated
            and revision["to_zar"] == last.get("price_zar")):
        return "raised" if revision["to_zar"] > revision["from_zar"] else "lowered"
    return "updated"


async def _dashboard_cover_totals(ids: list[str]) -> dict | None:
    """Group only the already scoped owner's cars. None asks for the lossless document path."""
    if not all(isinstance(sid, str) and "\x00" not in sid for sid in ids):
        return None
    offers = db.cover_offers
    pool = await offers._conn_pool()
    w = offers._where()
    match = w.string_in("submission_id", ids)
    whole = docstore._read_whole_sql(offers._flags_tbl, w.args)
    # Counts and the best amount come from one snapshot. No winner, price history
    # or agent is needed. Check exceptional rows before trusting any group.
    sql = f"""
        SELECT doc->>'submission_id' AS car, count(*) AS total,
               count(*) FILTER (WHERE active) AS opened,
               (max(CASE WHEN active AND jsonb_typeof(doc->'price_zar') = 'number'
                         THEN (doc->>'price_zar')::numeric END))::text AS best,
               bool_or(({whole}) OR jsonb_typeof(doc->'submission_id') <> 'string'
                       OR jsonb_typeof(doc->'status') NOT IN ('string','null')
                       OR (active AND jsonb_typeof(doc->'price_zar') IS DISTINCT FROM 'number')) AS recheck
          FROM (SELECT *, coalesce(nullif(doc->>'status', ''), 'active') = 'active' AS active
                  FROM {offers._tbl} WHERE {match}) eligible
         GROUP BY 1
    """
    async with docstore._acquire(pool) as conn:
        rows = await conn.fetch(sql, *w.args)
    if any(r["recheck"] for r in rows):
        return None
    return {r["car"]: (r["total"], r["opened"], json.loads(r["best"]) if r["best"] is not None else None)
            for r in rows}


def cover_reads(ids: list, *, activity: bool = False, dashboard: bool = False, at: int = 0) -> tuple[list, list]:
    """(reads, projections) for docstore.read_together: every cover on these cars and, but for the dashboard, who gave
    them. `at`: where the covers stand among the caller's reads."""
    fields = {"_id": 0, "submission_id": 1, "price_zar": 1, "status": 1}
    covers = ("cover_offers", {"submission_id": {"$in": ids}})
    if dashboard:
        return [covers], [fields]
    fields.update(id=1, agent_user_id=1, updated_at=1, created_at=1)
    if activity:
        fields.update(last_price_change=1, declined_at=1)
    return ([covers, ("users", {"id": docstore.Via(at, "agent_user_id")})],
            [fields, {"_id": 0, "id": 1, "dealer_info": 1}])


async def _enrich_submissions_with_covers(subs: list, *, activity: bool = False, dashboard: bool = False,
                                          found: Optional[list | dict] = None) -> None:
    """Attach `highest_cover_zar` + `cover_count` to each submission in place. `found`: what cover_reads' reads gave
    (for the dashboard, the cover totals), for a caller that has made them.

    Runs a single aggregation over the `cover_offers` collection so listing
    N submissions costs O(1) extra queries instead of O(N). Used by
    `/submissions/my`, `/admin/submissions` and `/history` so that the list
    UI can render the three-offer summary (TradeAPP Offer · Highest Cover ·
    Dealer/My Offer) without a follow-up round-trip per row.
    """
    if not subs:
        return
    ids = [s.get("id") for s in subs if s.get("id")]
    if not ids:
        return
    if dashboard:
        totals = found if found is not None else await _dashboard_cover_totals(ids)
        if totals is not None:
            for s in subs:
                s["cover_count"], s["open_cover_count"], s["top_cover_zar"] = totals.get(s.get("id"), (0, 0, None))
                s["feed_until"] = feed_until(s)
                s["can_place_cover"] = open_for_cover(s)
            return
    # One read of every cover on these cars (no cap), so every figure below comes from the same rows (#236):
    #   highest_cover_zar / cover_count / highest_cover_id / highest_cover_by: all covers, as the lists always showed;
    #   top_cover_*: the cover a sale can go to now, active, highest price first, then the earliest placed, then id,
    #     so the pick is stable; open_cover_count counts those (covers have no timer, #454);
    #   deal_buyer_name: who a recorded sale went to.
    if found is None:
        reads, fields = cover_reads(ids, activity=activity, dashboard=dashboard)
        found = await docstore.read_together(db, reads, projections=fields)
    rows = found[0]
    order = lambda c: (-(c.get("price_zar") or 0), c.get("updated_at") or c.get("created_at") or "", c.get("id") or "")  # noqa: E731
    by_sub: dict[str, list] = {}
    for c in rows:
        by_sub.setdefault(c["submission_id"], []).append(c)
    names = {}
    for u in [] if dashboard else found[1]:
        info = u.get("dealer_info") or {}
        names[u["id"]] = f"{info.get('first_name') or ''} {info.get('last_name') or ''}".strip() or None
    for s in subs:
        covers = by_sub.get(s.get("id"), [])
        if not dashboard:
            covers.sort(key=order)
        open_ = [c for c in covers if (c.get("status") or "active") == "active"]
        s["cover_count"] = len(covers)
        s["open_cover_count"] = len(open_)
        s["feed_until"] = feed_until(s)
        s["can_place_cover"] = open_for_cover(s)
        if dashboard:
            # Follow-ups use only the amount. No agent identity or tie-break fields are needed.
            top = min(open_, key=order, default=None)
            s["top_cover_zar"] = top.get("price_zar") if top else None
            continue
        standing = [c for c in covers if c.get("status") not in ("declined", "cancelled")]
        high, top = (standing or [None])[0], (open_ or [None])[0]
        s["highest_cover_zar"] = high.get("price_zar") if high else None
        s["highest_cover_id"] = high.get("id") if high else None
        s["highest_cover_by"] = names.get(high.get("agent_user_id")) if high else None
        s["top_cover_id"] = top.get("id") if top else None
        s["top_cover_zar"] = top.get("price_zar") if top else None
        s["top_cover_by"] = names.get(top.get("agent_user_id")) if top else None
        s["top_cover_version"] = (top.get("updated_at") or top.get("created_at")) if top else None  # confirmed at sale (#231)
        bought = ((s.get("deal") or {}).get("buyer") or {}).get("cover_id")
        won = next((c for c in covers if c.get("id") == bought), None) if bought else None
        s["deal_buyer_name"] = names.get(won.get("agent_user_id")) if won else None
        # Get cover's "Current covers" (#211 step 7): the last cover placed, and when the car leaves the live feed.
        if activity:
            # Offset-bearing timestamps compare by instant, including legacy UTC entries.
            last = max(covers, key=lambda c: cover_time(_cover_event_at(c))
                       or datetime.min.replace(tzinfo=timezone.utc), default=None)
        else:
            last = max(covers, key=lambda c: c.get("updated_at") or c.get("created_at") or "", default=None)
        s["last_cover_at"] = _cover_event_at(last) if last else None  # the decline's time only with `activity`
        if activity:
            s["last_cover_activity"] = _cover_activity(last, len(covers)) if last else None
        s["last_cover_by"] = names.get(last.get("agent_user_id")) if last else None
        s["last_cover_zar"] = last.get("price_zar") if last else None
        # Hoist the nested deal.dealer_offer_zar (a.k.a. "My Offer" on
        # the dealer side, "Dealer Offer" on the admin side) up to the
        # top level so list-card renderers don't need to walk the deal
        # object. Same for the offer timestamp. Non-destructive — never
        # overwrites a value already present at the top level.
        deal = s.get("deal") or {}
        if s.get("dealer_offer_zar") is None and deal.get("dealer_offer_zar") is not None:
            s["dealer_offer_zar"] = deal.get("dealer_offer_zar")
        if s.get("dealer_offer_at") is None and deal.get("dealer_offer_at") is not None:
            s["dealer_offer_at"] = deal.get("dealer_offer_at")


def _sanitise_deal_int(value, field: str) -> Optional[int]:
    """Coerce a client-supplied price / cost input into a non-negative int
    ZAR value. Accepts int, float or numeric strings; strips whitespace,
    commas, spaces and a leading `R`. Returns None when the value is
    None/empty. Raises HTTPException on invalid values so the client sees
    a proper 400."""
    if value is None:
        return None
    if isinstance(value, bool):
        raise HTTPException(400, f"{field} must be a number")
    if isinstance(value, str):
        s = value.strip().replace(",", "").replace(" ", "")
        if s.upper().startswith("R"):
            s = s[1:]
        if s == "":
            return None
        try:
            value = float(s)
        except ValueError:
            raise HTTPException(400, f"{field} must be a number")
    if isinstance(value, (int, float)):
        f = float(value)
        if f != f or f in (float("inf"), float("-inf")) or f > 1e12:  # NaN/infinity crashed int() with a 500
            raise HTTPException(400, f"{field} must be a number")
        n = int(round(f))
        if n < 0:
            raise HTTPException(400, f"{field} must be zero or greater")
        return n
    raise HTTPException(400, f"{field} must be a number")


# Every write of a car through docstore works out its list_until (#556).
docstore.derive("submissions", _derive_list_until)
