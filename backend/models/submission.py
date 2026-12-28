"""The submission form the app sends (validated on arrival)."""
from __future__ import annotations

import re
from datetime import datetime
from typing import Annotated, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, ValidationError, WrapValidator, field_validator, model_validator

from core.config import MAX_FEED_DAYS
from models.registration import PROVINCES

# Submit's "Extras fitted" chips and "Body panels" diagram (#631, the Car Feed prototype's EXTRAS and PANELS, in its
# order). Covering dealers see them (core/cover_view.py).
EXTRAS = ("Canopy", "Tonneau cover", "Tow bar", "Nudge bar", "Roll bar", "Aftermarket wheels", "Lift kit",
          "Aftermarket sound", "Non-factory leather", "Sunroof")
EXTRAS_OTHER_MAX = 60
BODY_PANELS = ("front_bumper", "bonnet", "windscreen", "roof", "rear_window", "boot", "rear_bumper",
          "left_front_fender", "left_front_door", "left_rear_door", "left_rear_quarter",
          "right_front_fender", "right_front_door", "right_rear_door", "right_rear_quarter")
BODY_STATES = ("Scratches", "Dents", "Resprayed", "Needs replacing")
LIGHT = ("Cracked", "Cloudy", "Moisture", "Not working", "Needs replacing")
MIRROR = ("Cracked", "Scratches", "Broken", "Not working", "Needs replacing")
SEAT = ("Torn", "Stained", "Worn", "Burn mark", "Needs replacing")
TRIM = ("Scratches", "Broken", "Worn", "Missing", "Needs replacing")
INTERIOR = {
    "left_front_seat": SEAT, "right_front_seat": SEAT,
    "left_front_trim": TRIM, "right_front_trim": TRIM,
    "left_rear_trim": TRIM, "right_rear_trim": TRIM,
    "rear_seats": SEAT, "boot_lining": ("Torn", "Stained", "Missing", "Needs replacing"),
    "carpets": ("Stained", "Torn", "Missing", "Needs replacing"),
    "dashboard": ("Cracked", "Scratches", "Worn", "Peeling", "Needs replacing"),
    "steering_wheel": ("Worn", "Peeling", "Scratches", "Damaged trim", "Needs replacing"),
    "centre_console": TRIM, "infotainment": ("Cracked", "Scratches", "Not working", "Needs replacing"),
    "glovebox": TRIM, "roof_lining": ("Sagging", "Stained", "Torn", "Needs replacing"),
}
# Existing glass may already carry any legacy panel condition.
PART_STATES = {
    **dict.fromkeys(BODY_PANELS, BODY_STATES),
    **dict.fromkeys(("windscreen", "rear_window"), (*BODY_STATES, "Chipped", "Cracked")),
    "left_headlight": LIGHT, "right_headlight": LIGHT, "left_taillight": LIGHT, "right_taillight": LIGHT,
    "left_mirror": MIRROR, "right_mirror": MIRROR, **INTERIOR,
}
MAP_PARTS = tuple(PART_STATES)
WHEEL_PARTS = {
    f"{position}_{kind}": states
    for position in ("left_front", "right_front", "left_rear", "right_rear", "spare")
    for kind, states in (
        ("tyre", ("Uneven wear", "Puncture", "Sidewall damage", "Needs replacing")),
        ("rim", ("Kerb rash", "Bent", "Cracked", "Needs replacing")),
    )
}
MECHANICAL = {
    "suspension": ("Knocking", "Leaking shock", "Worn bushes", "Uneven ride height"),
    "gearbox": ("Slipping", "Rough changes", "Fluid leak", "Delayed engagement"),
    "drivetrain": ("CV joints", "Differential noise", "Vibration", "Shaft wear"),
    "engine": ("Smoke", "Misfire", "Oil leak", "Overheating"),
    "electrical": ("Warning lights", "Battery", "Alternator", "Wiring fault"),
    "brakes": ("Worn pads", "Worn discs", "Vibration", "Brake noise"),
}
PART_STATES.update(WHEEL_PARTS)
PART_STATES.update({k: (*v, "Requires diagnosis") for k, v in MECHANICAL.items()})
PART_STATES = {k: (*v, "Other") for k, v in PART_STATES.items()}
# An untouched system is uninspected. An explicit all-clear is separate from a fault.
for system in MECHANICAL:
    PART_STATES[system] += ("No issues found",)
DETAILING = {
    "detail_valet": "Valet", "detail_polish": "Polish",
    "detail_underbody": "Underbody wash", "detail_engine": "Engine bay clean",
    "detail_odour": "Odour removal", "detail_seats": "Seat shampoo",
    "detail_headlights": "Headlight polish", "detail_other": "Other detailing",
}
PART_STATES.update({key: ("Other",) if key == "detail_other" else ("Required",) for key in DETAILING})


def other_parts(section: str) -> list[str]:
    """Independent, stable slots let each finding keep its own cost and evidence after edits."""
    return [f"{section}_other", *(f"{section}_other_{i}" for i in range(2, 13))]


OTHER_PARTS = {
    key: f"Other {label}" + (f" {i}" if i > 1 else "")
    for section, label in (("body", "exterior"), ("interior", "interior"),
                           ("wheels", "wheel item"), ("mechanical", "mechanical item"))
    for i, key in enumerate(other_parts(section), 1)
}
PART_STATES.update(dict.fromkeys(OTHER_PARTS, ("Other",)))
OTHER_MAX = 120
TREAD_MAX = 50
PANELS = tuple(PART_STATES)
PANEL_STATES = tuple(dict.fromkeys(state for states in PART_STATES.values() for state in states))
PANEL_RECON_MAX = 10_000_000
MICRONS_MAX = 5_000  # a paint-meter reading; factory paint is about 100
OverallCondition = Literal["Excellent", "Very good", "Good", "Fair"]
# The four areas a dealer rates, and each one's share of the stored `condition` (the market estimate and lists read it).
AREA_WEIGHTS = {"mechanical_condition": 0.30, "cosmetic_condition": 0.25, "interior_condition": 0.25, "history_condition": 0.20}


def area_word(score) -> str:
    """A stored 1-10 rating as the word the dealer picked: the app's cut-offs (mobile redesign/submit/model.ts pillOf)."""
    return "Poor" if score <= 3 else "Fair" if score <= 6 else "Good"


def condition_score(ratings: dict) -> int:
    """The stored `condition`, as services/submission_builder works it out on submission."""
    return round(sum(ratings[key] * weight for key, weight in AREA_WEIGHTS.items()))
ServiceHistory = Literal[
    "Full Service History with Agents",
    "Full Service History with Agents & Non-Agents",
    "Partial Service History",
    "No Service History",
]
INTERVAL_KM = (5_000, 50_000)  # the shortest and longest service interval taken as one
SERVICED_KM_MAX = 1_000_000  # no services are listed for a car beyond this (mobile redesign/vehicle/model.ts too)


class ServiceRecord(BaseModel):
    """Which of the services due by the car's mileage are in its service book: 15 000 and 30 000 of a car serviced every
    15 000 km (#1569). `first_km` is where they start when that isn't the interval itself: 10 000, then 25 000 and 40 000.
    Left out altogether when the dealer skips it."""
    model_config = ConfigDict(extra="forbid")
    interval_km: int = Field(ge=INTERVAL_KM[0], le=INTERVAL_KM[1])
    first_km: int | None = Field(default=None, ge=INTERVAL_KM[0], le=INTERVAL_KM[1])
    done: list[int] = Field(min_length=1, max_length=200)

    @model_validator(mode="after")
    def _due(self):
        first = self.first_km or self.interval_km
        if any(km < first or km > SERVICED_KM_MAX or (km - first) % self.interval_km for km in self.done):
            raise ValueError("Each service must fall on the interval")
        self.done = sorted(set(self.done))
        return self


def clean_extras(value) -> list[str]:
    """The extras fitted: names from EXTRAS only (an unknown one is refused), each once, in EXTRAS's order."""
    if value is None:
        return []
    if not isinstance(value, list) or any(x not in EXTRAS for x in value):
        raise ValueError(f"extras_fitted: each must be one of {', '.join(EXTRAS)}")
    return [x for x in EXTRAS if x in value]


def clean_extras_other(value) -> Optional[str]:
    """Other extras, typed: one short line, never markup (#162); blank is none."""
    if value is None:
        return None
    if not isinstance(value, str) or len(value) > EXTRAS_OTHER_MAX or "\n" in value:
        raise ValueError(f"extras_other must be one line of at most {EXTRAS_OTHER_MAX} characters")
    return value.strip().replace("<", "‹").replace(">", "›") or None


_DESCRIPTION_REMINDER = re.compile(r"\bcheck\s+description\s+[0-9]+\b", re.I)


def clean_panels(value, *, draft=False, inspection_preview=False) -> list[dict]:
    """Normalise old and new clients into one ordered record per panel. Readings remain separate from rand."""
    if value is None:
        return []
    if not isinstance(value, list) or len(value) > len(PANELS):
        raise ValueError("marked_panels must be a list of panels")
    seen: dict[str, dict] = {}
    ids = set()
    for i, p in enumerate(value):
        if not isinstance(p, dict) or p.get("panel") not in PANELS or p["panel"] in ids:
            raise ValueError(f"marked panel {i + 1}: panel must be one of {', '.join(PANELS)}, each once")
        ids.add(p["panel"])
        state, microns = p.get("state"), p.get("microns")
        allowed = PART_STATES[p["panel"]]
        if state is not None and state not in allowed:
            raise ValueError(f"marked panel {i + 1}: state must be one of {', '.join(allowed)}")
        additional = p.get("additional_states", [])
        if (not isinstance(additional, list) or len(additional) > len(allowed)
                or any(item not in allowed for item in additional)):
            raise ValueError(f"marked panel {i + 1}: additional states must be a list of known conditions")
        # Old builds replace only state, leaving stale or repeated additional choices behind.
        choices = [item for item in allowed if item == state or item in additional]
        state = choices[0] if choices else None
        additional = choices[1:]
        note = p.get("note")
        if p["panel"] in DETAILING and not state:
            raise ValueError("Choose a detailing service before adding a cost")
        if p["panel"] in OTHER_PARTS and not state:
            raise ValueError("Choose Other before adding a cost")
        if note is not None:
            if (p["panel"] not in DETAILING or not isinstance(note, str) or len(note) > OTHER_MAX
                    or (note and not note.isprintable())):
                raise ValueError(f"Use one line of up to {OTHER_MAX} characters for detailing notes")
            note = note.strip().replace("<", "‹").replace(">", "›")
        other = p.get("other")
        if other is not None and (not isinstance(other, str) or len(other) > OTHER_MAX or not other.isprintable()):
            raise ValueError(f"Describe other damage in one line of up to {OTHER_MAX} characters")
        other = (other or "").strip().replace("<", "‹").replace(">", "›")
        if not (draft or inspection_preview) and any(_DESCRIPTION_REMINDER.search(s) for s in (other, note or "")):
            raise ValueError(f"Describe the item on {panel_name(p['panel'])} in English.")
        if "Other" in choices and not other and not draft:
            raise ValueError(f"{panel_name(p['panel'])} needs a description for Other")
        if other and "Other" not in choices:
            raise ValueError("Select Other before adding a description")
        tread = p.get("tread_mm")
        if tread is not None and (not p["panel"].endswith("_tyre") or type(tread) not in (float, int)
                                  or not 0 <= tread <= TREAD_MAX or round(tread, 1) != tread):
            raise ValueError(f"Tyre tread must be 0 to {TREAD_MAX} mm with at most one decimal place")
        if microns is not None and p["panel"] not in MAP_PARTS:
            raise ValueError("Paint readings are not accepted for wheel or mechanical parts")
        cost = p.get("recon_zar")
        if "No issues found" in choices and (len(choices) > 1 or cost):
            raise ValueError("An all-clear cannot be combined with faults or a repair cost")
        if cost is not None and (type(cost) is not int or not 0 <= cost <= PANEL_RECON_MAX):
            raise ValueError(f"marked panel {i + 1}: recon must be whole rand between R0 and R10,000,000")
        if microns is not None and (isinstance(microns, bool) or not isinstance(microns, int) or not 1 <= microns <= MICRONS_MAX):
            raise ValueError(f"marked panel {i + 1}: microns must be a whole number from 1 to {MICRONS_MAX}")
        if state or microns or cost or tread is not None:
            seen[p["panel"]] = {"panel": p["panel"], "state": state, "microns": microns}
            if note:
                seen[p["panel"]]["note"] = note
            if other:
                seen[p["panel"]]["other"] = other
            if tread is not None:
                seen[p["panel"]]["tread_mm"] = tread
            if cost:
                seen[p["panel"]]["recon_zar"] = cost
            if additional:
                seen[p["panel"]]["additional_states"] = additional
    return [seen[k] for k in PANELS if k in seen]


def panel_name(key: str) -> str:
    if key in OTHER_PARTS:
        return OTHER_PARTS[key]
    if key in DETAILING:
        return DETAILING[key]
    if key.endswith("_trim"):
        return key.replace("_trim", "_door_trim").replace("_", " ").capitalize()
    return "Boot or tailgate" if key == "boot" else key.replace("_", " ").capitalize()


def duplicate_valet(rows, marks):
    """Manual Valet lines from older clients retain their photos and supplier."""
    return any(m["panel"] == "detail_valet" for m in marks or []) and any(
        not row.get("body_panel") and (row.get("category") or row.get("label")) == "Valet"
        for row in rows
    )


def panel_recon_lines(marks):
    """Derived rows use ordinary recon accounting and suppliers, never private inspection media."""
    for mark in marks or []:
        if (isinstance(mark, dict) and mark.get("panel") in PANELS and type(mark.get("recon_zar")) is int
                and 0 < mark["recon_zar"] <= PANEL_RECON_MAX):
            key = mark["panel"]
            category = "Interior / Trim" if key in INTERIOR else "Windscreen" if key == "windscreen" else "Bodywork"
            area = "Interior" if key in INTERIOR else "Panel"
            if key in WHEEL_PARTS:
                category = "Tyres" if key.endswith("_tyre") else "Rims"
                area = "Wheel"
            elif key in MECHANICAL:
                category = area = "Mechanical"
            elif key in DETAILING:
                category, area = "Valet", "Detailing"
            elif key in OTHER_PARTS:
                if key.startswith("interior_"):
                    category, area = "Interior / Trim", "Interior"
                elif key.startswith("mechanical_"):
                    category = area = "Mechanical"
                elif key.startswith("wheels_"):
                    category = "Tyres" if re.search(r"\bt[yi]res?\b", mark.get("other", ""), re.I) else "Rims"
                    area = "Wheel"
            description = f"{area} · {panel_name(key)}"
            if key in OTHER_PARTS and mark.get("other"):
                # The derived label also appears on owner PDFs. Redact before checking its display limit.
                from core.cover_view import redact_contacts
                label = f"{area} · {redact_contacts(mark['other'])}"
                if len(label) <= 60:
                    description = label
            yield {"body_panel": key, "category": category, "label": category,
                   "area": description, "amount_zar": mark["recon_zar"]}


def clean_panel_photos(value, marks, *, allow_upload=False, allow_keep=False) -> dict:
    """The original slot keeps its name. Only two extra slots are legal per marked part."""
    from core.media_safety import check_image_value

    if not isinstance(value, dict):
        raise ValueError("Panel photos must be keyed by panel.")
    marked = {mark["panel"] + suffix for mark in marks for suffix in ("", "__2", "__3")}
    for panel, photo in value.items():
        if panel not in marked:
            raise ValueError("A panel photo must belong to a marked panel.")
        if allow_keep and photo == {"keep_photo": True}:
            continue
        check_image_value(photo, "Panel photo")
        if not isinstance(photo, str) or not (
            re.match(r"^data:image/(jpeg|png|webp);base64,", photo)
            or (allow_upload and re.fullmatch(r"upload:[0-9a-f]{32}", photo))
        ):
            raise ValueError("Choose a JPEG, PNG or WebP photo for the panel.")
    return value


# How the app names an uploaded photo on a recon line (#1029): `upload://<id>`, not a car photo's `upload:<id>`. A server
# from before recon uploads refuses the whole form for it (422, "not a link") before saving anything, and the app then
# sends the photos themselves; `upload:<id>` there would be dropped without a word (#1032 review). Never change one alone.
_RECON_UPLOAD = re.compile(r"upload://([0-9a-f]{32})")


def _recon_photo(value):
    """A recon line's photo; an uploaded one by its usual reference, as the car's photos (core/photo_store.uploaded)."""
    m = _RECON_UPLOAD.fullmatch(value) if isinstance(value, str) else None
    return f"upload:{m.group(1)}" if m else value


def recording_ids(value: list) -> list[str]:
    if (not isinstance(value, list) or len(value) > 12
            or any(not isinstance(item, str) or not re.fullmatch("[0-9a-f]{32}", item) for item in value)
            or len(set(value)) != len(value)):
        raise ValueError("Use up to 12 different inspection recordings.")
    return value


class Inspection(BaseModel):
    """What a look at the car gives: condition, service history and plans, damage and recon. Part of the submission
    form, and on its own for a car loaded unseen and completed after its deal (#1533): one set of rules for both."""
    # "Vehicle Unseen, Subject to View & Less to Spend" flag. When the dealer
    # is requesting a desktop valuation without having inspected the car,
    # every physical-inspection field below (condition ratings, recon,
    # service history, damage) becomes non-mandatory and the valuation is
    # flagged loudly in every UI + the PDF.
    unseen: Optional[bool] = False

    # Four condition pillars (1-10). We took over the old exterior/tyre
    # fields with the new mechanical/cosmetic/history pillars — interior
    # stays as-is. exterior_condition / tyre_condition are kept as optional
    # for backwards compatibility with legacy submissions.
    # When `unseen=True` these become optional (defaulted to a neutral 5
    # so scoring & downstream analytics don't blow up); the UI hides the
    # rating cards entirely in that mode.
    mechanical_condition: int = Field(default=5, ge=1, le=10)
    cosmetic_condition: int = Field(default=5, ge=1, le=10)
    interior_condition: int = Field(default=5, ge=1, le=10)
    history_condition: int = Field(default=5, ge=1, le=10)

    # Service history — optional when `unseen=True`.
    service_history: Optional[ServiceHistory] = None
    last_service_date: Optional[str] = None   # ISO date or None → "TBC"
    last_service_mileage: Optional[int] = None
    service_record: Optional[ServiceRecord] = None

    # The dealer's one-word overall condition from Submit step 3 (#211); shown to other dealers. The four 1-10
    # pillars above still drive the valuation.
    overall_condition: Optional[OverallCondition] = None
    marked_panels: list[dict] = []
    panel_photos: dict[str, str] = Field(default_factory=dict)

    @model_validator(mode="after")
    def _panel_details(self):
        clean_panel_photos(self.panel_photos, [] if self.unseen else self.marked_panels, allow_upload=True)
        # Rebuild tagged rows even on resubmission. Older clients copy category and area but drop
        # the tag, so recognise an unchanged echo of our generated line as well.
        derived = list(panel_recon_lines([] if self.unseen else self.marked_panels))
        echoes = {(row["area"], row["category"], row["amount_zar"]) for row in derived}
        manual = []
        for row in self.reconditioning_items:
            if "body_panel" in row:
                if row["body_panel"] not in PANELS:
                    raise ValueError("Unknown body panel on a recon line")
                continue
            if (not row.get("photos") and not row.get("photo") and isinstance(row.get("category"), str)
                    and (row.get("area"), row["category"], row.get("amount_zar")) in echoes):
                continue
            manual.append(row)
        if not self.unseen and duplicate_valet(manual, self.marked_panels):
            raise ValueError("Valet is already included in recon")
        self.reconditioning_items = manual + derived
        return self

    @field_validator("marked_panels", mode="before")
    @classmethod
    def _panels(cls, value):
        return clean_panels(value)

    # Damage / paint — optional when the vehicle is unseen (we can't
    # know paint or accident history without inspecting).
    paint_evidence: Optional[bool] = None
    # Optional detail selected when paint_evidence == True
    paint_quality: Optional[Literal["Excellent", "Fair", "Poor"]] = None
    accident_damage: Optional[bool] = None
    # Multiple damage categories identifiable in the dealer's inspection.
    # Free-string list so the enum can grow without a migration; the UI
    # currently offers: Cosmetic, Structural, Mechanical, Glass,
    # Electrical/Functional.
    accident_damage_types: list[str] = []

    # Reconditioning costs: list of {label: str, amount_zar: float}
    reconditioning_items: list[dict] = []

    @field_validator("reconditioning_items")
    @classmethod
    def _recon_amounts(cls, items: list[dict]) -> list[dict]:
        """Each amount must be a real, non-negative number of rand (CORE-18: text crashed the submission with a
        500 and negative amounts reduced the recon total). '1 500,50'-style input is accepted and normalised."""
        clean = []
        for i, item in enumerate(items or []):
            if not isinstance(item, dict):
                raise ValueError(f"reconditioning item {i + 1} must be an object")
            raw = item.get("amount_zar", 0)
            if isinstance(raw, str):
                raw = raw.replace(" ", "").replace("\u00a0", "").replace(",", ".") or "0"
            try:
                amount = float(raw if raw is not None else 0)
            except (TypeError, ValueError):
                raise ValueError(f"reconditioning item {i + 1}: amount must be a number") from None
            if amount != amount or amount in (float("inf"), float("-inf")) or amount < 0 or amount > 10_000_000:
                raise ValueError(f"reconditioning item {i + 1}: amount must be between R0 and R10,000,000")
            from core.media_safety import MAX_RECON_PHOTOS, check_image_value
            item = {**item, **({"photo": _recon_photo(item["photo"])} if "photo" in item else {}),
                    **({"photos": [_recon_photo(p) for p in item["photos"]]} if isinstance(item.get("photos"), list) else {})}
            pics = item.get("photos") if isinstance(item.get("photos"), list) else []
            if len(pics) > MAX_RECON_PHOTOS:
                raise ValueError(f"reconditioning item {i + 1}: at most {MAX_RECON_PHOTOS} photos")
            for pic in [*pics, item.get("photo")]:
                check_image_value(pic, f"reconditioning item {i + 1} photo")
            # The part of the car the line is for ("Rear bumper", #211): one short line, never markup (#162).
            area = item.get("area")
            if area is not None and (not isinstance(area, str) or len(area) > 60 or "\n" in area):
                raise ValueError(f"reconditioning item {i + 1}: area must be one line of at most 60 characters")
            area = (area or "").strip().replace("<", "‹").replace(">", "›") or None
            clean.append({**item, "area": area, "amount_zar": round(amount, 2)})
        return clean

    # Factory Warranty & Maintenance Plan status (dealer-declared at
    # valuation time). Kept independent so a car can be under Maintenance
    # Plan but not Factory Warranty, or vice versa. `None` = not answered
    # (legacy submissions).
    factory_warranty_status: Optional[Literal["active", "expired"]] = None
    maintenance_plan_status: Optional[Literal["active", "expired"]] = None
    service_plan_status: Optional[Literal["active", "expired"]] = None


class LoadedLocation(BaseModel):
    """Where the device was when the car was loaded (#1563), or why that isn't known. Admins only."""
    status: Literal["ok", "denied", "unavailable", "timeout"]
    lat: Optional[float] = Field(default=None, ge=-90, le=90, allow_inf_nan=False)
    lng: Optional[float] = Field(default=None, ge=-180, le=180, allow_inf_nan=False)
    accuracy_m: Optional[int] = Field(default=None, ge=0)
    read_at: Optional[datetime] = None  # by the device's clock
    # The form went on with another car, so what its draft holds is the last one's. Said by the app, never stored.
    another_car: bool = Field(default=False, exclude=True)

    @model_validator(mode="after")
    def _whole(self):
        if self.status == "ok" and (self.lat is None or self.lng is None):
            raise ValueError("a position needs both its numbers")
        if self.status != "ok":
            self.lat = self.lng = self.accuracy_m = self.read_at = None
        return self


def _never_refuses(value, handler):
    """A position that can't be read is left out: it must never stop a car being loaded, or its draft being saved."""
    try:
        return handler(value)
    except ValidationError:
        return None


SentLocation = Annotated[Optional[LoadedLocation], WrapValidator(_never_refuses)]


class VehicleSubmission(Inspection):
    # Kept with a new car only; an edited car keeps where it was first loaded (#1563).
    loaded_location: SentLocation = None

    # One-use private media references. The submission builder never copies them to the public vehicle record.
    inspection_recording_ids: list[str] = Field(default_factory=list, max_length=12)
    inspection_recording_draft_id: Optional[str] = Field(default=None, max_length=100)
    _recordings = field_validator("inspection_recording_ids")(recording_ids)

    # Progressive-filter picks (all now driven by /api/vehicles/options)
    make: str
    fuel_type: str
    year_of_production: int
    transmission: str
    model: str
    derivative: str
    year_registered: int

    # Optional: full manufacture-year range for the selected variant from the
    # Kredo flatfile. Included when the client resolves it at submission time.
    variant_manufacture_range: Optional[dict] = None
    # True iff `year_registered > variant_manufacture_range.max` — the vehicle
    # was registered after this variant was discontinued.
    registered_after_discontinued: Optional[bool] = None

    # Free-text / classic-vehicle submissions. When true, the dealer
    # bypassed the wheel-picker entirely because the vehicle predates
    # the M&M catalogue (e.g. 1981 Ferrari) or is a rare import not on
    # file. Backend stamps a sentinel `FREETEXT` M&M code, skips the
    # Kredo variant lookup, and flags the submission for admin review.
    manual_entry: Optional[bool] = False
    # The TransUnion lookup the dealer saw before submitting (POST /kredo/tu-values, `quote_id`): submitting accepts
    # its trade value as the valuation (#331, services/tu_valuation.py).
    tu_quote_id: Optional[str] = Field(default=None, max_length=64)
    # The dealer saw the warning that the VIN doesn't match the car picked, and carried on (#1044, core/vin_match).
    vin_warning_skipped: bool = False
    # The app's last VIN check couldn't answer (offline, slow, failed), so it isn't known whether a warning would have
    # shown; with vin_warning_skipped, the dealer had already carried on past one for the same car (#1044 review).
    vin_check_unavailable: bool = False
    # The registration plate the dealer typed (or the disc's), as the app sends it: kept so the TransUnion quote can
    # be checked against it (#331) and the TU refresh can find a plate without a scanned disc.
    license_number: Optional[str] = Field(default=None, max_length=20)

    # Auto-filled from the license disc scan (may be "TBC")
    colour: str
    vin: Optional[str] = "TBC"
    engine_number: Optional[str] = "TBC"
    license_disk_data: Optional[str] = None
    # Base64 photo of the physical licence disc (from live-camera capture or
    # a gallery upload). Stored with the submission (core.storage) for permanent
    # attachment to the submission.
    license_disk_photo: Optional[str] = None

    # Legacy (deprecated) — accepted but not required by the new mobile form.
    exterior_condition: Optional[int] = Field(default=None, ge=1, le=10)
    tyre_condition: Optional[int] = Field(default=None, ge=1, le=10)
    # Windscreen — three simple options after the flow rewrite. "Chip" and
    # "Crack" from the legacy schema are still accepted for historical
    # submissions but new submissions must use one of the new options.
    # Optional when `unseen=True` (the dealer hasn't inspected the glass yet).
    windscreen_condition: Optional[Literal[
        "Perfect", "Chip Repairs", "Needs Replacement",
        "Chip", "Crack",  # legacy
    ]] = None

    # Photos: {front_quarter, front, driver_side, passenger_side, rear, interior}
    # (Feb 2027 Change 15 added front_quarter as the 6th slot. The dict
    #  schema is unchanged — any key is accepted; the mobile client is
    #  the source of truth for the required set.)
    photos: dict
    mileage: int
    # Body type, picked on Submit (dealer portal redesign #211); Give cover filters by it.
    body_type: Optional[Literal["Hatchback", "Sedan", "SUV", "Bakkie"]] = None
    # The car's province, picked on Submit (#1558). None: its dealership's, whatever that is at the time.
    province: Optional[Literal[PROVINCES]] = None  # type: ignore[valid-type]
    # How many days the car stays in the live feed, the dealer's choice on Submit (#1063). Not sent: the default, or
    # on a re-submit what the original had.
    feed_days: Optional[int] = Field(default=None, strict=True, ge=1, le=MAX_FEED_DAYS)
    # Submit's Extras fitted and Body panels (#631): validated by clean_extras, clean_extras_other and clean_panels.
    extras_fitted: list[str] = []
    extras_other: Optional[str] = None

    @field_validator("extras_fitted", mode="before")
    @classmethod
    def _extras(cls, value):
        return clean_extras(value)

    @field_validator("extras_other", mode="before")
    @classmethod
    def _extras_other(cls, value):
        return clean_extras_other(value)

    @field_validator("make", "model", "derivative", "colour", "vin", "engine_number", "fuel_type", "transmission", mode="before")
    @classmethod
    def _no_markup(cls, value):
        """PDF paragraphs are markup (pdf_safety.py): angle brackets typed into a car's details would be read as
        formatting on a TradeAPP document (#162). They become the look-alike quotation marks instead."""
        return value.replace("<", "\u2039").replace(">", "\u203a") if isinstance(value, str) else value

    @field_validator("vin")
    @classmethod
    def _vin(cls, value):
        """A VIN not yet known (missing, blank or "TBC" in any case or spacing) is stored as "TBC" (None stays None);
        any other must be a VIN (#456), stored without spaces and in upper case."""
        from core.vin import VIN_RE, VIN_RULE, typed_vin, vin_unknown
        if value is None:
            return None
        if vin_unknown(value):
            return "TBC"
        vin = typed_vin(value)
        if not VIN_RE.match(vin):
            raise ValueError(VIN_RULE)
        return vin

    @field_validator("photos")
    @classmethod
    def _photo_values(cls, photos: dict) -> dict:
        """Each photo is uploaded image data (or a link to our own image host), never an address to fetch (#157)."""
        from core.media_safety import MAX_PHOTOS, check_image_value
        if len(photos or {}) > MAX_PHOTOS:
            raise ValueError(f"at most {MAX_PHOTOS} photos")
        for slot, value in (photos or {}).items():
            check_image_value(value, f"photo '{str(slot)[:40]}'")
        return photos

    @field_validator("license_disk_photo")
    @classmethod
    def _disc_photo(cls, value):
        from core.media_safety import check_image_value
        check_image_value(value, "licence disc photo")
        return value

    # Rim size in inches — no longer collected on the form (removed 2026-07)
    # but the field is kept optional so historic drafts / API callers still
    # validate. The AI tyre estimate now assumes OEM factory rim size.
    rim_size: Optional[int] = Field(default=None, ge=12, le=26)

    # Live Submissions Ticker (Feb 2026) — persisted so the dealer-home
    # ticker can distinguish "for Cover" vs "for Trade" at submit time.
    # No migration needed: missing field on legacy docs reads as falsy
    # which maps correctly to "for Trade".
    seeking_cover: bool = False
