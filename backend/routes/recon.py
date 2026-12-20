"""Read-only draft estimates. No submission id, grants, VIN, customer details or narrated notes."""
from __future__ import annotations

from datetime import date, datetime
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator

from core.auth import get_current_user
from core.db import db
from core.tenancy import live
from core.util import SAST
from models.submission import PART_STATES, panel_name
from routes.recon_costs import evidence
from services import recon_research
from services.recon_pricing import OPERATIONS, operation_for, options_for, quote

router = APIRouter(prefix="/recon")
Plan = Literal["active", "expired"]


class StrictInput(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, strict=True)


class Vehicle(StrictInput):
    pricing: Literal["market", "local"] = "market"
    make: str = Field(min_length=1, max_length=80)
    model: str = Field(min_length=1, max_length=120)
    derivative: str | None = Field(None, max_length=160)
    body_type: str | None = Field(None, max_length=64)
    year: int | None = Field(None, ge=1900, le=date.today().year + 1)
    mileage: int | None = Field(None, ge=0, le=9_999_999)
    warranty: Plan | None = None
    maintenance: Plan | None = None
    service: Plan | None = None
    paint: Literal["standard", "metallic", "pearl"] | None = None
    parts: Literal["original", "alternative"] | None = None
    repairer: Literal["approved", "independent"] | None = None
    tyre_size: str | None = Field(None, max_length=24, pattern=r"^[0-9A-Za-z ./+-]+$")


class Repair(StrictInput):
    panel: str = Field(max_length=48)
    states: list[str] = Field(min_length=1, max_length=16)
    operation: str | None = Field(None, max_length=48)

    @model_validator(mode="after")
    def validate_repair(self):
        if self.panel not in PART_STATES or not set(self.states).issubset(PART_STATES[self.panel]):
            raise ValueError("Unknown part or condition.")
        if self.operation is not None and self.operation not in options_for(self.panel):
            raise ValueError("Choose work that matches this part.")
        if "No issues found" in self.states and (len(self.states) > 1 or self.operation):
            raise ValueError("An all-clear cannot also be a repair.")
        return self


class Estimate(StrictInput):
    vehicle: Vehicle
    marks: list[Repair] = Field(max_length=80)

    @model_validator(mode="after")
    def unique_parts(self):
        if len({item.panel for item in self.marks}) != len(self.marks):
            raise ValueError("Combine findings for the same part.")
        return self


class Photo(StrictInput):
    panel: str = Field(max_length=48)
    image: str = Field(max_length=1_400_000, min_length=24)


async def dealer(current=Depends(get_current_user)):
    dealership_id = current.get("dealership_id")
    if current.get("role") != "dealer" or not dealership_id or current.get("view_all") or current.get("active") is False:
        raise HTTPException(403, "Choose an active dealership.")
    record = await db.dealerships.find_one({"id": dealership_id}, {
        "active": 1, "archived_at": 1, "deleted_at": 1, "province": 1})
    if not live(record):
        raise HTTPException(403, "Choose an active dealership.")
    return current, record.get("province")


def reminders(vehicle, marks):
    checks = []
    if vehicle.warranty == "active":
        checks.append("Confirm approved repairer and parts requirements with the manufacturer.")
    elif not vehicle.warranty:
        checks.append("Check factory warranty status before choosing a repairer.")
    if "active" in (vehicle.maintenance, vehicle.service):
        checks.append("Check what the plan covers before including a service or maintenance cost.")
    if vehicle.mileage is not None:
        checks.append(f"Compare the service record at {vehicle.mileage:,} km with the next scheduled service.".replace(",", " "))
    if any(x.panel.endswith("_tyre") for x in marks):
        checks.append("Confirm tyre sizes and whether fitting and balancing are included.")
    if any(x.panel in ("engine", "gearbox", "brakes", "drivetrain", "suspension", "electrical") for x in marks):
        checks.append("Ask a workshop to confirm mechanical faults before allowing for repairs.")
    return checks


async def calculate(data, identity, request=False):
    current, province = identity
    vehicle = data.vehicle
    repairer = vehicle.repairer or ("approved" if vehicle.warranty == "active" else "independent")
    car = {**vehicle.model_dump(), "repairer": repairer, "province": province}
    repairs = [(m.panel, operation_for(m.panel, set(m.states), m.operation))
               for m in data.marks if "No issues found" not in m.states]
    operations = sorted({op for _, op in repairs if op})
    rows = await evidence(current["dealership_id"], operations, car) if operations else []
    today = datetime.now(SAST).date()
    lookup = {}
    keys = {}
    local = {}
    for panel, op in repairs:
        line = local[panel] = quote(car, panel, op, rows, [], today)
        if (not op or (op == "tyre_replace" and not vehicle.tyre_size)
                or line.get("learned") or line.get("network")):
            continue
        if op.startswith(("tyre_", "rim_refinish", "detail_")):
            key, label = op, OPERATIONS[op]
        else:
            # Include the part in the search. A door and a bonnet need different quantities of paint.
            part = panel if op.endswith("_replace") else panel.removeprefix("left_").removeprefix("right_")
            key, label = f"{op}:{part}", f"{OPERATIONS[op]} - {panel_name(part)}"
        lookup[key] = label
        keys[panel] = key
    # A covered repair must not trigger a paid call just because the vehicle
    # checklist is missing. Explicit empty requests can still ask for checks.
    progress = {}
    research = (await recon_research.lookup(current, car, lookup, request=request, progress=progress)
                if vehicle.pricing == "market" and (lookup or not repairs)
                else {"rows": [], "checks": [], "status": "local"})
    lines = []
    for panel, op in repairs:
        key = keys.get(panel)
        market = [{**r, "operation": op} for r in research["rows"] if r["operation"] == key]
        line = quote(car, panel, op, rows, market, today) if market else local[panel]
        allowance = research.get("allowances", {}).get(key)
        if line["amount"] is None and allowance and not market:
            line = {**line, **allowance, "indicative": True, "confidence": "Low",
                    "source": "Planning allowance", "reason": "This is a rough budget without a verified price. "
                    "Confirm the work and cost with a workshop."}
        lines.append({**line, "search_pending": progress.get(key) in ("pending", "missing")})
    return {"lines": lines, "repairer": repairer, "checks": list(dict.fromkeys(
        reminders(vehicle, data.marks) + research["checks"])), "research": research["status"],
        "search_required": bool(lookup) and research["status"] == "available",
        "photo_available": recon_research.enabled()}


@router.post("/estimate")
async def estimate(data: Estimate, identity=Depends(dealer)):
    return await calculate(data, identity)


@router.post("/research")
async def research(data: Estimate, identity=Depends(dealer)):
    return await calculate(data, identity, request=True)


@router.post("/photo")
async def photo(data: Photo, identity=Depends(dealer)):
    if data.panel not in PART_STATES:
        raise HTTPException(422, "Choose the part to inspect.")
    return {"hint": await recon_research.photo_hint(identity[0], data.panel, data.image)}
