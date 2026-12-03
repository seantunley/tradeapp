"""Deal tracking: submission buckets, expiring stale deal outcomes, cover counts on lists, and deal profit."""
from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import HTTPException

from core.config import ARCHIVE_AFTER_DAYS
from core.db import db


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
    # Anchor everything to created_at (raw submission date). Fall back
    # to priced_at / declined_at only if the record is missing created_at
    # (very old records from before the field existed).
    anchor_raw = sub.get("created_at") or sub.get("submitted_at")
    if status == "declined":
        anchor_raw = anchor_raw or sub.get("declined_at")
        if not anchor_raw:
            return "priced"
        try:
            anchor = datetime.fromisoformat(anchor_raw)
            if anchor.tzinfo is None:
                anchor = anchor.replace(tzinfo=timezone.utc)
        except Exception:
            return "priced"
        if datetime.now(timezone.utc) - anchor > timedelta(days=ARCHIVE_AFTER_DAYS):
            return "archived"
        return "priced"
    if status != "priced":
        return "incoming"
    anchor_raw = anchor_raw or sub.get("priced_at")
    if not anchor_raw:
        return "priced"
    try:
        anchor = datetime.fromisoformat(anchor_raw)
        if anchor.tzinfo is None:
            anchor = anchor.replace(tzinfo=timezone.utc)
    except Exception:
        return "priced"
    age = datetime.now(timezone.utc) - anchor
    if age > timedelta(days=ARCHIVE_AFTER_DAYS):
        return "archived"
    return "priced"


async def auto_expire_pending_deal_outcomes(scope_query: Optional[dict] = None) -> int:
    """Retroactively mark expired priced submissions as `no_deal`.

    Any submission that is:
      • status == 'priced'
      • created more than ARCHIVE_AFTER_DAYS ago
      • has no dealer-recorded outcome yet (deal missing or deal.done is null)
    …gets `deal.done = false` written by "System (expired)". The dealer
    can still override the outcome later from the vehicle detail screen.

    The sweep is idempotent (WHERE deal.done ∈ {null, missing}) and
    executes on the read-path of the Deal Outcomes stats/list endpoints,
    so no cron / background worker is required.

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
            # Clear any partial capture fields so the row renders as a
            # clean "No Deal" and profit math short-circuits to 0.
            "deal.purchase_price_zar": None,
            "deal.sold": None,
            "deal.recon_cost_zar": None,
            "deal.sale_price_zar": None,
        }
    }
    try:
        result = await db.submissions.update_many(query, update)
        n = getattr(result, "modified_count", 0) or 0
        if n:
            logging.info("auto_expire_pending_deal_outcomes: swept %s submission(s)", n)
        return n
    except Exception as e:  # pragma: no cover — defensive; sweep is non-fatal
        logging.warning("auto_expire_pending_deal_outcomes failed: %s", e)
        return 0


async def _enrich_submissions_with_covers(subs: list) -> None:
    """Attach `highest_cover_zar` + `cover_count` to each submission in place.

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
    # One read of the covers (price and who placed them), then the top cover's dealer name in one more: the
    # submissions board (#193) shows "Top cover: {name}" and its quick Deal done accepts that cover by id.
    covers = await db.cover_offers.find({"submission_id": {"$in": ids}},
                                        {"_id": 0, "id": 1, "submission_id": 1, "price_zar": 1, "agent_user_id": 1}).to_list(None)
    agg_map: dict[str, dict] = {}
    for c in covers:
        info = agg_map.setdefault(c["submission_id"], {"cover_count": 0, "top": None})
        info["cover_count"] += 1
        if isinstance(c.get("price_zar"), (int, float)) and (info["top"] is None or c["price_zar"] > info["top"]["price_zar"]):
            info["top"] = c
    agent_ids = list({i["top"]["agent_user_id"] for i in agg_map.values() if i["top"] and i["top"].get("agent_user_id")})
    names: dict[str, str] = {}
    if agent_ids:
        async for u in db.users.find({"id": {"$in": agent_ids}}, {"_id": 0, "id": 1, "dealer_info": 1}):
            d = u.get("dealer_info") or {}
            names[u["id"]] = f"{d.get('first_name') or ''} {d.get('last_name') or ''}".strip()
    for s in subs:
        info = agg_map.get(s.get("id"))
        top = info["top"] if info else None
        s["highest_cover_zar"] = top["price_zar"] if top else None
        s["cover_count"] = info["cover_count"] if info else 0
        s["top_cover_id"] = top["id"] if top else None
        s["top_cover_name"] = (names.get(top.get("agent_user_id")) or None) if top else None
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


def _compute_deal_profit(deal: dict) -> dict:
    """Given a `deal` doc, return the derived P&L block used by both the
    API response and the PDF renderer. Values are None if we don't have
    enough info yet to compute them."""
    dealer_offer = deal.get("dealer_offer_zar")
    purchase = deal.get("purchase_price_zar")
    recon = deal.get("recon_cost_zar")
    sale = deal.get("sale_price_zar")
    cost_basis = None
    if isinstance(purchase, (int, float)):
        cost_basis = int(purchase) + int(recon or 0)
    profit = None
    margin_pct = None
    if cost_basis is not None and isinstance(sale, (int, float)):
        profit = int(sale) - cost_basis
        if int(sale) > 0:
            margin_pct = round((profit / int(sale)) * 100, 1)
    return {
        # Dealer's OWN pre-purchase offer to the seller. Distinct from
        # `purchase_price_zar` which is what they eventually paid — the
        # two often differ because of negotiation, discovered issues at
        # inspection, etc.
        "dealer_offer_zar": dealer_offer,
        "purchase_price_zar": purchase,
        "recon_cost_zar": recon,
        "sale_price_zar": sale,
        "cost_basis_zar": cost_basis,
        "profit_zar": profit,
        "margin_pct": margin_pct,
    }
