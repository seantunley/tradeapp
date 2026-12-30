"""Dealer edits to a submission after it is made: deal tracking (purchase and sale) and vehicle identity."""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

import docstore
import notifications
from core import business_events, notify_outbox, outside_sales, tenancy
from core.vin import VIN_RE, VIN_RULE, typed_vin, vin_unknown
from core.auth import get_current_user, is_manager
from core.cover_view import without_vendor_report
from core.car_fields import DEAL, TITLE, car_fields
from core.db import db
from core.tenancy import owns
from core.deals import LOADED_BY_MISTAKE, _sanitise_deal_int, compute_bucket

router = APIRouter()


@router.patch("/submissions/{sub_id}/deal")
async def update_submission_deal(
    sub_id: str,
    payload: dict,
    current: dict = Depends(get_current_user),
):
    """Deal-tracking updates. Accepts (any subset of):
      { "dealer_offer_zar": int,       # dealer's own pre-purchase offer
        "done": bool|null,             # Stage 1 answer
        "purchase_price_zar": int,     # historic buy-in, kept for compatibility (#819); no longer used
        "sold": bool|null,             # Stage 2 answer
        "recon_cost_zar": int,         # required when sold=True (can be 0)
        "sale_price_zar": int }        # required when sold=True

    Access rules:
      • Caller must be a `dealer` on the submission's dealership.
      • Caller must additionally have `is_pricing_agent = true` — this
        toggle is the managerial-access marker set by admins. Only
        those users can commit dealer offers and complete the deal
        tracking (buyer's-book style) for their dealership. Other
        dealers on the same dealership can still SEE the fields via
        the submission read endpoints.

    Timestamps `purchased_at` / `sold_at` / `dealer_offer_at` are
    stamped automatically when each stage is recorded; correcting a
    standing sale keeps its dates, and undoing it clears them. Fields
    remain fully editable so mistakes can be corrected.
    """
    if current.get("role") != "dealer":
        raise HTTPException(403, "Only the submitting dealership can update deal tracking.")
    if not is_manager(current):
        raise HTTPException(
            403,
            "Only managers on this dealership can update the deal tracking. Please ask your admin to enable manager access.",
        )

    sub = await db.submissions.find_one({"id": sub_id}, car_fields())  # the access check only (#555)
    if not sub:
        raise HTTPException(404, "Valuation not found")

    if not await owns(current, sub):
        raise HTTPException(403, "Only dealers on the vehicle's dealership can update deal tracking.")

    # The outcome and its covers change together or not at all, one change per car at a time (the same lock as cover
    # placement and expiry), and the winner's notice is queued in the same transaction, sent after it commits (#231).
    owner = outside_sales.tenant(current) if "outside" in payload else None
    tables = ("cover_offers", *notifications.TABLES, "submissions", "outside_sales")
    if owner:
        await business_events.prepare(*tables, *outside_sales.COLLECTIONS)
    async with (tenancy.write_guard(owner, current) if owner else business_events.change(*tables)):
        if owner:
            await outside_sales.recheck(current)
        await docstore.lock(cover_state_lock(sub_id))
        result = await _save_deal(sub_id, payload, current)
    notify_outbox.kick()
    return result


def cover_state_lock(sub_id: str) -> str:
    """The lock every change to a car's outcome or covers takes (docstore.lock, inside a transaction)."""
    return f"cover-state:{sub_id}"


async def _save_deal(sub_id: str, payload: dict, current: dict) -> dict:
    """The deal update itself: read under the lock, check, write."""
    sub = await db.submissions.find_one({"id": sub_id}, car_fields(*DEAL, *TITLE, "dealer_offer_zar", "vin", "deleted_at", "archived_at"))  # the deal, its state and the push (#555)
    if not sub:
        raise HTTPException(404, "Valuation not found")
    # An edit being saved as a new version holds the car (#1117 review): no outcome or offer is recorded meanwhile, so
    # none is lost when the original is withdrawn. A withdrawn car's deal belongs on its new version.
    if sub.get("resubmit_in_progress"):
        raise HTTPException(409, "This vehicle is being saved as a new version. Open it again in a moment.")
    if sub.get("retracted"):
        raise HTTPException(409, "This vehicle was edited and loaded again. Record this on its new version.")
    prev = sub.get("deal") or {}
    now_iso = datetime.now(timezone.utc).isoformat()
    deal = dict(prev)

    # ------- Dealer's own offer (new Stage 0) -------
    # Dealers set this BEFORE the seller has accepted. Storing it lets
    # the dealership look back at what it offered. (There is no profit: the buy-in is retired, #819, #833.)
    # Also unlocks the rest of the deal-tracking flow (Stage 1/2) on the UI.
    #
    # We ALSO keep a running audit history in `deal.dealer_offer_history`
    # — one entry per genuine change — so the dealership can look back
    # at how the offer moved during negotiation. Each history row
    # captures the amount, the timestamp, and the user who saved it.
    if "dealer_offer_zar" in payload:
        val = _sanitise_deal_int(payload.get("dealer_offer_zar"), "dealer_offer_zar")
        if payload.get("offer_if_absent") is True:
            # The Trust Report can add a missing offer. Recheck under the deal lock, including older records.
            recorded = prev.get("dealer_offer_zar")
            if recorded is None:
                recorded = sub.get("dealer_offer_zar")
            if recorded is not None:
                raise HTTPException(409, "An offer was already recorded. Refresh the vehicle to see it.")
            if val is None or val <= 0:
                raise HTTPException(400, "Enter an offer above R 0.")
        old_val = prev.get("dealer_offer_zar")
        deal["dealer_offer_zar"] = val
        if val is not None and not prev.get("dealer_offer_at"):
            deal["dealer_offer_at"] = now_iso
        # Only append to history when the amount ACTUALLY changed —
        # a redundant save with the same value shouldn't spam the log.
        if val is not None and val != old_val:
            history = list(prev.get("dealer_offer_history") or [])
            actor_info = current.get("dealer_info") or {}
            actor_name = (
                (actor_info.get("first_name") or "") + " " + (actor_info.get("last_name") or "")
            ).strip() or current.get("email") or "—"
            history.append({
                "price_zar": val,
                "at": now_iso,
                "by_user_id": current.get("id"),
                "by_name": actor_name,
            })
            deal["dealer_offer_history"] = history
            # Always keep the top-level `dealer_offer_at` in sync with
            # the LAST update — dealers should see the most recent
            # change date on the summary line.
            deal["dealer_offer_at"] = now_iso

    if "done" in payload:
        done_val = payload.get("done")
        if done_val is not None and not isinstance(done_val, bool):
            raise HTTPException(400, "done must be true, false or null")
        deal["done"] = done_val
        # Any manual override clears the auto-expired flag — this
        # outcome is now dealer-owned regardless of what the sweep did
        # previously.
        if prev.get("auto_expired"):
            deal["auto_expired"] = False
            deal["expired_at"] = None
        # The dates belong to the outcome that stands: a correction keeps them, one recorded after the deal was opened
        # again is dated anew (#1499), also on a deal reopened before its old dates were cleared.
        if done_val is True and (prev.get("done") is not True or not prev.get("purchased_at")):
            deal["purchased_at"] = now_iso
        if done_val is not True:  # no deal, or the outcome reopened: the sale, its dates and buyer go; the buy-in stays
            deal["sold"] = deal["sold_at"] = deal["purchased_at"] = None
            deal["recon_cost_zar"] = None
            deal["sale_price_zar"] = None

    if "purchase_price_zar" in payload:
        buy_in = _sanitise_deal_int(payload.get("purchase_price_zar"), "purchase_price_zar")
        # A done deal locks the historic buy-in it was recorded with, so it can't be changed after the
        # fact (#463). One not yet entered can still be added; changing the outcome ("Change outcome") unlocks it.
        if (prev.get("done") is True and deal.get("done") is True and prev.get("purchase_price_zar") is not None
                and buy_in != prev.get("purchase_price_zar")):
            raise HTTPException(409, "The deal is done, so your offer is locked. Change the outcome to edit it.")
        deal["purchase_price_zar"] = buy_in

    if "sold" in payload:
        sold_val = payload.get("sold")
        if sold_val is not None and not isinstance(sold_val, bool):
            raise HTTPException(400, "sold must be true, false or null")
        if sold_val is True and deal.get("done") is not True:
            raise HTTPException(400, "Mark the purchase as done before recording a sale.")
        deal["sold"] = sold_val
        if sold_val is True and (prev.get("sold") is not True or not prev.get("sold_at")):
            deal["sold_at"] = now_iso
        if sold_val is False:
            deal["recon_cost_zar"] = None
            deal["sale_price_zar"] = None

    if "recon_cost_zar" in payload:
        deal["recon_cost_zar"] = _sanitise_deal_int(
            payload.get("recon_cost_zar"), "recon_cost_zar"
        )
    if "sale_price_zar" in payload:
        deal["sale_price_zar"] = _sanitise_deal_int(
            payload.get("sale_price_zar"), "sale_price_zar"
        )

    # The stages must hold together whatever order fields arrive in (DEAL-3): sale details only with a done
    # deal and a sale. The purchase price is the dealer's buy-in (what they paid), kept whatever the outcome.
    if deal.get("done") is not True:
        if any(deal.get(k) is not None for k in ("sold", "recon_cost_zar", "sale_price_zar")):
            raise HTTPException(400, "Mark the purchase as done before recording sale details.")
    if deal.get("sold") is not True and any(k in payload and payload.get(k) is not None for k in ("recon_cost_zar", "sale_price_zar")):
        raise HTTPException(400, "Mark the vehicle as sold before recording recon cost or sale price.")

    await _apply_outcome_fields(sub, deal, payload, prev)

    if "outside" in payload or outside_sales.active(prev) or outside_sales.active(deal):
        await outside_sales.sync(sub, prev, deal, payload, current)

    deal["updated_at"] = now_iso
    deal["updated_by_user_id"] = current.get("id")
    info = (current.get("dealer_info") or {})
    deal["updated_by_name"] = (
        f"{info.get('first_name','').strip()} {info.get('last_name','').strip()}".strip()
        or current.get("email")
    )

    # Save only if nobody else saved in between (the read above is the base for this update); otherwise
    # one person's change would silently overwrite another's, including the offer history (DEAL-13..20).
    changes = {"$set": {"deal": deal}}
    if "dealer_offer_zar" in payload and "dealer_offer_zar" in sub:
        # Once explicitly changed or cleared, the legacy price must never reappear.
        changes["$unset"] = {"dealer_offer_zar": ""}
    res = await db.submissions.update_one(
        {"id": sub_id, "deal.updated_at": prev.get("updated_at")}, changes
    )
    if res.matched_count == 0:
        raise HTTPException(409, "Someone else updated this deal a moment ago. Refresh and try again.")
    await _settle_covers(sub, prev, deal)
    if deal.get("done") != prev.get("done"):
        await outside_sales.end_cover_requests(sub_id, current["id"])
    if deal.get("done") != prev.get("done") or (deal.get("buyer") or {}) != (prev.get("buyer") or {}) \
            or deal.get("sold") != prev.get("sold"):  # the outcome itself changed, not only a figure beside it
        outcome = ("no deal" if deal.get("done") is False else "outcome reopened" if deal.get("done") is None
                   else f"bought, sold to {(deal.get('buyer') or {}).get('kind') or 'a buyer not yet chosen'}")
        await business_events.emit(
            "submission.deal_recorded", f"{sub.get('reference') or sub_id}: {outcome}", "submissions", sub_id,
            dealership_id=sub.get("dealership_id"), done=deal.get("done"), sold=deal.get("sold"),
            buyer_kind=(deal.get("buyer") or {}).get("kind"), cover_id=(deal.get("buyer") or {}).get("cover_id"),
            no_deal_reason=deal.get("no_deal_reason"), purchase_price_zar=deal.get("purchase_price_zar"),
            sale_price_zar=deal.get("sale_price_zar"))
    return {"ok": True, "deal": deal}


# ─── Recording an outcome (dealer portal redesign, #211; README §5) ──
# Deal done: who bought it (one of the car's covers, a dealer outside TradeAPP, or kept for stock) and the agreed
# price (the sale price). No deal: one of the reasons. Owner's decision, 3 December 2026: these map onto the deal
# fields above, so the admin deal-outcome stats keep working.
# "Loaded by mistake" (owner, 30 December 2026, #1616): the car closes like any other no deal, and no figure counts it.
NO_DEAL_REASONS = ("Kept it for stock", "Sold to a dealer elsewhere", "Covers too low", "Trade-in fell through",
                   LOADED_BY_MISTAKE, "Other")
BUYER_KINDS = ("cover", "outside", "stock")


async def _apply_outcome_fields(sub: dict, deal: dict, payload: dict, prev: dict) -> None:
    sub_id = sub["id"]
    if "buyer" in payload:
        buyer = payload.get("buyer")
        if buyer is None:
            deal["buyer"] = None
        else:
            kind = buyer.get("kind") if isinstance(buyer, dict) else None
            if kind not in BUYER_KINDS:
                raise HTTPException(400, "buyer.kind must be cover, outside or stock")
            cover_id = buyer.get("cover_id") if kind == "cover" else None
            cover = await db.cover_offers.find_one({"id": cover_id, "submission_id": sub_id}, {
                "_id": 0, "id": 1, "status": 1, "price_zar": 1, "updated_at": 1, "created_at": 1,
                "closed_reason": 1, "account_removed": 1,
            }) \
                if kind == "cover" and isinstance(cover_id, str) else None
            if kind == "cover" and not cover:
                raise HTTPException(400, "That cover isn't on this vehicle.")
            kept = prev.get("done") is True and (prev.get("buyer") or {}).get("cover_id") == cover_id
            if cover and not kept:
                # Not on a car withdrawn for an edit, or being re-submitted: its covers are no longer on offer (#231).
                if sub.get("retracted") or sub.get("resubmit_in_progress"):
                    raise HTTPException(409, "This car was withdrawn for an edit, so its covers can't be accepted.")
                # A cover is chosen as the dealer saw it: still open, at the same price (#231). Covers have no timer:
                # one given while the car was in the live feed can be chosen after it left (#454).
                # A car that closed by itself keeps its covers closed, but its dealer may still record the sale that was
                # made to one of them (#1616).
                if (cover.get("status") or "active") != "active" and not (
                        prev.get("done") is not True and compute_bucket(sub) == "archived" and _settled(cover)):
                    raise HTTPException(409, "That cover has closed. Refresh and choose again.")
                expected = buyer.get("expected_price_zar")
                version = cover.get("updated_at") or cover.get("created_at")
                if (not isinstance(expected, int) or isinstance(expected, bool) or expected != cover.get("price_zar")
                        or buyer.get("expected_version") != version):  # the version catches a same-price change of terms
                    raise HTTPException(409, "That cover changed since you opened it. Refresh and try again.")
            deal["buyer"] = {"kind": kind, "cover_id": cover_id}
    if "no_deal_reason" in payload:
        reason = payload.get("no_deal_reason")
        if reason is not None and reason not in NO_DEAL_REASONS:
            raise HTTPException(400, "Choose one of the no-deal reasons.")
        deal["no_deal_reason"] = reason
    # A buyer belongs to a done deal, a reason to no deal.
    if deal.get("done") is not True:
        deal["buyer"] = None
    if deal.get("done") is not False:
        deal["no_deal_reason"] = None


# A cover the owner can still act on: active, or a legacy one stored without a status (read as active everywhere).
OPEN_COVER = ["active", None]
ACCOUNT_REMOVED = "account removed"  # closed_reason: the covering dealer's account has gone, so nothing reopens it


async def close_covers_of(user_id: str) -> None:
    """The standing covers of a dealer whose account is deleted or archived close, and each car's owner is told (#1499):
    the owner could otherwise still sell to a cover with nobody behind it. Call it in the transaction that removes the
    account, after the removal, which waits for a cover being placed (tenancy.recheck_reach holds the user's row).
    Restoring the account reopens none."""
    from core import live_changes
    from core.car_name import car_name
    from core.deals import deal_open
    cars = {c["submission_id"] for c in await db.cover_offers.find(
        {"agent_user_id": user_id, "status": {"$in": OPEN_COVER}}, {"_id": 0, "submission_id": 1}).to_list(None)}
    for sid in sorted(cars):  # one order, so two removals can't wait for each other
        await docstore.lock(cover_state_lock(sid))
        cover = await db.cover_offers.find_one({"submission_id": sid, "agent_user_id": user_id, "status": {"$in": OPEN_COVER}},
                                               {"_id": 0, "id": 1, "price_zar": 1})
        if not cover:  # settled or cancelled while this waited for the lock
            continue
        await db.cover_offers.update_one({"id": cover["id"]}, {"$set": {"status": "closed", "closed_reason": ACCOUNT_REMOVED}})
        sub = await db.submissions.find_one({"id": sid}, car_fields(*DEAL, *TITLE))
        if not sub or not deal_open(sub):
            continue
        if sub.get("dealer_id"):
            name = car_name(sub.get("year") or sub.get("year_registered"), sub.get("make_name"), sub.get("model_name"))
            await notify_outbox.enqueue(f"cover-account-removed:{cover['id']}", "push", [sub["dealer_id"]], {
                "title": "A cover has closed",
                "message": f"The cover of {business_events.rand(cover.get('price_zar'))} on {name or sub.get('reference') or 'your vehicle'} "
                           "has closed, because that dealer's TradeApp account was closed.",
                "action_url": f"/vehicle/{sid}", "kind": "lost", "pref": "cover_offer_received",
                "dealership_id": sub.get("dealership_id")})
        docstore.after_commit(lambda scope=f"d:{sub.get('dealership_id')}": live_changes.bump({scope}))
    # Those an outcome has settled keep their state, marked so that changing the outcome doesn't open them again.
    await db.cover_offers.update_many({"agent_user_id": user_id, "status": {"$in": ["accepted", "closed"]}},
                                      {"$set": {"account_removed": True}})


def settled_covers(sub_id: str) -> dict:
    """The covers that stood until the car's outcome: the accepted one and those the outcome closed. One closed before
    closed_reason existed (#455) was only ever closed by an outcome."""
    return {"submission_id": sub_id, "$or": [{"status": "accepted"},
                                             {"status": "closed", "closed_reason": {"$in": ["outcome", None]}}]}


def _settled(cover: dict) -> bool:
    """settled_covers for one cover, without those of a removed account: nobody is behind them to sell to."""
    return not cover.get("account_removed") and (cover.get("status") == "accepted" or (
        cover.get("status") == "closed" and cover.get("closed_reason") in ("outcome", None)))


async def _settle_covers(sub: dict, prev: dict, deal: dict) -> None:
    """Covers follow the outcome. Covers have no timer (#454), so `active` must mean the owner can still act on it:
    - sold to a cover dealer: that cover is accepted and every other open one closed; the winner gets a push
      (owner's decision: the others see their cover closed, with no push);
    - any other outcome recorded (no deal, sold elsewhere, kept for stock): every open or accepted cover closes;
    - the outcome cleared ("Change outcome"): the covers an outcome closed (or accepted) are open again, but only
      when the deal is then open (deal_open: not archived, retracted or re-submitting); otherwise they stay closed,
      so `active` never means a cover nobody can act on.
    An outcome's closure is marked closed_reason "outcome". Covers closed before that mark existed (#455) were only
    ever closed by an outcome, so they count as such. Declined covers stay declined, and covers the old 14-day sweep
    expired stay expired (owner, 7 December 2026: past expiries are not restored). Runs inside
    update_submission_deal's transaction and lock (#231)."""
    from core.deals import deal_open
    sub_id = sub["id"]
    if deal.get("done") is None:
        if prev.get("done") is not None and deal_open({**sub, "deal": deal}):
            settled = settled_covers(sub_id)
            # A dealer whose account was removed meanwhile can't honour a cover: theirs stays closed (#1499).
            await db.cover_offers.update_many({**settled, "account_removed": True},
                                              {"$set": {"status": "closed", "closed_reason": ACCOUNT_REMOVED}})
            await db.cover_offers.update_many(settled, {"$set": {"status": "active"}, "$unset": {"closed_reason": ""}})
        return
    was = (prev.get("buyer") or {}).get("cover_id") if prev.get("done") is True else None
    now = (deal.get("buyer") or {}).get("cover_id") if deal.get("done") is True else None
    await db.cover_offers.update_many({"submission_id": sub_id, "status": {"$in": [*OPEN_COVER, "accepted"]},
                                       **({"id": {"$ne": now}} if now else {})},
                                      {"$set": {"status": "closed", "closed_reason": "outcome"}})
    if not now or was == now:
        return
    if await db.cover_offers.find_one({"id": now, "submission_id": sub_id, "status": "accepted", "account_removed": {"$ne": True}},
                                      {"_id": 0, "id": 1}):
        return  # an archived car's outcome was cleared and recorded again to the same buyer: they have been told already
    # Open, or settled by the outcome an archived car had before (#1616): _apply_outcome_fields has checked which.
    won = await db.cover_offers.update_one(
        {"id": now, "submission_id": sub_id, "account_removed": {"$ne": True},
         "$or": [{"status": {"$in": OPEN_COVER}}, *settled_covers(sub_id)["$or"]]},
        {"$set": {"status": "accepted"}, "$unset": {"closed_reason": ""}})
    if not won.modified_count:  # checked above under the same lock; anything else rolls the whole change back
        raise HTTPException(409, "That cover has closed. Refresh and choose again.")
    winner = await db.cover_offers.find_one({"id": now}, {"_id": 0, "agent_user_id": 1, "price_zar": 1, "agent_dealership_id": 1})
    await business_events.emit(
        "cover.accepted", f"Cover of {business_events.rand((winner or {}).get('price_zar'))} accepted on {sub.get('reference') or sub_id}",
        "cover_offers", now, dealership_id=(winner or {}).get("agent_dealership_id"), submission_id=sub_id,
        owner_dealership_id=sub.get("dealership_id"), price_now=(winner or {}).get("price_zar"),
        sale_price_zar=deal.get("sale_price_zar"))
    if not winner or not winner.get("agent_user_id"):
        return
    title = " ".join(str(sub[k]) for k in ("year", "make_name", "model_name") if sub.get(k))
    await notify_outbox.enqueue(f"cover-accepted:{now}:{deal.get('updated_at')}", "push", [winner["agent_user_id"]], {
        "title": "Your cover was accepted",
        "message": f"{title or sub.get('reference') or 'A vehicle you covered'} is yours at "
                   f"R{(deal.get('sale_price_zar') or winner.get('price_zar') or 0):,}. Call the dealer to arrange it.",
        "action_url": f"/cover/{sub_id}",  # the car itself: it opens for the agent who covered it
        "kind": "accepted", "pref": "cover_accepted", "dealership_id": winner.get("agent_dealership_id"),
    })
    await notifications.email("cover_won", user_id=winner["agent_user_id"], dealership_id=winner.get("agent_dealership_id"),
                              key=f"cover-accepted:{now}:{deal.get('updated_at')}", data={
        "car": title or sub.get("reference") or "A vehicle you covered",
        "amount": f"R{(deal.get('sale_price_zar') or winner.get('price_zar') or 0):,}", "path": f"/cover/{sub_id}"})


# ─── PATCH /submissions/{sub_id}/identity — manual VIN/engine/plate ──
# Added 25 Oct 2026 (Phase 2 web-desktop Vehicle Detail inline edit).
# Dealers who created a submission without a licence-disc scan (e.g.
# because the disc was damaged or missing) need to be able to fill in
# the three identity fields later from the Vehicle Detail page.
#
# Scope:
#   • Only fills EMPTY / TBC fields. Already-populated values are
#     refused with 400 so a stray edit from a shared workstation can't
#     overwrite a historical record.
#   • VIN: 17 chars, uppercase, A–Z 0–9 excluding I / O / Q.
#   • Engine / Plate: >=4 chars, uppercase, trimmed.
#   • Plate is mirrored into `license_disk_info.licenseNumber` so the
#     TU-values resolver's primary branch picks it up without having to
#     parse the (likely absent) raw PDF-417 blob.
#   • NO new MongoDB fields. NO new indexes. The audit entry extends
#     the existing `license_disk_history` array that `attach_license_disk`
#     already writes to.
class PatchIdentityPayload(BaseModel):
    vin: Optional[str] = None
    engine_number: Optional[str] = None
    license_number: Optional[str] = None


# ISO 3779 / NIVB — alphanumeric minus I, O, Q, exactly 17 characters.


@router.patch("/submissions/{sub_id}/identity")
async def patch_submission_identity(
    sub_id: str,
    payload: PatchIdentityPayload,
    current: dict = Depends(get_current_user),
):
    sub = await db.submissions.find_one({"id": sub_id}, car_fields(  # what the checks below read (#555)
        "vin", "engine_number", "license_number", "license_disk_info"))
    if not sub:
        raise HTTPException(404, "Valuation not found")

    # Access: admin OR dealer on the owning dealership OR original
    # submitter. Mirrors the `attach_license_disk` gate above so there
    # is no divergence of permission semantics between the two
    # identity-related patch endpoints.
    role = current.get("role")
    if role != "admin":
        if not await owns(current, sub):
            raise HTTPException(403, "Only the submitting dealership can edit this valuation.")

    # Normalise + validate each candidate field. Server-side validation
    # is authoritative; the client's `textTransform: "uppercase"` is a
    # UX nicety and not a trust boundary.
    update: dict = {}
    history_fields: list[str] = []

    def _norm(v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        s = str(v).strip().upper()
        return s or None

    existing_eng = _norm(sub.get("engine_number"))
    existing_plate = _norm(sub.get("license_number"))

    # The VIN is checked as typed, never upper-cased first ("ß" would become "SS" and pass) (#456).
    if payload.vin is not None and str(payload.vin).strip():
        if not vin_unknown(sub.get("vin")):
            raise HTTPException(
                400, "VIN is already set on this valuation.",
            )
        new_vin = typed_vin(payload.vin)
        if not VIN_RE.match(new_vin):  # the one VIN rule (#456)
            raise HTTPException(400, VIN_RULE)
        update["vin"] = new_vin
        history_fields.append("vin")

    new_eng = _norm(payload.engine_number)
    if new_eng is not None:
        if existing_eng and existing_eng != "TBC":
            raise HTTPException(
                400, "Engine number is already set on this valuation.",
            )
        if len(new_eng) < 4:
            raise HTTPException(
                400, "Engine number must be at least 4 characters.",
            )
        update["engine_number"] = new_eng
        history_fields.append("engine_number")

    new_plate = _norm(payload.license_number)
    if new_plate is not None:
        if existing_plate and existing_plate != "TBC":
            raise HTTPException(
                400, "Plate number is already set on this valuation.",
            )
        if len(new_plate) < 4:
            raise HTTPException(
                400, "Plate number must be at least 4 characters.",
            )
        update["license_number"] = new_plate
        # Mirror into license_disk_info.licenseNumber so the TU-values
        # resolver's primary branch finds it without parsing a blob.
        existing_info = sub.get("license_disk_info")
        info = dict(existing_info) if isinstance(existing_info, dict) else {}
        info["licenseNumber"] = new_plate
        update["license_disk_info"] = info
        history_fields.append("license_number")

    if not update:
        raise HTTPException(400, "Nothing to update.")

    # Audit entry on the existing `license_disk_history` array — no new
    # Mongo field, just an additional object with `kind: "identity_edit"`.
    now_iso = datetime.now(timezone.utc).isoformat()
    info_meta = current.get("dealer_info") or {}
    who = (
        f"{info_meta.get('first_name','').strip()} {info_meta.get('last_name','').strip()}".strip()
        or current.get("email")
        or "unknown"
    )
    history_entry = {
        "kind": "identity_edit",
        "attached_at": now_iso,
        "attached_by_user_id": current.get("id"),
        "attached_by_name": who,
        "fields_set": history_fields,
    }
    # Append the history entry with $push (copying the list and writing it back lost concurrent entries), and
    # only set a field that is still unset, so two simultaneous edits can't both "fill in" the VIN (DEAL-13..20).
    guard: dict = {"id": sub_id}
    for f in ("vin", "engine_number", "license_number"):
        if f in update:
            guard[f] = {"$in": [None, "", "TBC", "tbc"]}
    if "vin" in update:  # or still the unknown VIN read above, e.g. a spaced "t b c" (#456)
        guard["vin"]["$in"].append(sub.get("vin"))
    res = await db.submissions.update_one(guard, {"$set": update, "$push": {"license_disk_history": history_entry}})
    if res.matched_count == 0:
        raise HTTPException(409, "These details were just set by someone else. Refresh to see them.")
    refreshed = await db.submissions.find_one({"id": sub_id}, {"_id": 0})
    if refreshed and current.get("role") != "admin":  # never the vendor's PDF or payload (#390 review)
        refreshed = without_vendor_report(refreshed)
    return {"submission": refreshed}
