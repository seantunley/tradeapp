"""Rules for the admin-only advertising planner. Never called from a dealer request."""
from __future__ import annotations

import re
import uuid
from datetime import date, datetime, timedelta, timezone
from typing import Literal, get_args

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator

from models.registration import PROVINCES

Placement = Literal["recon_footer", "history_footer", "reports_footer", "home_partner",
                    "cover_inline", "valuations_footer", "desk_footer", "partner_offers"]
PLACES = get_args(Placement)
# Numbers are stable storage keys, independent of page order. Original bookings and plans keep theirs.
FIRST_PROFILE = 61
FIRST_RATE = 161
LAST_RECORD = FIRST_RATE + len(PLACES) - 1
SAST = timezone(timedelta(hours=2))


class Form(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class Advertiser(Form):
    name: str = Field(min_length=1, max_length=50)
    kind: Literal["dealership", "manufacturer", "partner"]
    dealership_id: str = Field(default="", max_length=100)
    contact: str = Field(default="", max_length=120)
    domain: str = Field(default="", max_length=160)
    status: Literal["pending", "approved", "archived"] = "pending"

    @model_validator(mode="after")
    def valid(self):
        if bool(self.dealership_id) != (self.kind == "dealership"):
            raise ValueError("Only a dealership advertiser needs a registered dealership.")
        self.domain = self.domain.lower()
        if self.domain and not re.fullmatch(
            r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}", self.domain
        ):
            raise ValueError("Use a domain without a protocol, port or path.")
        return self


class ProfileSave(Form):
    profile: Advertiser
    revision: str | None
    image_base64: str = ""


class Rate(Form):
    placement: Placement
    daily_cents: int = Field(ge=0, le=100_000_000, strict=True)
    capacity: int = Field(ge=1, le=50, strict=True)


class RateSave(Form):
    rate: Rate
    revision: str | None


class Campaign(Form):
    advertiser: str = Field(min_length=1, max_length=50)
    profile_id: int | None = Field(default=None, ge=FIRST_PROFILE, lt=FIRST_RATE)
    headline: str = Field(min_length=1, max_length=64)
    detail: str = Field(default="", max_length=100)
    placement: Placement
    action: Literal["", "Learn more", "View offer", "Get a quote"] = ""
    destination: str = Field(default="", max_length=180)
    state: Literal["draft", "planned", "paused"] = "draft"
    start: date
    end: date
    province: str = ""
    group_id: str = Field(default="", max_length=100)
    priority: int = Field(default=1, ge=1, le=5, strict=True)
    daily_cap: int = Field(default=2, ge=1, le=12, strict=True)

    @model_validator(mode="after")
    def valid(self):
        if self.end < self.start or self.end - self.start > timedelta(days=365):
            raise ValueError("Choose an end date within 365 days of the start.")
        if self.province and self.province not in PROVINCES:
            raise ValueError("Unknown province.")
        if self.destination and (not self.action or not re.fullmatch(
                r"https://[a-z0-9.-]+(?:/[a-zA-Z0-9_./-]*)?", self.destination)
                or any(part in (".", "..") for part in self.destination.split("/"))):
            raise ValueError("Use a plain HTTPS destination on the advertiser's domain.")
        return self


class CampaignSave(Form):
    campaign: Campaign
    revision: str | None
    image_base64: str = ""


class Decision(Form):
    revision: str
    decision: Literal["submit", "approve", "return", "pause", "resume", "release"]
    note: str = Field(default="", max_length=200)


class Trial(Form):
    placement: Placement
    dealership_id: str = Field(min_length=1, max_length=100)
    event: Literal["next", "impression", "engagement", "click"] = "next"
    ticket: str = Field(default="", max_length=40)


def require(condition, message, status=409):
    if not condition:
        raise HTTPException(status, message)


def check_revision(prior, revision):
    require((prior is None and revision is None) or (prior and revision and prior["updated_at"] == revision),
            "This record changed. Refresh before continuing.")


def rate_number(key):
    return FIRST_RATE + PLACES.index(key)


def booked(rows, key):
    # Paused reservations count through their last South African day. Keep expired records for history.
    today = datetime.now(SAST).date().isoformat()
    return [r["campaign"] for r in rows if r.get("booking") and r["campaign"]["placement"] == key
            and r["campaign"]["end"] >= today]


def peak(windows):
    changes = {}
    for window in windows:
        start = date.fromisoformat(window["start"]).toordinal()
        after = date.fromisoformat(window["end"]).toordinal() + 1
        changes[start] = changes.get(start, 0) + 1
        changes[after] = changes.get(after, 0) - 1
    used = most = 0
    for key in sorted(changes):
        used += changes[key]
        most = max(most, used)
    return most


def active(row):
    return row and row.get("active", True) and not row.get("archived_at") and not row.get("deleted_at")


async def validate_plan(db, campaign, rows, *, submit=False):
    profile = next((r["profile"] for r in rows if r["slot_number"] == campaign.profile_id), None)
    if campaign.profile_id or submit:
        require(profile and profile["status"] == "approved", "Select an approved advertiser.")
        require(profile["name"] == campaign.advertiser, "The advertiser changed. Select it again.")
        if profile["kind"] == "dealership":
            require(active(await db.dealerships.find_one({"id": profile["dealership_id"]}, ACTIVE_FIELDS)),
                    "The advertiser's dealership is unavailable.")
    if campaign.destination:
        require(profile and campaign.destination[8:].split("/")[0] == profile["domain"],
                "The destination must match the approved domain.", 400)
    if campaign.group_id:
        require(active(await db.dealer_groups.find_one({"id": campaign.group_id}, ACTIVE_FIELDS)),
                "The selected group is unavailable.")
    if submit:
        require(campaign.state == "planned", "Mark the campaign Planned before submitting.")
        require(campaign.end >= datetime.now(SAST).date(), "The campaign window has ended.")
        require(bool(campaign.action) == bool(campaign.destination), "Add a destination or remove the action.")


ACTIVE_FIELDS = {"_id": 0, "id": 1, "active": 1, "deleted_at": 1, "archived_at": 1}
INVENTORY = {"_id": 0, "slot_number": 1, "profile": 1, "rate": 1, "campaign": 1, "booking": 1,
             "review": 1, "updated_at": 1}


async def inventory(db):
    return await db.advertising_slots.find({"slot_number": {"$gte": 11}}, INVENTORY).to_list(LAST_RECORD)


async def review(db, record, command, actor, now):
    check_revision(record, command.revision)
    campaign = Campaign.model_validate(record["campaign"])
    state = record.get("review", {}).get("status", "draft")
    action = command.decision
    booking = record.get("booking")
    allowed = {"submit": ("draft", "returned"), "approve": ("pending",), "return": ("pending",),
               "pause": ("approved",), "resume": ("paused",), "release": ("approved", "paused")}
    require(state in allowed[action], "Refresh to see the latest review state.")
    change = {"updated_at": now}
    next_state = {"submit": "pending", "return": "returned", "approve": "approved", "pause": "paused",
                  "resume": "approved", "release": "draft"}[action]
    previous = record.get("review", {})
    if action in ("approve", "return"):
        require(actor not in (record["updated_by"], previous.get("submitted_by")),
                "A different administrator must review this campaign.", 403)
    if action in ("submit", "approve", "resume"):
        rows = await inventory(db)
        await validate_plan(db, campaign, rows, submit=True)
        if action != "resume":
            rate = next((row for row in rows if row["slot_number"] == rate_number(campaign.placement)), None)
            require(rate, "Configure a rate and capacity for this placement.")
            profile = next(r for r in rows if r["slot_number"] == campaign.profile_id)
            quote = {"profile_revision": profile["updated_at"], "rate_revision": rate["updated_at"],
                     "daily_cents": rate["rate"]["daily_cents"],
                     "total_cents": rate["rate"]["daily_cents"] * ((campaign.end - campaign.start).days + 1)}
            if action == "submit":
                previous = {"submitted_by": actor, "quote": quote}
            else:
                require(previous.get("quote") == quote, "The quote or advertiser changed. Return for resubmission.")
                require(peak([*booked(rows, campaign.placement), record["campaign"]]) <= rate["rate"]["capacity"],
                        "No inventory available for these dates.")
                booking = {**quote, "reference": uuid.uuid4().hex[:16], "approved_by": actor, "approved_at": now}
    if action == "return":
        require(command.note, "Give the editor a reason for returning this campaign.", 400)
    if action == "release":
        booking, previous = None, {}
    change["review"] = {**previous, "status": next_state, "note": command.note, "at": now}
    change["booking"] = booking
    if record.get("image_ref") and record.get("image_ref_at") == record["updated_at"]:
        change["image_ref_at"] = now
    return change


def eligible(plan, site, groups, today):
    a = plan["campaign"]
    return (plan.get("booking") and plan.get("review", {}).get("status") == "approved"
            and a["state"] == "planned" and a["start"] <= today <= a["end"]
            and (not a.get("province") or a["province"] == site.get("province"))
            and (not a.get("group_id") or a["group_id"] in groups))


async def trial(db, payload, actor):
    """One test viewer per admin and site. Only an explicit simulator session can record test events."""
    now = datetime.now(SAST)
    today = now.date().isoformat()
    site = await db.dealerships.find_one({"id": payload.dealership_id}, {**ACTIVE_FIELDS, "province": 1})
    require(active(site), "Choose an active dealership.", 400)
    key = payload.placement
    rate_id = rate_number(key)
    rate = await db.advertising_slots.find_one({"slot_number": rate_id}, {"_id": 0, "trial": 1, "rate": 1})
    if not rate:
        return {"selected": None}
    rows = await inventory(db)
    candidates = [r for r in rows if r.get("booking") and r["campaign"]["placement"] == key]
    ids = list({r["campaign"]["group_id"] for r in candidates if r["campaign"].get("group_id")})
    groups = set()
    if ids:
        found = await db.dealer_groups.find({"id": {"$in": ids}}, {**ACTIVE_FIELDS, "dealership_ids": 1}).to_list(len(ids))
        groups = {g["id"] for g in found if active(g) and site["id"] in (g.get("dealership_ids") or [])}
    profiles = {r["slot_number"]: r for r in rows if r.get("profile")}
    linked = {r["profile"]["dealership_id"] for r in profiles.values() if r["profile"]["kind"] == "dealership"}
    active_ids = set()
    if linked:
        sites = await db.dealerships.find({"id": {"$in": sorted(linked)}}, ACTIVE_FIELDS).to_list(len(linked))
        active_ids = {row["id"] for row in sites if active(row)}
    valid = []
    for r in candidates:
        advertiser = profiles.get(r["campaign"]["profile_id"])
        if (advertiser and advertiser["profile"]["status"] == "approved"
                and (advertiser["profile"]["kind"] != "dealership" or advertiser["profile"]["dealership_id"] in active_ids)
                and advertiser["updated_at"] == r["booking"]["profile_revision"] and eligible(r, site, groups, today)):
            valid.append(r)
    pool = rate.get("trial", {})
    if pool.get("date") != today:
        pool = {"date": today, "viewers": []}
    viewers = pool["viewers"]
    viewer = next((v for v in viewers if v["admin"] == actor and v["site"] == site["id"]), None)
    if not viewer:
        require(len(viewers) < 100, "The daily test audience is full.", 429)
        viewer = {"admin": actor, "site": site["id"], "seen": {}}
        viewers.append(viewer)
    seen = viewer["seen"]
    if payload.event == "next":
        available = [r for r in valid if seen.get(r["booking"]["reference"], 0) < r["campaign"]["daily_cap"]]
        if not available:
            return {"selected": None}
        # Weighted fair rotation. Higher priority wins the first tie, caps are absolute.
        def rank(r):
            priority = r["campaign"]["priority"]
            return (seen.get(r["booking"]["reference"], 0) / priority, -priority, r["slot_number"])
        plan = min(available, key=rank)
        viewer["offer"] = {"ticket": uuid.uuid4().hex, "revision": plan["updated_at"], "number": plan["slot_number"],
                           "at": now.timestamp(), "events": []}
    else:
        offer = viewer.get("offer")
        require(offer and offer["ticket"] == payload.ticket and now.timestamp() - offer["at"] <= 900,
                "Run the preview again.")
        plan = next((r for r in valid if r["slot_number"] == offer["number"] and r["updated_at"] == offer["revision"]), None)
        require(plan, "Campaign no longer eligible.")
        events = offer["events"]
        if payload.event in events:
            return {"recorded": False}
        required = {"impression": [], "engagement": ["impression"], "click": ["impression", "engagement"]}
        require(events == required[payload.event], "Complete the preview in order.")
        if payload.event == "click":
            require(plan["campaign"].get("destination"), "There is no action to test.")
        if payload.event == "impression":
            require(now.timestamp() - offer["at"] >= 1, "Wait for the card to be visible.")
            ref = plan["booking"]["reference"]
            seen[ref] = seen.get(ref, 0) + 1
        events.append(payload.event)
        number = plan["slot_number"]
        result = await db.advertising_slots.find_one({"slot_number": number}, {"_id": 0, "metrics": 1})
        metrics = result.get("metrics", {})
        bucket = metrics.setdefault(today, {"impression": 0, "engagement": 0, "click": 0})
        bucket[payload.event] += 1
        metrics = {d: metrics[d] for d in sorted(metrics)[-90:]}
        await db.advertising_slots.update_one({"slot_number": number}, {"$set": {"metrics": metrics}})
    await db.advertising_slots.update_one({"slot_number": rate_id}, {"$set": {"trial": pool}})
    if payload.event == "next":
        return {"selected": plan["slot_number"], "revision": plan["updated_at"], "ticket": viewer["offer"]["ticket"]}
    return {"recorded": True}
