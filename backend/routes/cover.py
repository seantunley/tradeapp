"""Cover Offers routes (Pricing Agents).

Extracted from `backend/server.py` on 2026-08-09 as the fourth
proof-of-concept in the Phase 2 route-splitting effort.

A pricing-agent is a special dealer who can price other dealers'
submissions. Their offers ("covers") are binding-subject-to-inspection,
billed R10 per cover placed. The TradeAPP admin Offer / admin_pricing
are stripped from what they see so they price without anchoring.

Owns 8 routes:
    * PATCH  /admin/users/{user_id}/pricing-agent     (admin toggle)
    * GET    /cover/declined-submissions
    * GET    /cover/submissions
    * POST   /cover/submissions/{sub_id}/decline
    * DELETE /cover/submissions/{sub_id}/decline
    * GET    /cover/submissions/{sub_id}
    * POST   /submissions/{sub_id}/covers             (place a cover offer)
    * GET    /submissions/{sub_id}/covers             (list covers on a sub)

`COVER_OFFER_COST_ZAR`, `_sanitise_sub_for_pricing_agent`, and
`require_pricing_agent` are exported here (via `__all__`) so `server.py`
can re-import them for the non-cover code path that also references
`_sanitise_sub_for_pricing_agent` (the pricing-agent submission-view).
"""

from __future__ import annotations

import uuid

from pymongo.errors import DuplicateKeyError
from datetime import datetime, timezone
from typing import Any, Optional

import docstore
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

# Late-import from `server` — safe because by the time this module is
# imported (at the bottom of `server.py`), the parent module has fully
# defined every name we pull in below.
from core.auth import is_manager, is_cover_agent, get_current_user, require_admin
from core.config import logger
from core.db import db
from core.tenancy import dealership_scope, owns
from core.notifications import send_push_gated
from core.util import now_utc


router = APIRouter()


COVER_OFFER_COST_ZAR = 10.0


# What a cover agent from another dealership must never see on a submission (tenancy, blind cover):
_AGENT_HIDDEN = {
    # TradeAPP's price and its history
    "admin_pricing", "offer_to_dealer_zar", "fourbuy_offer_zar", "admin_notes", "admin_price_zar", "price",
    "price_notes", "price_history", "priced_at", "priced_by", "declined_at", "declined_note",
    # the owning dealer's own commercial data: their offer, deal, billing and stock
    "deal", "deal_profit", "dealer_offer", "dealer_offer_zar", "billing_accepted", "billing_accepted_at",
    "billing_charge_cents", "stock_item_id", "stock_number", "transferred_to_stock_at", "transferred_to_stock_by",
    # contact details and staff/user ids of the owning dealership
    "dealer_email", "dealer_phone", "dealer_id", "dealership_id", "submitted_by_user_id",
    # other agents' covers
    "covers", "cover_offers", "highest_cover_zar",
}
# ponytail: a denylist, so a new sensitive field must be added here; test_tenancy plants a marker in every
# known sensitive field and fails if one reaches an agent. Switch to an allowlist if fields keep growing.


def _sanitise_sub_for_pricing_agent(sub: dict, agent_id: Optional[str] = None) -> dict:
    """The submission as a cover agent from another dealership may see it: the vehicle (photos, condition,
    reconditioning lines, warranty, reports, AI analysis, service history) without TradeAPP's price, the owner's
    commercial data or contact details, or other agents' covers. Report orders lose who ordered them."""
    out = {k: v for k, v in sub.items() if k not in _AGENT_HIDDEN}
    if "report_orders" in out:
        out["report_orders"] = _agent_report_orders(out["report_orders"], agent_id)
    return out


def _agent_report_orders(reports: list, agent_id: Optional[str]) -> list:
    """Vehicle reports the owner ordered, without who ordered or paid; other agents' cover entries removed."""
    keep = [r for r in reports or [] if r.get("type") != "cover_offer" or (agent_id and r.get("ordered_by") == agent_id)]
    private = {"ordered_by", "ordered_by_name", "dealership_id", "dealer_id", "user_id", "charge_zar", "billed_zar",
               "price_zar", "invoice_id"}
    return [{k: v for k, v in r.items() if k not in private} for r in keep]


@router.patch("/admin/users/{user_id}/pricing-agent")
async def admin_toggle_pricing_agent(
    user_id: str,
    payload: dict,
    current: dict = Depends(require_admin),
):
    """Legacy single toggle: grants or removes BOTH manager and cover-agent permissions."""
    enabled = bool(payload.get("enabled"))
    result = await db.users.update_one(
        {"id": user_id, "role": "dealer"},
        {"$set": {"is_pricing_agent": enabled, "is_manager": enabled, "is_cover_agent": enabled}},
    )
    if result.matched_count == 0:
        raise HTTPException(404, "Dealer user not found")
    return {"ok": True, "user_id": user_id, "is_pricing_agent": enabled, "is_manager": enabled, "is_cover_agent": enabled}


@router.patch("/admin/users/{user_id}/permissions")
async def admin_set_permissions(user_id: str, payload: dict, current: dict = Depends(require_admin)):
    """Set a dealer's permissions separately (DEAL-12): {"is_manager": bool, "is_cover_agent": bool}."""
    updates = {k: bool(payload[k]) for k in ("is_manager", "is_cover_agent") if k in payload}
    if not updates:
        raise HTTPException(400, "Send is_manager and/or is_cover_agent.")
    user = await db.users.find_one({"id": user_id, "role": "dealer"}, {"_id": 0})
    if not user:
        raise HTTPException(404, "Dealer user not found")
    merged = {"is_manager": is_manager(user), "is_cover_agent": is_cover_agent(user), **updates}
    merged["is_pricing_agent"] = merged["is_manager"] or merged["is_cover_agent"]  # kept for older app builds
    await db.users.update_one({"id": user_id}, {"$set": merged})
    return {"ok": True, "user_id": user_id, **merged}


async def require_pricing_agent(current: dict = Depends(get_current_user)) -> dict:
    """Give Cover endpoints: cover-agent permission."""
    if not is_cover_agent(current):
        raise HTTPException(403, "This action is available to cover agents only.")
    return current


@router.get("/cover/declined-submissions")
async def list_declined_cover_submissions(
    current: dict = Depends(require_pricing_agent),
):
    """Pricing-agent-only. Returns the full vehicle payload for every
    submission this agent has previously swiped-to-decline. Used to
    power the "Declined" silo on the Give Cover screen so an agent can
    retrieve a declined lead later and place a cover on it after all.

    Rows are:
      - Sorted newest-declined first
      - Filtered to only include submissions that are still live
        (status in {pending, priced}) — a decline on an archived sub is
        auto-hidden here because it can never be actioned again
      - Excluded when the agent has since covered them (shouldn't happen
        because the list endpoint auto-clears the decline, but we belt-
        and-braces filter here too)
    """
    my_dealerships = list(await dealership_scope(current) or [])  # a group never covers its own cars
    declines = await db.cover_declines.find(
        {"agent_user_id": current["id"]},
        {"_id": 0, "submission_id": 1, "declined_at": 1},
    ).sort("declined_at", -1).to_list(2000)
    if not declines:
        return {"submissions": []}

    sub_ids = [d["submission_id"] for d in declines if d.get("submission_id")]
    declined_at_by_id = {d["submission_id"]: d.get("declined_at") for d in declines}

    subs = await db.submissions.find(
        {
            "id": {"$in": sub_ids},
            "status": {"$in": ["pending", "priced"]},
            "dealership_id": {"$nin": my_dealerships},
        },
        {
            "_id": 0, "id": 1, "reference": 1, "make_name": 1, "model_name": 1,
            "derivative_name": 1, "year_of_production": 1, "year_registered": 1,
            "mileage": 1, "status": 1, "photos": 1, "vin": 1, "colour": 1,
            "fuel_type": 1, "transmission": 1, "created_at": 1,
        },
    ).to_list(2000)

    # Exclude subs the agent has now covered (edge case — the auto-clear
    # in list_cover_submissions would normally have already removed the
    # decline record).
    my_covers = await db.cover_offers.find(
        {"agent_user_id": current["id"], "submission_id": {"$in": [s["id"] for s in subs]}},
        {"_id": 0, "submission_id": 1},
    ).to_list(2000)
    covered_ids = {c["submission_id"] for c in my_covers}

    # Attach thumbnails + decline timestamps, and preserve the
    # newest-declined-first ordering.
    ordered: dict[str, dict] = {}
    for s in subs:
        if s["id"] in covered_ids:
            continue
        photos = s.get("photos")
        thumb = None
        if isinstance(photos, dict):
            for k in ("front_quarter", "front", "driver_side", "passenger_side", "rear", "interior"):
                if photos.get(k):
                    thumb = photos[k]
                    break
            if not thumb:
                thumb = next((v for v in photos.values() if v), None)
        elif isinstance(photos, list):
            thumb = photos[0] if photos else None
        s["thumbnail"] = thumb
        s["declined_at"] = declined_at_by_id.get(s["id"])
        ordered[s["id"]] = s

    out = [ordered[sid] for sid in sub_ids if sid in ordered]
    return {"submissions": out}


@router.get("/cover/submissions")
async def list_cover_submissions(current: dict = Depends(require_pricing_agent)):
    """List submissions available for a pricing agent to price.

    Rules: status in {pending, priced}, not a draft, and NOT owned by
    this agent's dealership (they can't cover their own stock). Any
    submissions this agent has explicitly declined (via swipe-to-decline)
    are also hidden — unless they've placed a cover on it since (in
    which case the decline is auto-cleared server-side).
    """
    my_dealerships = list(await dealership_scope(current) or [])  # a group never covers its own cars
    # Load the set of submission ids this agent has declined. We keep
    # this in a dedicated collection so undecline / audit is trivial.
    declined_docs = await db.cover_declines.find(
        {"agent_user_id": current["id"]},
        {"_id": 0, "submission_id": 1},
    ).to_list(5000)
    declined_ids = {d["submission_id"] for d in declined_docs if d.get("submission_id")}
    cursor = db.submissions.find(
        {
            "status": {"$in": ["pending", "priced"]},
            "dealership_id": {"$nin": my_dealerships},
        },
        {
            "_id": 0, "id": 1, "reference": 1, "make_name": 1, "model_name": 1,
            "derivative_name": 1, "year_of_production": 1, "year_registered": 1,
            "mileage": 1, "status": 1, "photos": 1, "vin": 1, "colour": 1,
            "fuel_type": 1, "transmission": 1, "created_at": 1,
        },
    ).sort("created_at", -1)
    subs = await cursor.to_list(500)
    # Attach my own cover for each (if any) — so the UI can flip the
    # button to "Cover placed · R<amount>".
    my_covers = await db.cover_offers.find(
        {"agent_user_id": current["id"]},
        {"_id": 0, "submission_id": 1, "price_zar": 1, "created_at": 1},
    ).to_list(1000)
    covers_by_sub = {c["submission_id"]: c for c in my_covers}
    filtered: list = []
    for s in subs:
        sid = s["id"]
        c = covers_by_sub.get(sid)
        # Phase 3a (2026-09-08): once an agent has placed a cover on a
        # sub, hide it from the "available to cover" list — it now
        # surfaces on the "Cover given" tab (see GET /cover/mine).
        if c:
            if sid in declined_ids:
                # Auto-clear a lingering decline for a now-covered sub.
                try:
                    await db.cover_declines.delete_one(
                        {"agent_user_id": current["id"], "submission_id": sid}
                    )
                except Exception:
                    logger.warning("list_cover_submissions: handled failure, continuing with: pass", exc_info=True)
                    pass
            continue
        s["my_cover"] = None
        # If the agent has previously declined this sub (and has NOT
        # since covered it — that branch is handled above), keep it
        # hidden from "available".
        if sid in declined_ids:
            continue
        # Derive a single "thumbnail" URL from whichever photo role is
        # present first — the frontend list card renders this. `photos`
        # in TradeAPP submissions is a dict keyed by role
        # (front_quarter / front / driver_side / passenger_side / rear / interior) so
        # we can't just do `photos[0]`.
        photos = s.get("photos")
        thumb = None
        if isinstance(photos, dict):
            for k in ("front_quarter", "front", "driver_side", "passenger_side", "rear", "interior"):
                if photos.get(k):
                    thumb = photos[k]
                    break
            if not thumb:
                # Fallback: first non-empty value.
                thumb = next((v for v in photos.values() if v), None)
        elif isinstance(photos, list):
            thumb = photos[0] if photos else None
        s["thumbnail"] = thumb
        filtered.append(s)
    return {"submissions": filtered}


@router.post("/cover/submissions/{sub_id}/decline")
async def decline_cover_submission(
    sub_id: str, current: dict = Depends(require_pricing_agent)
):
    """Pricing agent swipes-to-decline a submission → it no longer
    appears in their `available to cover` list. This is a personal
    filter — the submission remains fully available to every other
    pricing agent. Placing a cover later automatically clears the
    decline (see list_cover_submissions above)."""
    sub = await db.submissions.find_one({"id": sub_id}, {"_id": 0, "id": 1, "dealership_id": 1, "status": 1})
    if not sub:
        raise HTTPException(404, "Submission not found")
    if await owns(current, sub):
        raise HTTPException(403, "You cannot decline your own stock.")
    await db.cover_declines.update_one(
        {"agent_user_id": current["id"], "submission_id": sub_id},
        {"$set": {
            "agent_user_id": current["id"],
            "submission_id": sub_id,
            "declined_at": datetime.now(timezone.utc).isoformat(),
        }},
        upsert=True,
    )
    return {"status": "declined"}


@router.delete("/cover/submissions/{sub_id}/decline")
async def undo_decline_cover_submission(
    sub_id: str, current: dict = Depends(require_pricing_agent)
):
    """Undo a decline (used by the client-side "Undo" toast after a
    swipe). Safe no-op if the decline was never persisted."""
    await db.cover_declines.delete_one(
        {"agent_user_id": current["id"], "submission_id": sub_id}
    )
    return {"status": "restored"}


@router.get("/cover/submissions/{sub_id}")
async def get_cover_submission(sub_id: str, current: dict = Depends(require_pricing_agent)):
    sub = await db.submissions.find_one({"id": sub_id}, {"_id": 0})
    if not sub:
        raise HTTPException(404, "Submission not found")
    if await owns(current, sub):
        raise HTTPException(403, "You cannot cover your own stock.")
    # Load its report_orders — pricing agents see the reports the owning
    # dealer ordered (JLR OSH, BMW options, Kredo accident, CarTrust).
    reports = await db.report_orders.find(
        {"submission_id": sub_id}, {"_id": 0}
    ).to_list(50)
    my_cover = await db.cover_offers.find_one(
        {"submission_id": sub_id, "agent_user_id": current["id"]},
        {"_id": 0},
    )
    return {
        "submission": _sanitise_sub_for_pricing_agent(sub, current["id"]),
        "report_orders": _agent_report_orders(reports, current["id"]),
        "my_cover": my_cover,
        "cover_cost_zar": COVER_OFFER_COST_ZAR,
    }


@router.post("/submissions/{sub_id}/covers")
async def place_cover_offer(
    sub_id: str,
    payload: dict,
    current: dict = Depends(require_pricing_agent),
):
    """Place OR update a binding cover offer.

    The FIRST cover an agent places on a car bills R10 (incl. VAT) to their dealership: debited from the
    wallet and listed on the monthly invoice. Updating an existing cover is free. Previous prices are
    pushed onto the offer's `history[]` for full auditability.
    """
    try:
        price = int(payload.get("price_zar") or 0)
    except (TypeError, ValueError):
        raise HTTPException(400, "Invalid price_zar")
    if price <= 0:
        raise HTTPException(400, "price_zar must be a positive integer")
    # Defense in depth — a suspended agent cannot place / update covers.
    # The Home dashboard already intercepts the Give Cover tile on the
    # frontend and pops a WhatsApp-admin alert; this guards the API path
    # too so a suspended dealer cannot bypass by hitting the endpoint
    # directly.
    if current.get("active") is False:
        raise HTTPException(
            403,
            "Your account has been suspended. Please contact TradeAPP to reactivate before placing covers.",
        )
    # Wallet-balance guard — a dealership with a depleted deposit
    # cannot place new covers (Aug 2026 billing).
    from routes.billing import (
        assert_dealership_active as _assert_active_billing,
        _recompute_wallet as _recompute_wallet_billing,
    )
    sub = await db.submissions.find_one({"id": sub_id}, {"_id": 0})
    if not sub:
        raise HTTPException(404, "Submission not found")
    if await owns(current, sub):  # own dealership, or any dealership in the agent's group
        raise HTTPException(403, "You cannot cover your own stock.")
    if current.get("dealership_id"):
        await _assert_active_billing(current["dealership_id"], feature="Give Cover")
    now = datetime.now(timezone.utc)
    now_iso = now.isoformat()
    note = (payload.get("note") or "").strip() or None
    existing = await db.cover_offers.find_one(
        {"submission_id": sub_id, "agent_user_id": current["id"]}
    )
    if existing:
        # UPDATE path — push previous price to history, replace price/note.
        # Updates are NOT billed — only the initial cover placement is
        # billed. Cover remains binding subject to inspection.
        prev_history = existing.get("history") or []
        prev_history.append({
            "price_zar": existing.get("price_zar"),
            "note": existing.get("note"),
            "at": existing.get("updated_at") or existing.get("created_at"),
        })
        await db.cover_offers.update_one(
            {"id": existing["id"]},
            {"$set": {
                "price_zar": price,
                "note": note,
                "updated_at": now_iso,
                "history": prev_history,
            }},
        )
        cover_id = existing["id"]
        # No R10 bill for updates — return early with the fresh cover doc.
        fresh = await db.cover_offers.find_one({"id": cover_id}, {"_id": 0})
        return {"ok": True, "cover": fresh, "billed_zar": 0}
    else:
        # First-time cover.
        cover_id = str(uuid.uuid4())
        offer = {
            "id": cover_id,
            "submission_id": sub_id,
            "agent_user_id": current["id"],
            "agent_dealership_id": current.get("dealership_id"),
            "price_zar": price,
            "note": note,
            "status": "active",
            "created_at": now_iso,
            "updated_at": now_iso,
            "history": [],
            "binding_caveat": (
                "Cover is binding subject to physical inspection of the vehicle "
                "and confirmation that all details in the submission (mileage, "
                "condition, service history, accident/claim status, warranty and "
                "reconditioning) are accurate."
            ),
        }
        billing_note = f"Cover of R{price:,} placed on submission {sub.get('reference')}."
    # Bill R10 to the agent's dealership — ONLY on the first-time cover placement (updates return early
    # above). A proper charge (client decision 2026-11-30, RTE-10): VAT-inclusive like the R50 submission fee,
    # debited from the wallet and listed on the monthly invoice and statement.
    dealership_id_for_debit = current.get("dealership_id")
    # The cover and its fee commit together: a failure can't leave a cover without its charge (a retry would
    # then take the free-update path) or a charge without its cover (R32-4).
    from routes.billing import spend_guard
    try:
        async with spend_guard(dealership_id_for_debit, "Give Cover"), docstore.transaction(db):
            await db.cover_offers.insert_one(offer)
            await db.report_orders.insert_one({
                "id": str(uuid.uuid4()),
                "submission_id": sub_id,
                "dealer_id": current.get("id"),  # matches billing member_ids lookup
                "dealership_id": dealership_id_for_debit,
                "type": "cover_offer",
                "name": f"Cover Offer · {sub.get('reference') or sub_id[:8]}",
                "cost_zar": COVER_OFFER_COST_ZAR,
                "billing_charge_cents": int(round(COVER_OFFER_COST_ZAR * 100)) if dealership_id_for_debit else 0,
                "vat_inclusive": True,
                "status": "delivered",
                "ordered_at": now_iso,
                "ordered_by": current["id"],
                "delivered_at": now_iso,
                "note": billing_note,
                "cover_offer_id": cover_id,
            })
    except DuplicateKeyError:  # a second tap raced the first: one cover per agent per car (RTE-10)
        raise HTTPException(409, "Your cover on this vehicle was just saved. Refresh to update it.")
    if dealership_id_for_debit:
        await _recompute_wallet_billing(dealership_id_for_debit)
    # Return the fresh cover doc so the UI can refresh without re-fetching.
    fresh = await db.cover_offers.find_one({"id": cover_id}, {"_id": 0})
    # Notify the owning dealer that a new binding cover has landed on
    # their submission. Only fires on first-time placement (update path
    # returned early above). Recipient = the dealer who owns the sub;
    # gated by the `cover_offer_received` per-user preference.
    try:
        agent_info = current.get("dealer_info") or {}
        agent_first = agent_info.get("first_name") or "A pricing agent"
        company = current.get("company_info") or {}
        agent_company = company.get("company_name") or ""
        agent_label = f"{agent_first}" + (f" · {agent_company}" if agent_company else "")
        await send_push_gated(
            [sub.get("dealer_id")] if sub.get("dealer_id") else [],
            "cover_offer_received",
            data={
                "title": "New Cover Offer",
                "message": f"{agent_label} placed a cover of R{price:,} on {sub.get('reference') or 'your submission'}",
                "action_url": f"/vehicle/{sub_id}",
            },
        )
    except Exception as e:
        import logging
        logging.getLogger(__name__).warning(f"Cover push failed (non-blocking): {e}")
    return {"ok": True, "cover": fresh, "billed_zar": COVER_OFFER_COST_ZAR}


@router.get("/cover/mine")
async def list_my_placed_covers(current: dict = Depends(require_pricing_agent)):
    """List every cover this pricing agent has placed, newest first.

    Response shape mirrors GET /cover/submissions exactly —
    `{submissions: [{...sub, my_cover: {...}}]}` — so the frontend can
    reuse the same CoverItem renderer for both the "Available to
    cover" and "Cover given" tabs.
    """
    my_covers = await db.cover_offers.find(
        {"agent_user_id": current["id"]},
        {"_id": 0},
    ).sort("created_at", -1).to_list(1000)
    if not my_covers:
        return {"submissions": []}
    sub_ids = [c["submission_id"] for c in my_covers if c.get("submission_id")]
    subs = await db.submissions.find(
        {"id": {"$in": sub_ids}},
        {
            "_id": 0, "id": 1, "reference": 1, "make_name": 1, "model_name": 1,
            "derivative_name": 1, "year_of_production": 1, "year_registered": 1,
            "mileage": 1, "status": 1, "photos": 1, "vin": 1, "colour": 1,
            "fuel_type": 1, "transmission": 1, "created_at": 1, "priced_at": 1,
        },
    ).to_list(2000)
    subs_by_id = {s["id"]: s for s in subs}
    out: list = []
    for c in my_covers:
        sid = c.get("submission_id")
        s = subs_by_id.get(sid)
        if not s:
            # Sub was hard-deleted after the cover was placed. Skip.
            continue
        photos = s.get("photos")
        thumb = None
        if isinstance(photos, dict):
            for k in ("front_quarter", "front", "driver_side", "passenger_side", "rear", "interior"):
                if photos.get(k):
                    thumb = photos[k]
                    break
            if not thumb:
                thumb = next((v for v in photos.values() if v), None)
        elif isinstance(photos, list):
            thumb = photos[0] if photos else None
        s["thumbnail"] = thumb
        s["my_cover"] = c
        out.append(s)
    return {"submissions": out}


@router.get("/submissions/{sub_id}/covers")
async def list_covers_for_submission(sub_id: str, current: dict = Depends(get_current_user)):
    """List covers on a submission. Visible to (a) the submission owner's
    dealership, (b) admins, (c) the pricing agent who placed each cover.
    Not visible to other pricing agents to prevent price scanning.
    """
    sub = await db.submissions.find_one({"id": sub_id}, {"_id": 0, "dealership_id": 1})
    if not sub:
        raise HTTPException(404, "Submission not found")
    is_admin = current.get("role") == "admin"
    is_owner = await owns(current, sub)
    if not (is_admin or is_owner):
        # Pricing agent: only their own cover on this sub.
        if is_cover_agent(current):
            own = await db.cover_offers.find_one(
                {"submission_id": sub_id, "agent_user_id": current["id"]},
                {"_id": 0},
            )
            return {"covers": [own] if own else []}
        raise HTTPException(403, "Not authorised.")
    covers = await db.cover_offers.find(
        {"submission_id": sub_id}, {"_id": 0},
    ).sort("price_zar", -1).to_list(100)
    # Enrich with agent name + WhatsApp phone from the user record.
    agent_ids = list({c["agent_user_id"] for c in covers})
    agents = {}
    if agent_ids:
        async for u in db.users.find(
            {"id": {"$in": agent_ids}},
            {
                "_id": 0,
                "id": 1,
                "dealer_info": 1,
                "dealership_id": 1,
                # `profile_pic` lives at the top-level of the user
                # document (Cloudinary URL, populated via the profile
                # editor). Older code looked for `dealer_info.
                # profile_photo` which was never populated — that's why
                # cover rows rendered the fallback initial disc even
                # when the agent had uploaded a proper avatar.
                "profile_pic": 1,
            },
        ):
            info = u.get("dealer_info") or {}
            agents[u["id"]] = {
                "name": (
                    (info.get("first_name") or "") + " " + (info.get("last_name") or "")
                ).strip() or "Pricing agent",
                "phone": info.get("phone") or "",
                "dealership_id": u.get("dealership_id"),
                # Round profile pic rendered next to the agent's name in
                # the covers row so the receiving dealer instantly
                # recognises who placed the bind. Fall back to the
                # legacy `dealer_info.profile_photo` key just in case
                # older records still use it.
                "profile_pic": u.get("profile_pic") or info.get("profile_photo") or None,
            }
    # Attach dealership names in one batch.
    dship_ids = list({a["dealership_id"] for a in agents.values() if a.get("dealership_id")})
    dship_map: dict[str, str] = {}
    if dship_ids:
        async for d in db.dealerships.find(
            {"id": {"$in": dship_ids}}, {"_id": 0, "id": 1, "name": 1},
        ):
            dship_map[d["id"]] = d.get("name") or ""
    for c in covers:
        a = agents.get(c["agent_user_id"], {})
        c["agent_name"] = a.get("name")
        c["agent_phone"] = a.get("phone")
        c["agent_dealership_name"] = dship_map.get(a.get("dealership_id") or "")
        c["agent_profile_pic"] = a.get("profile_pic")
    return {"covers": covers}




class AdminCoverVehicle(BaseModel):
    year: Optional[int] = None
    make: Optional[str] = None
    model: Optional[str] = None


class AdminCoverHistoryItem(BaseModel):
    price_zar: float
    note: Optional[str] = None
    placed_at: Optional[str] = None


class AdminCoverRow(BaseModel):
    id: str
    submission_id: str
    submission_reference: Optional[str] = None
    vehicle: AdminCoverVehicle = Field(default_factory=AdminCoverVehicle)
    agent_user_id: str
    agent_name: Optional[str] = None
    agent_dealership_id: Optional[str] = None
    agent_dealership_name: Optional[str] = None
    price_zar: float
    note: Optional[str] = None
    status: str
    history: list[AdminCoverHistoryItem] = Field(default_factory=list)
    created_at: Optional[str] = None
    updated_at: Optional[str] = None


class AdminCoversResponse(BaseModel):
    covers: list[AdminCoverRow]
    total: int
    limit: int
    offset: int


def _agent_display_name(user: Optional[dict]) -> Optional[str]:
    """Mirror the convention used by `/admin/dealers`: prefer the dealer's
    first+last name, fall back to the user's email local-part."""
    if not user:
        return None
    info = user.get("dealer_info") or {}
    first = (info.get("first_name") or "").strip()
    last = (info.get("last_name") or "").strip()
    name = (first + " " + last).strip()
    if name:
        return name
    email = user.get("email") or ""
    return email.split("@", 1)[0] or None


@router.get("/admin/covers", response_model=AdminCoversResponse)
async def admin_list_covers(
    current: dict = Depends(require_admin),
    from_: Optional[str] = Query(default=None, alias="from"),
    to: Optional[str] = Query(default=None),
    agent_user_id: Optional[str] = Query(default=None),
    status: Optional[str] = Query(default=None),
    limit: int = Query(default=50, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
):
    """Platform-wide cover-offer ledger for the admin cockpit.

    Introduced 2026-10-20 to replace the Phase 4b client-side rebuild
    on `/admin/cover-history` (which was fetching `/admin/submissions`
    then firing `/submissions/{id}/covers` N+1). This endpoint pulls
    `cover_offers` directly, applies optional date / agent / status
    filters, and enriches each row with the submission reference +
    vehicle label, agent display name and dealership name — using
    batch lookups so there's no per-row round-trip.

    Response shape documented via Pydantic so OpenAPI finally sees it.
    """

    q: dict[str, Any] = {}
    if from_ or to:
        rng: dict[str, Any] = {}
        if from_:
            rng["$gte"] = from_
        if to:
            # A bare date means "up to and including that day": stored times like 2026-11-30T08:00 sort after
            # "2026-11-30", so `$lte` dropped the whole last day (RTE-19..28).
            if len(to) == 10:
                from datetime import date as _date, timedelta as _td
                rng["$lt"] = (_date.fromisoformat(to) + _td(days=1)).isoformat()
            else:
                rng["$lte"] = to
        q["created_at"] = rng
    if agent_user_id:
        q["agent_user_id"] = agent_user_id
    if status:
        q["status"] = status

    total = await db.cover_offers.count_documents(q)
    rows = (
        await db.cover_offers.find(q, {"_id": 0})
        .sort("created_at", -1)
        .skip(offset)
        .limit(limit)
        .to_list(length=limit)
    )

    # Batch enrichment: resolve every agent user, agent dealership and
    # submission once, then stitch names onto each row. Avoids N+1.
    submission_ids = {r.get("submission_id") for r in rows if r.get("submission_id")}
    agent_ids = {r.get("agent_user_id") for r in rows if r.get("agent_user_id")}
    dealership_ids = {
        r.get("agent_dealership_id") for r in rows if r.get("agent_dealership_id")
    }

    sub_map: dict[str, dict] = {}
    user_map: dict[str, dict] = {}
    dship_map: dict[str, dict] = {}

    if submission_ids:
        async for s in db.submissions.find(
            {"id": {"$in": list(submission_ids)}},
            {
                "_id": 0,
                "id": 1,
                "reference": 1,
                "year": 1,
                "year_of_production": 1,
                "make_name": 1,
                "model_name": 1,
            },
        ):
            sub_map[s["id"]] = s
    if agent_ids:
        async for u in db.users.find(
            {"id": {"$in": list(agent_ids)}},
            {"_id": 0, "id": 1, "email": 1, "dealer_info": 1},
        ):
            user_map[u["id"]] = u
    if dealership_ids:
        async for d in db.dealerships.find(
            {"id": {"$in": list(dealership_ids)}}, {"_id": 0, "id": 1, "name": 1}
        ):
            dship_map[d["id"]] = d

    out: list[dict] = []
    for r in rows:
        sub = sub_map.get(r.get("submission_id")) or {}
        agent = user_map.get(r.get("agent_user_id"))
        dship = dship_map.get(r.get("agent_dealership_id") or "")
        vehicle = {
            "year": sub.get("year") or sub.get("year_of_production"),
            "make": sub.get("make_name"),
            "model": sub.get("model_name"),
        }
        out.append(
            {
                "id": r.get("id"),
                "submission_id": r.get("submission_id"),
                "submission_reference": sub.get("reference"),
                "vehicle": vehicle,
                "agent_user_id": r.get("agent_user_id"),
                "agent_name": _agent_display_name(agent),
                "agent_dealership_id": r.get("agent_dealership_id"),
                "agent_dealership_name": (dship or {}).get("name"),
                "price_zar": r.get("price_zar"),
                "note": r.get("note"),
                "status": r.get("status"),
                "history": r.get("history") or [],
                "created_at": r.get("created_at"),
                "updated_at": r.get("updated_at"),
            }
        )

    return {
        "covers": out,
        "total": total,
        "limit": limit,
        "offset": offset,
    }


__all__ = [
    "router",
    "COVER_OFFER_COST_ZAR",
    "_sanitise_sub_for_pricing_agent",
    "require_pricing_agent",
]
