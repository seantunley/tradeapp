"""Edits to captured inspection details and reconditioning estimates."""
from datetime import datetime, timezone
from decimal import Decimal
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

import docstore
from core import business_events, condition_covers, notify_outbox, photo_store
from core.auth import get_current_user
from core.car_fields import TITLE, car_fields
from core.deals import feed_until, open_until
from core.cover_view import RECON_CATEGORIES
from core.db import db
from core.media_safety import MAX_RECON_PHOTOS, check_image_value
from core.tenancy import owns, write_guard
from models.submission import (AREA_WEIGHTS, Inspection, OverallCondition, ServiceHistory, _recon_photo, clean_extras, clean_extras_other, clean_panel_photos,
                               clean_panels, condition_score, duplicate_valet, panel_recon_lines)

router = APIRouter()
RECON = photo_store.RECON
AREAS = tuple(AREA_WEIGHTS)  # the four ratings behind the overall word (#1037)
FIELDS = ("overall_condition", *AREAS, "service_history", "extras_fitted", "extras_other", "marked_panels")
Rating = Annotated[int, Field(strict=True, ge=1, le=10)]
RECON_FIELDS = ("body_panel", "category", "label", "area", "description", "amount_zar")
RECON_EDIT_FIELDS = ("category", "area", "amount_zar")
PROJECTION = car_fields(*FIELDS, RECON, "reconditioning_total_zar", "reference", "condition_revision",
                        "condition_edited_at", "body_panels_edited_at", "panel_photo_ids", "retracted", "deleted_at", "unseen")


class ReconLine(BaseModel):
    model_config = ConfigDict(extra="forbid")
    index: int | None = Field(default=None, ge=0)
    category: str | None = None
    area: str | None = Field(default=None, max_length=60)
    amount_zar: Decimal | None = Field(default=None, gt=0, le=100_000_000, decimal_places=2)

    @field_validator("category")
    @classmethod
    def category_is_known(cls, value):
        if value not in RECON_CATEGORIES:
            raise ValueError("Choose a reconditioning category")
        return value

    @field_validator("area")
    @classmethod
    def one_line(cls, value):
        return clean_extras_other(value)

    @model_validator(mode="after")
    def require_new_line_fields(self):
        if self.index is None and (self.category is None or self.amount_zar is None):
            raise ValueError("New reconditioning items need a category and an amount above zero")
        if "amount_zar" in self.model_fields_set and self.amount_zar is None:
            raise ValueError("Enter a reconditioning amount above zero")
        return self


class ConditionEdit(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: int = Field(ge=0)
    confirm_covers: str | None = Field(default=None, min_length=64, max_length=64)
    overall_condition: OverallCondition | None = None
    mechanical_condition: Rating | None = None
    cosmetic_condition: Rating | None = None
    interior_condition: Rating | None = None
    history_condition: Rating | None = None
    service_history: ServiceHistory | None = None
    extras_fitted: list[str] = Field(default_factory=list)
    extras_other: str | None = None
    marked_panels: list[dict] = Field(default_factory=list)
    reconditioning_items: list[ReconLine] = Field(default_factory=list)
    panel_photos: dict[str, str] = Field(default_factory=dict)

    @model_validator(mode="after")
    def validate_attachments(self):
        # Adding evidence uses the complete current selection, even on a photo-only save.
        clean_panel_photos(self.panel_photos, self.marked_panels, allow_upload=True)
        if any(getattr(self, key) is None for key in self.model_fields_set.intersection(AREAS)):
            raise ValueError("Rate each area Poor, Fair or Good")
        return self

    _extras = field_validator("extras_fitted", mode="before")(clean_extras)
    _extras_other = field_validator("extras_other", mode="before")(clean_extras_other)
    _panels = field_validator("marked_panels", mode="before")(clean_panels)


class SeenLine(ReconLine):
    """A recon line on the car being completed. One saved earlier is named by its `index` and keeps its photos.
    ponytail: new photos go on a new line; adding them to a saved one needs the two sets joined."""
    photos: list[str] = Field(default_factory=list, max_length=MAX_RECON_PHOTOS)

    @field_validator("photos")
    @classmethod
    def photos_are_images(cls, value):
        value = [_recon_photo(photo) for photo in value]
        for photo in value:
            check_image_value(photo, "Reconditioning photo")
        return value

    @model_validator(mode="after")
    def saved_lines_keep_their_photos(self):
        if self.index is not None and self.photos:
            raise ValueError("Add new photos on a new reconditioning line")
        return self


class SeenVehicle(Inspection):
    """The recon, service history and condition of a car loaded unseen, by Submit's own rules (#1533). `marked_panels`
    and `reconditioning_items` are the whole list when sent, as for a condition edit; left out, what is saved stays."""
    model_config = ConfigDict(extra="forbid")
    revision: int = Field(ge=0)
    unseen: Literal[False] = False
    overall_condition: OverallCondition
    mechanical_condition: Rating
    cosmetic_condition: Rating
    interior_condition: Rating
    history_condition: Rating
    service_history: ServiceHistory
    reconditioning_items: list[SeenLine] = Field(default_factory=list)

    # Submit's checks of the same names work on its own kind of line, and rebuild the list: SeenLine and
    # sync_panel_costs do that here, with the saved lines.
    @field_validator("reconditioning_items")
    @classmethod
    def _recon_amounts(cls, lines):
        return lines

    @model_validator(mode="after")
    def _panel_details(self):
        clean_panel_photos(self.panel_photos, self.marked_panels, allow_upload=True)
        return self


# What the completing form also starts from, beside the snapshot: a car can hold these from before it was marked unseen.
SAVED = ("last_service_date", "last_service_mileage", "factory_warranty_status", "maintenance_plan_status",
         "service_plan_status", "paint_evidence", "paint_quality", "accident_damage", "accident_damage_types")


# What the form finds the service interval by, and the mileage the services are due by (#1569).
CAR = ("make_name", "model_name", "derivative_name", "year_of_production", "fuel_type", "mileage")


async def editable(current, sub, *, write=True):
    if not sub or sub.get("deleted_at"):
        raise HTTPException(404, "Valuation not found")
    if not await owns(current, sub, write=write):
        raise HTTPException(403, "Only the submitting dealership can edit these details.")
    if sub.get("retracted"):
        raise HTTPException(409, "This valuation was withdrawn. Open its replacement to make changes.")


def line_details(item):
    return {key: item[key] for key in RECON_FIELDS if key in item}


def snapshot(sub):
    return {
        "panel_photo_ids": sub.get("panel_photo_ids") or [],
        "revision": sub.get("condition_revision") or 0,
        **{key: sub.get(key) for key in FIELDS},
        "unseen": bool(sub.get("unseen")),
        RECON: [line_details(row) for row in sub.get(RECON) or []],
        "condition_edited_at": sub.get("condition_edited_at"),
        "body_panels_edited_at": sub.get("body_panels_edited_at"),
        "reconditioning_total_zar": sub.get("reconditioning_total_zar"),
    }


def recon_changes(before, lines, *, editing_panels):
    after, sources = [], []
    for line in lines:
        index = line.index
        if index is not None and (index >= len(before) or index in sources):
            raise HTTPException(422, "Each existing reconditioning line must be used at most once.")
        update = line.model_dump(include=set(RECON_EDIT_FIELDS), exclude_unset=True)
        if index is not None and before[index].get("body_panel") and update:
            if editing_panels:
                raise HTTPException(422, "Edit this repair cost in Vehicle condition.")
            # Older editors send the generated rows as editable lines. Keep the source index
            # for duplicate checks but take the amount only from the stored panel.
            update = {}
        if "amount_zar" in update:
            update["amount_zar"] = float(update["amount_zar"])
        if "category" in update:
            update["label"] = update["category"]
        if index is None or update:
            item = {**(before[index] if index is not None else {}), **update}
        else:
            item = before[index]
        after.append(item)
        sources.append(index)
    return after, sources


def sync_panel_costs(before, lines, marks, *, editing_panels=False):
    """Keep manual lines and their source indices, then upsert one row per priced panel by ID."""
    if lines is None:
        rows, sources = before, range(len(before))
    else:
        rows, sources = recon_changes(before, lines, editing_panels=editing_panels)
    result, indices = [], []
    for row, index in zip(rows, sources):
        if not row.get("body_panel"):
            result.append(row)
            indices.append(index)
    if duplicate_valet(result, marks):
        raise HTTPException(422, "Valet is already included in recon.")
    linked = {r["body_panel"]: i for i, r in enumerate(before) if r.get("body_panel")}
    for line in panel_recon_lines(marks):
        source = linked.get(line["body_panel"])
        result.append({**before[source], **line} if source is not None else line)
        indices.append(source)
    return result, indices


def _priced_panels(marks):
    """Keep all the inspection fields except private instructions for the detailer."""
    return [{k: v for k, v in mark.items() if k != "note"} for mark in marks or []]


def audit_recon(items):
    # Financial and descriptive data only. The photograph store keeps the attachments with their lines.
    return {str(i): {**line_details(item), "supplier_id": (item.get("supplier") or {}).get("id")}
            for i, item in enumerate(items)}


@router.get("/submissions/{sub_id}/condition")
async def get_submission_condition(sub_id: str, current: dict = Depends(get_current_user)):
    """Load the current edit snapshot without fetching vehicle media or asking a supplier."""
    sub = await db.submissions.find_one({"id": sub_id}, {**PROJECTION, **car_fields(*TITLE, *SAVED, *CAR, "year_registered", "deal.done")})
    await editable(current, sub, write=False)
    # The rest is for the page that completes a car loaded unseen (#1533).
    answer = {**snapshot(sub), "id": sub_id, "reference": sub.get("reference"), "name": condition_covers.car_title(sub),
              "dealership_id": sub.get("dealership_id"), "can_complete": bool(sub.get("unseen")) and _deal_done(sub)}
    if not answer["can_complete"]:
        return answer
    from routes.submissions import _photo_signer
    shown = await photo_store.with_recon({"id": sub_id, RECON: sub.get(RECON) or []}, sign=_photo_signer(current))
    panels = await photo_store.links(sub_id, _photo_signer(current), (photo_store.PANEL_PHOTOS,)) if sub.get("panel_photo_ids") else None
    return {**answer, **{key: sub.get(key) for key in (*SAVED, *CAR)}, photo_store.PANEL_PHOTOS: (panels or {}).get(photo_store.PANEL_PHOTOS, {}),
            RECON: [{**line_details(row), "photos": row.get("photos") or []} for row in shown[RECON]]}


@router.patch("/submissions/{sub_id}/condition")
async def edit_submission_condition(sub_id: str, payload: ConditionEdit, current: dict = Depends(get_current_user)):
    """Save condition changes and their named audit entry in one transaction."""
    car = await db.submissions.find_one({"id": sub_id}, car_fields("deleted_at", "retracted"))
    await editable(current, car)
    prepared = None
    if payload.panel_photos:
        # Resolve and process only additions before taking the dealership lock.
        await photo_store.tables()
        media = {photo_store.PANEL_PHOTOS: payload.panel_photos}
        try:
            uploads = await photo_store.uploaded(media, current["id"], car.get("dealership_id"))
            prepared = await photo_store.prepare(media, uploads)
            await photo_store.stamp_panel_photos(prepared, current["id"], take_on=False)
        except photo_store.UploadRefused as exc:
            raise HTTPException(400, str(exc)) from None
    from routes.submission_edits import cover_state_lock
    await docstore.prepare(db, [docstore.AUDIT_COLLECTION, photo_store.MEDIA, "cover_offers", notify_outbox.COLL, "notification_deliveries"])
    async with write_guard(car.get("dealership_id") or current.get("dealership_id"), current):
        await docstore.lock(cover_state_lock(sub_id))
        fields = {**PROJECTION, **car_fields(*TITLE, "year_registered", "created_at", "submitted_at", "feed_days", "service_record")}
        sub = next(iter(await db.submissions.find_locked({"id": sub_id}, fields)), None)
        await editable(current, sub)
        old = snapshot(sub)
        if payload.revision != old["revision"]:
            raise HTTPException(409, "These details changed while you were editing. Reopen the editor to load the latest values.")
        update = {key: value for key, value in payload.model_dump(include=set(FIELDS), exclude_unset=True).items()
                  if value != sub.get(key)}
        if update.get("service_history") == "No Service History" and sub.get("service_record"):
            update["service_record"] = None  # the services ticked go with it (#1569)
        before, after = {key: sub.get(key) for key in update}, dict(update)
        if update.keys() & AREA_WEIGHTS.keys():
            if sub.get("unseen"):
                raise HTTPException(422, "This vehicle was submitted unseen, so its condition areas can't be rated.")
            ratings = {key: update.get(key, sub.get(key)) for key in AREAS}
            if None not in ratings.values():
                update["condition"] = condition_score(ratings)
        sources = list(range(len(old[RECON])))
        moved_lines = {}
        # Notes are audited, but do not rebuild recon or invalidate a dealer's price.
        panels_changed = ("marked_panels" in update
                          and _priced_panels(update["marked_panels"]) != _priced_panels(old["marked_panels"]))
        if RECON in payload.model_fields_set or panels_changed:
            old_lines = sub.get(RECON) or []
            manual = payload.reconditioning_items if RECON in payload.model_fields_set else None
            new_lines, sources = sync_panel_costs(
                old_lines, manual, update.get("marked_panels", old["marked_panels"]),
                editing_panels="marked_panels" in payload.model_fields_set,
            )
            if new_lines != old_lines or sources != list(range(len(old_lines))):
                total = sum((Decimal(str(line.get("amount_zar") or 0)) for line in new_lines), Decimal(0))
                update.update({RECON: new_lines, "reconditioning_total_zar": float(total)})
                before.update({RECON: audit_recon(old_lines), "reconditioning_total_zar": sub.get("reconditioning_total_zar")})
                after.update({RECON: audit_recon(new_lines), "reconditioning_total_zar": float(total)})
                moved_lines = {str(index): source for index, source in enumerate(sources) if index != source}
        # Evidence alone does not change the vehicle description or price. No media writes before consent.
        affects_covers = panels_changed or bool(update.keys() - {"marked_panels"})
        covers = await condition_covers.check_covers(sub, payload.confirm_covers) if affects_covers else []
        if RECON in update:
            try:
                await photo_store.rebind_recon(sub_id, sub.get(RECON) or [], update[RECON], sources)
            except ValueError as exc:
                raise HTTPException(409, str(exc)) from exc
        if prepared:
            try:
                ids = await photo_store.append_panel_photos(sub_id, old["panel_photo_ids"], prepared)
            except photo_store.UploadRefused as exc:
                raise HTTPException(400, str(exc)) from None
            update["panel_photo_ids"] = ids
            before["panel_photo_ids"] = old["panel_photo_ids"]
            after["panel_photo_ids"] = ids
        if update:
            now = datetime.now(timezone.utc).isoformat()
            if affects_covers:
                update["cover_revision"] = old["revision"] + 1
            update.update(condition_revision=old["revision"] + 1, condition_edited_at=now)
            if "marked_panels" in update or prepared:
                update["body_panels_edited_at"] = now
            async with business_events.change():
                if covers:
                    await condition_covers.cancel_covers(sub, covers, update["condition_revision"], now)
                    for cover in covers:
                        await business_events.emit(
                            "cover.cancelled", "Cover cancelled because the vehicle condition changed",
                            "cover_offers", cover["id"], dealership_id=cover.get("agent_dealership_id"),
                            submission_id=sub_id, price_zar=cover.get("price_zar"), reason="vehicle changed",
                            condition_revision=update["condition_revision"], changed_by=current["id"],
                        )
                    update["cover_relisted_at"] = now
                await db.submissions.update_one({"id": sub_id}, {"$set": update})
                await business_events.emit(
                    "submission.condition_updated", f"Condition or recon edited for {sub.get('reference') or sub_id}",
                    "submissions", sub_id, dealership_id=sub.get("dealership_id"), revision=update["condition_revision"],
                    before=before, after=after, **({"recon_sources": moved_lines} if moved_lines else {}),
                )
        return {**snapshot({**sub, **update}), "recon_sources": sources,
                **({"cancelled_covers": [c["id"] for c in covers], "feed_until": feed_until({**sub, **update}),
                    "valuation_valid_until": open_until({**sub, **update}), "open_cover_count": 0,
                    "highest_cover_zar": None, "top_cover_zar": None, "top_cover_id": None} if covers else {})}


def _deal_done(sub):
    return (sub.get("deal") or {}).get("done") is True


def completable(sub):
    """A car loaded unseen takes these details once, and only with its deal done: until then it is offered, covered and
    valued as unseen (#1533)."""
    if not sub.get("unseen"):
        raise HTTPException(409, "The condition and recon of this vehicle are already recorded.")
    if not _deal_done(sub):
        raise HTTPException(409, "Record the deal as done before adding the condition and recon of a vehicle loaded unseen.")


@router.post("/submissions/{sub_id}/condition")
async def complete_unseen_vehicle(sub_id: str, payload: SeenVehicle, current: dict = Depends(get_current_user)):
    """The recon, service history and condition of a car loaded "Vehicle unseen", now that its deal is done and the
    dealership has it (#1533). The same record is completed: no new version and no valuation, and its price, deal and
    covers stay as they are. Every dealer who can open the car then sees the details in place of "Subject to View", and
    the dealers whose covers stood until the deal are told."""
    from routes.submission_edits import cover_state_lock
    from routes.submissions import _prepared_media
    from services.submission_builder import inspection_fields, recon_rows

    fields = {**PROJECTION, **car_fields(*TITLE, "year_registered", "deal.done"), **dict.fromkeys(inspection_fields(payload), 1)}
    car = await db.submissions.find_one({"id": sub_id}, fields)
    await editable(current, car)
    completable(car)
    # The photos are checked and processed before the car is locked, as on Submit; `doc` is what they are stored for.
    new = [{**line.model_dump(include={"category", "area", "photos"}), "label": line.category, "amount_zar": float(line.amount_zar)}
           for line in payload.reconditioning_items if line.index is None]
    doc = {"id": sub_id, "dealership_id": car.get("dealership_id"), RECON: await recon_rows(new, sub_id)}
    media = await _prepared_media(doc, current, payload.panel_photos, take_on=False)
    await docstore.prepare(db, [docstore.AUDIT_COLLECTION, photo_store.MEDIA, "cover_offers", notify_outbox.COLL, "notification_deliveries"])
    try:
        async with photo_store.staged(media), write_guard(car.get("dealership_id") or current.get("dealership_id"), current):
            await docstore.lock(cover_state_lock(sub_id))
            sub = next(iter(await db.submissions.find_locked({"id": sub_id}, fields)), None)
            await editable(current, sub)
            completable(sub)
            revision = sub.get("condition_revision") or 0
            if payload.revision != revision:
                raise HTTPException(409, "These details changed while you were editing. Open the vehicle again to load the latest values.")
            now = datetime.now(timezone.utc).isoformat()
            # What was saved while the car was unseen stays (review of #1537): its lines with their photos, and every photo.
            before, sent = sub.get(RECON) or [], payload.model_fields_set
            marks = payload.marked_panels if "marked_panels" in sent else sub.get("marked_panels") or []
            rows, sources = sync_panel_costs(before, payload.reconditioning_items if RECON in sent else None, marks, editing_panels=True)
            added = iter(doc[RECON])
            rows = [next(added) if source is None and not row.get("body_panel") else row for row, source in zip(rows, sources)]
            try:
                await photo_store.rebind_recon(sub_id, before, rows, sources, added=media)
            except ValueError as exc:
                raise HTTPException(409, str(exc)) from exc
            saved_photos = sub.get("panel_photo_ids") or []
            update = {**inspection_fields(payload), "unseen": False, "marked_panels": marks, RECON: rows,
                      "reconditioning_total_zar": float(sum((Decimal(str(row.get("amount_zar") or 0)) for row in rows), Decimal(0))),
                      "panel_photo_ids": sorted({*saved_photos, *payload.panel_photos}), "condition_revision": revision + 1,
                      "cover_revision": revision + 1, "condition_edited_at": now, "body_panels_edited_at": now}
            async with business_events.change():
                await db.submissions.update_one({"id": sub_id}, {"$set": update})
                audited = [key for key in update if key not in (RECON, "cover_revision", "condition_edited_at", "body_panels_edited_at")]
                await business_events.emit(
                    "submission.condition_updated", f"Condition and recon added after the deal for {sub.get('reference') or sub_id}",
                    "submissions", sub_id, dealership_id=sub.get("dealership_id"), revision=revision + 1, loaded_unseen=True,
                    before={**{key: sub.get(key) for key in audited}, RECON: audit_recon(sub.get(RECON) or [])},
                    after={**{key: update[key] for key in audited}, RECON: audit_recon(rows)},
                )
                told = await condition_covers.tell_completed(sub, revision + 1)
            # Last, so the photo store's lock is held for these rows and the commit, not for every dealer's notice.
            if payload.panel_photos:
                await photo_store.append_panel_photos(sub_id, saved_photos, media)
            else:
                await photo_store.put(sub_id, media)
    except photo_store.UploadRefused as exc:  # an upload used or expired since it was checked: nothing was saved
        raise HTTPException(400, str(exc)) from None
    notify_outbox.kick()
    return {**snapshot({**sub, **update}), "told": told}
