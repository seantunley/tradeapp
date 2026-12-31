"""Private recon cards and invoice reconciliation. No financial details are written to the car."""
from contextlib import asynccontextmanager
from datetime import date, datetime, timedelta
from decimal import Decimal
from statistics import median
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

import docstore
from core.auth import get_current_user, is_manager
from core.car_fields import car_fields
from core.db import db
from core.tenancy import live, write_guard
from core.util import SAST, now_utc
from models.registration import PROVINCES
from models.submission import PANELS, panel_name
from services.recon_pricing import OPERATIONS, options_for

router = APIRouter(prefix="/recon")
MAX_RATES = 300
MAX_ACTUALS = 2000
MAX_SUPPLIERS = 500
SAMPLE = 64
Rand = Annotated[int, Field(strict=True, ge=1, le=10_000_000)]
Revision = Annotated[int, Field(strict=True, ge=0)]
Name = Annotated[str, Field(min_length=1, max_length=120)]
PARTS = {p: options_for(p) for p in PANELS}
INVOICE_OPERATIONS = {**OPERATIONS, "other": "Other repair (invoice only)"}
INVOICE_PARTS = {p: ops or ("other",) for p, ops in PARTS.items()}
PRICE_FIELDS = ("operation", "make", "model", "derivative", "year", "province", "repairer",
                "paint", "parts", "tyre_size", "low", "high", "as_of", "source", "panel")
INVOICE_FIELDS = (*PRICE_FIELDS, "body_type", "year_of_production", "mileage")


def _today():
    return datetime.now(SAST).date()


def _key(value):
    return " ".join(str(value or "").casefold().split())


class Price(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    operation: Name
    repairer: Literal["approved", "independent"]
    as_of: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    supplier_id: Name | None = None
    paint: Literal["standard", "metallic", "pearl"] | None = None
    parts: Literal["original", "alternative"] | None = None
    tyre_size: str | None = Field(default=None, min_length=1, max_length=24, pattern=r"^[0-9A-Za-z ./+-]+$")

    @field_validator("operation")
    @classmethod
    def known(cls, value):
        if value not in INVOICE_OPERATIONS:
            raise ValueError("Select a repair.")
        return value

    @field_validator("as_of")
    @classmethod
    def dated(cls, value):
        today = _today()
        if not today - timedelta(days=730) <= date.fromisoformat(value) <= today:
            raise ValueError("Use a date in the past two years, up to today.")
        return value


class Rate(Price):
    revision: Revision = 0
    low: Rand
    high: Rand
    source: Literal["dealer", "supplier"]
    reference: str | None = Field(default=None, min_length=1, max_length=80)
    make: str | None = Field(default=None, min_length=1, max_length=80)
    model: Name | None = None
    derivative: str | None = Field(default=None, min_length=1, max_length=160)
    year: int | None = Field(default=None, strict=True, ge=1900)
    province: Literal[PROVINCES] | None = None
    panel: Name | None = None

    @model_validator(mode="after")
    def check_card(self):
        if self.operation not in OPERATIONS:
            raise ValueError("Select a repair for this rate.")
        if self.operation == "tyre_replace" and not self.tyre_size:
            raise ValueError("Enter the tyre size.")
        if self.low > self.high:
            raise ValueError("Check the price range.")
        if self.year and self.year > _today().year + 1:
            raise ValueError("Check the year.")
        if (self.model and not self.make) or (self.derivative and not self.model):
            raise ValueError("Supply the vehicle make before choosing a range or derivative.")
        if self.panel and self.operation not in PARTS.get(self.panel, ()):
            raise ValueError("Choose a repair that applies to this part.")
        if self.source == "supplier" and not (self.supplier_id and self.reference):
            raise ValueError("Select a workshop and add the quote reference.")
        if (self.source == "supplier" and self.operation.endswith("_replace")
                and self.operation != "tyre_replace" and not (self.make and self.model and self.panel)):
            raise ValueError("Choose the vehicle and exact part for the workshop's replacement price.")
        return self


class Actual(Price):
    revision: Revision
    condition_revision: Revision
    amount: Rand
    invoice: str = Field(min_length=1, max_length=60)


async def _manager(response: Response, current: dict = Depends(get_current_user)):
    response.headers["Cache-Control"] = "private, no-store"
    if (current.get("role") != "dealer" or not is_manager(current) or current.get("view_all")
            or not current.get("dealership_id") or not current.get("id")):
        raise HTTPException(403, "Choose a dealership where you have managerial access.")
    row = await db.dealerships.find_one({"id": current["dealership_id"]},
                                        _fields("active", "archived_at", "deleted_at"))
    if not live(row):
        raise HTTPException(403, "Choose an active dealership.")
    return current


Manager = Annotated[dict, Depends(_manager)]


@asynccontextmanager
async def _write(current):
    await docstore.prepare(db, ["recon_costs", "suppliers"])
    dealer = current["dealership_id"]
    async with write_guard(dealer, current):
        # write_guard holds the session and dealership locks. Re-check the live
        # managerial permission there too, in case it changed after authentication.
        me = await db.users.find_one({"id": current["id"]},
                                     {"_id": 0, "role": 1, "is_manager": 1, "is_pricing_agent": 1})
        if not me or me.get("role") != "dealer" or not is_manager(me):
            raise HTTPException(403, "Managerial access required.")
        yield dealer


def _fields(*names):
    return {"_id": 0, **dict.fromkeys(names, 1)}


def _scope(dealer, kind):
    return {"kind": kind, "dealership_id": dealer, "deleted_at": None}


def _stale():
    raise HTTPException(409, "These costs changed. Refresh and check the amounts before saving again.")


async def _with_options(dealer, reads, pages, *, invoices=False):
    """What `reads` found, and the choices of a cost form with the dealership's workshops, in one statement.
    reads: [(filter on recon_costs, fields)]; pages: {read: (sort, limit)}, as docstore.read_together."""
    *found, suppliers = await docstore.read_together(
        db, [*(("recon_costs", flt) for flt, _ in reads),
             ("suppliers", {"dealership_id": dealer, "deleted_at": {"$in": [None, False]}})],
        projections=[*(fields for _, fields in reads), _fields("id", "name")],
        pages={**pages, len(reads): ([("name", 1)], MAX_SUPPLIERS)})
    return *found, {"operations": INVOICE_OPERATIONS if invoices else OPERATIONS,
            "panel_operations": INVOICE_PARTS if invoices else PARTS, "suppliers": suppliers}


async def _supplier(dealer, supplier_id, kept=None):
    """The workshop's name. A deleted one is accepted only where the record already has it (`kept`)."""
    if not supplier_id:
        return None
    found = await db.suppliers.find_locked({"id": supplier_id, "dealership_id": dealer}, _fields("name", "deleted_at"))
    if not found or (found[0].get("deleted_at") and supplier_id != kept):
        raise HTTPException(422, "Choose an active workshop for this dealership.")
    return found[0].get("name")


async def _replace(where, revision, values, current):
    # Per-dealership writes are serialised by _write. Include the revision on
    # the final update to guard against an old form deleting a newer invoice.
    stamp = {"updated_at": now_utc(), "updated_by": current["id"]}
    if not revision:
        await db.recon_costs.insert_one({**where, **values, **stamp, "id": str(uuid4()), "revision": 1})
        return
    changed = await db.recon_costs.update_one(
        {**where, "revision": revision}, {"$set": {**values, **stamp}, "$inc": {"revision": 1}})
    if not changed.matched_count:
        _stale()


async def _rates(dealer):
    rows, network, options = await _with_options(
        dealer, [(_scope(dealer, "rate"), _fields(*Rate.model_fields, "id")), (_scope(dealer, "network"), _NETWORK)],
        {0: ([("as_of", -1), ("id", 1)], MAX_RATES)})
    return {**options, "provinces": PROVINCES, "network": network[0] if network else _NOT_IN_NETWORK,
            "panels": {p: panel_name(p) for p in PANELS}, "rates": rows}


class Participation(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    enabled: bool
    revision: Revision


_NETWORK = _fields("enabled", "revision")
_NOT_IN_NETWORK = {"enabled": False, "revision": 0}


async def _participation(dealer):
    return await db.recon_costs.find_one(_scope(dealer, "network"), _NETWORK) or _NOT_IN_NETWORK


@router.put("/network")
async def participation(body: Participation, current: Manager):
    async with _write(current) as dealer:
        if (await _participation(dealer))["revision"] != body.revision:
            _stale()
        await _replace(_scope(dealer, "network"), body.revision, {"enabled": body.enabled}, current)
    return await _rates(dealer)


@router.get("/rates")
async def get_rates(current: Manager):
    return await _rates(current["dealership_id"])


@router.post("/rates")
async def create_rate(body: Rate, current: Manager):
    if body.revision:
        _stale()
    async with _write(current) as dealer:
        await _supplier(dealer, body.supplier_id)
        where = _scope(dealer, "rate")
        if await db.recon_costs.count_documents(where, limit=MAX_RATES) >= MAX_RATES:
            raise HTTPException(409, "Remove an outdated rate before adding another.")
        values = body.model_dump(exclude={"revision"})
        if await db.recon_costs.find_one({**where, **values}, _fields("id")):
            raise HTTPException(409, "This rate is already recorded.")
        await _replace(where, 0, values, current)
    return await _rates(dealer)


@router.put("/rates/{rate_id}")
async def update_rate(rate_id: str, body: Rate, current: Manager):
    if not body.revision:
        _stale()
    async with _write(current) as dealer:
        await _supplier(dealer, body.supplier_id)
        where = _scope(dealer, "rate")
        values = body.model_dump(exclude={"revision"})
        if await db.recon_costs.find_one({**where, **values, "id": {"$ne": rate_id}}, _fields("id")):
            raise HTTPException(409, "This rate is already recorded.")
        await _replace({**where, "id": rate_id}, body.revision, values, current)
    return await _rates(dealer)


@router.delete("/rates/{rate_id}")
async def remove_rate(rate_id: str, revision: Annotated[int, Query(gt=0)], current: Manager):
    async with _write(current) as dealer:
        await _replace({**_scope(dealer, "rate"), "id": rate_id}, revision, {"deleted_at": now_utc()}, current)
    return await _rates(dealer)


def _complete(sub):
    return (not sub.get("deleted_at") and not sub.get("retracted") and not sub.get("resubmit_in_progress")
            and (sub.get("deal") or {}).get("done") is True)


_STATUS = ("condition_revision", "deleted_at", "retracted", "resubmit_in_progress", "deal.done")
_CAR = car_fields(*_STATUS, "reconditioning_items", "make_name", "model_name", "derivative_name",
                  "year", "year_registered", "submitted_by_user_id", "submitted_by_name", "dealer_name",
                  "body_type", "year_of_production", "mileage")


async def _car(dealer, submission_id, *, lock=False):
    query = {"id": submission_id, "dealership_id": dealer}
    if lock:
        sub = next(iter(await db.submissions.find_locked(query, _CAR)), None)
    else:
        sub = await db.submissions.find_one(query, _CAR)
    if not sub or sub.get("deleted_at"):
        raise HTTPException(404, "Valuation not found.")
    if not _complete(sub):
        raise HTTPException(409, "Record a completed deal before adding invoices.")
    return sub


def _actual_scope(sub):
    return {**_scope(sub["dealership_id"], "actual"), "submission_id": sub["id"],
            "condition_revision": sub.get("condition_revision") or 0}


async def _actuals(dealer, submission_id):
    sub = await _car(dealer, submission_id)
    items = sub.get("reconditioning_items") or []
    rows, options = await _with_options(dealer, [(_actual_scope(sub), _fields(*Actual.model_fields, "index", "supplier_name"))],
                                        {}, invoices=True)
    by_index = {row.pop("index"): row for row in rows}
    lines = []
    for index, item in enumerate(items):
        supplier = item.get("supplier") if isinstance(item.get("supplier"), dict) else {}
        lines.append({"index": index, "panel": item.get("body_panel"), "category": item.get("category") or item.get("label"),
                      "area": item.get("area"), "estimate": item.get("amount_zar") or 0,
                      "supplier_id": supplier.get("id"), "supplier_name": supplier.get("name"),
                      "actual": by_index.get(index)})
    return {**options, "lines": lines, "condition_revision": sub.get("condition_revision") or 0}


@router.get("/actuals/{submission_id}")
async def get_actuals(submission_id: str, current: Manager):
    return await _actuals(current["dealership_id"], submission_id)


async def _invoice(current, submission_id, index, condition_revision, revision, body):
    async with _write(current) as dealer:
        sub = await _car(dealer, submission_id, lock=True)
        items = sub.get("reconditioning_items") or []
        if condition_revision != (sub.get("condition_revision") or 0) or not 0 <= index < len(items):
            _stale()
        where = {**_actual_scope(sub), "index": index}
        if body is None:
            await _replace(where, revision, {"deleted_at": now_utc()}, current)
        else:
            item = items[index]
            panel = item.get("body_panel")
            if panel and body.operation not in INVOICE_PARTS.get(panel, ()):
                raise HTTPException(422, "Choose a repair that applies to this part.")
            old = await db.recon_costs.find_one(where, _fields("supplier_id")) if revision else None
            supplier = await _supplier(dealer, body.supplier_id, kept=(old or {}).get("supplier_id"))
            dealership = await db.dealerships.find_one({"id": dealer}, _fields("province"))
            # An invoice is stored against the exact revision and index. Snapshot
            # the car/user and original budget, never accept those from the client.
            values = {
                **body.model_dump(exclude={"revision"}), "panel": panel,
                "supplier_name": supplier, "province": dealership.get("province"),
                "make": sub.get("make_name"), "model": sub.get("model_name"),
                "derivative": sub.get("derivative_name"), "year": sub.get("year_registered") or sub.get("year"),
                "body_type": sub.get("body_type"), "year_of_production": sub.get("year_of_production"),
                "mileage": sub.get("mileage"),
                "make_key": _key(sub.get("make_name")), "model_key": _key(sub.get("model_name")),
                "body_key": _key(sub.get("body_type")), "tyre_key": _key(body.tyre_size).replace(" ", ""),
                "agent_id": sub.get("submitted_by_user_id") or sub.get("dealer_id"),
                "agent_name": sub.get("submitted_by_name") or sub.get("dealer_name"),
                "estimate": item.get("amount_zar") or 0, "source": "invoice",
            }
            if revision == 0:
                # Reuse a removed slot, advancing its revision so a stale editor
                # cannot delete a replacement invoice (an ABA race).
                previous = await db.recon_costs.find_one(
                    {k: v for k, v in where.items() if k != "deleted_at"},
                    _fields("id", "revision", "deleted_at"))
                if previous:
                    if not previous.get("deleted_at"):
                        _stale()
                    where.update(id=previous["id"], deleted_at=previous["deleted_at"])
                    values.update(deleted_at=None)
                    revision = previous["revision"]
            await _replace(where, revision, values, current)
    return await _actuals(dealer, submission_id)


@router.put("/actuals/{submission_id}/{index}")
async def save_invoice(submission_id: str, index: int, body: Actual, current: Manager):
    return await _invoice(current, submission_id, index, body.condition_revision, body.revision, body)


@router.delete("/actuals/{submission_id}/{index}")
async def remove_invoice(submission_id: str, index: int, condition_revision: Annotated[int, Query(ge=0)],
                         revision: Annotated[int, Query(gt=0)], current: Manager):
    return await _invoice(current, submission_id, index, condition_revision, revision, None)


def _recent(dealer, kind):
    return {**_scope(dealer, kind), "as_of": {"$gte": (_today() - timedelta(days=365)).isoformat()}}


async def _eligible(dealer, rows):
    # One projected read for the entire sample. A deleted, withdrawn, reopened
    # or revised record cannot start pricing a different part.
    if not rows:
        return []
    ids = list({r["submission_id"] for r in rows})
    cars = await db.submissions.find(
        {"dealership_id": dealer, "id": {"$in": ids}}, _fields("id", *_STATUS)
    ).to_list(len(ids))
    valid = {(sub["id"], sub.get("condition_revision") or 0) for sub in cars if _complete(sub)}
    return [r for r in rows if (r["submission_id"], r["condition_revision"]) in valid]


async def _sample(dealer, query, car):
    # Reserve a sample for the exact vehicle so popular makes cannot crowd it out.
    # SQL receives the normalised filters. Duplicate matches count only once.
    where = {**_recent(dealer, "actual"), **query}
    filters = []
    make, model = _key(car.get("make")), _key(car.get("model"))
    if make and model:
        filters.append({"make_key": make, "model_key": model})
    similar = [{"make_key": make}] if make else []
    if car.get("body_type"):
        similar.append({"body_key": _key(car["body_type"])})
    if car.get("tyre_size"):
        similar.append({"operation": "tyre_replace", "tyre_key": _key(car["tyre_size"]).replace(" ", "")})
    if similar:
        filters.append({"$or": similar})
    elif not car:
        filters.append({})
    samples = {}
    for criteria in filters:
        rows = await db.recon_costs.find(
            {**where, **criteria}, _fields("id", "submission_id", "condition_revision", "amount", "estimate", *INVOICE_FIELDS)
        ).sort([("as_of", -1)]).limit(SAMPLE).to_text_page()
        samples.update((r["id"], r) for r in rows)
    return await _eligible(dealer, list(samples.values()))


async def evidence(dealership_id: str, operations: list[str], car: dict | None = None) -> list[dict]:
    """Only price dimensions leave this module. No invoice numbers, names, contact or deal identifiers."""
    wanted = sorted(set(operations).intersection(OPERATIONS))
    if not dealership_id or not wanted:
        return []
    query = {"operation": {"$in": wanted}}
    if car and car.get("repairer"):
        query["repairer"] = car["repairer"]
    rates = await db.recon_costs.find(
        {**_recent(dealership_id, "rate"), **query}, _fields(*PRICE_FIELDS, "supplier_id")
    ).limit(MAX_RATES).to_list(MAX_RATES)
    active = {r.get("supplier_id") for r in rates if r.get("supplier_id")}
    if active:
        suppliers = await db.suppliers.find(
            {"id": {"$in": list(active)}, "dealership_id": dealership_id, "deleted_at": {"$in": [None, False]}},
            _fields("id")
        ).to_list(len(active))
        active = {s["id"] for s in suppliers}
    rows = await _sample(dealership_id, query, car or {})
    observations = [{k: r[k] for k in PRICE_FIELDS if r.get(k) is not None}
                    for r in rates if not r.get("supplier_id") or r["supplier_id"] in active]
    samples = {}
    for row in rows:
        observations.append({**{k: row[k] for k in INVOICE_FIELDS if row.get(k) is not None},
                             "vehicle_sample": samples.setdefault(row["submission_id"], len(samples)),
                             "estimate": row.get("estimate"),
                             "low": row["amount"], "high": row["amount"]})
    if car and car.get("pricing") == "market":
        observations.extend(await _benchmarks(dealership_id, car, wanted))
    return observations


_COSMETIC = {"body_spray", "body_repair", "body_polish", "paintless", "rim_refinish", "detail_valet"}


async def _benchmarks(dealer, car, operations):
    """Read only consenting peers. Return fixed cohorts, never a selectable shop or an invoice."""
    wanted = sorted(_COSMETIC.intersection(operations))
    shape = _key(car.get("body_type"))
    province = car.get("province")
    if (not wanted or car.get("repairer") != "independent" or province not in PROVINCES
            or shape not in {"suv", "bakkie", "hatchback", "sedan", "double cab", "single cab"}
            or not (await _participation(dealer))["enabled"]):
        return []
    # Avoid materialising the national membership list or using unrelated invoice fields.
    participants = await db.recon_costs.find(
        {"kind": "network", "enabled": True, "deleted_at": None, "dealership_id": {"$ne": dealer}},
        _fields("dealership_id")
    ).limit(1000).to_list(1000)
    peers = {row["dealership_id"] for row in participants}
    if len(peers) < 5:
        return []
    shops = await db.dealerships.find({"id": {"$in": list(peers)}, "province": province},
        _fields("id", "active", "deleted_at", "archived_at")).to_list(len(peers))
    peers = {s["id"] for s in shops if live(s)}
    if len(peers) < 5:
        return []
    today = _today()
    query = {"kind": "actual", "source": "invoice", "deleted_at": None, "dealership_id": {"$in": list(peers)},
             "body_key": shape, "repairer": "independent", "province": province, "operation": {"$in": wanted},
             "as_of": {"$gte": (today - timedelta(days=90)).isoformat(), "$lte": today.isoformat()}}
    rows = await db.recon_costs.find(query, _fields("submission_id", "dealership_id", "condition_revision",
        "operation", "panel", "paint", "amount")).sort([("as_of", -1)]).limit(400).to_text_page()
    ids = list({r["submission_id"] for r in rows})
    if len(ids) < 10:
        return []
    cars = await db.submissions.find({"id": {"$in": ids}, "dealership_id": {"$in": list(peers)}},
        _fields("id", "dealership_id", *_STATUS)).to_list(len(ids))
    valid = {(s["dealership_id"], s["id"], s.get("condition_revision") or 0) for s in cars if _complete(s)}
    groups = {}
    for row in rows:
        shop, vehicle = row["dealership_id"], row["submission_id"]
        op, panel = row["operation"], row.get("panel")
        if (shop, vehicle, row["condition_revision"]) not in valid or op not in PARTS.get(panel, ()):
            continue
        if op in {"body_spray", "body_repair"} and row.get("paint") != car.get("paint"):
            continue
        sample = groups.setdefault((op, panel), {}).setdefault(shop, {})
        if len(sample) < 3:
            sample.setdefault(vehicle, row["amount"])
    results = []
    for (op, panel), dealers in groups.items():
        # At least two completed cars at each of five independent contributors.
        # One vote per shop. No raw extremes, invoice dates or exact sample counts.
        medians = sorted(median(v.values()) for v in dealers.values() if len(v) >= 2)
        if len(medians) < 5:
            continue
        cut = len(medians) // 4
        middle = medians[cut:-cut]
        if middle[-1] > 1.6 * middle[0]:
            continue
        def rounded(value):
            return max(50, int((value + 25) // 50) * 50)
        count = sum(len(v) for v in dealers.values() if len(v) >= 2)
        results.append(dict(source="network", operation=op, panel=panel, amount=rounded(median(middle)),
                            low=rounded(middle[0]), high=rounded(middle[-1]), samples=count // 10 * 10,
                            as_of=today.isoformat()))
    return results


def _totals(name, rows):
    estimated = sum((Decimal(str(r["estimate"])) for r in rows), Decimal(0))
    actual = sum(r["amount"] for r in rows)
    vehicles = len({r["submission_id"] for r in rows})
    # Only the difference in recon expenditure, never a vehicle profit or buy-in inference.
    return {"name": name, "count": len(rows), "vehicles": vehicles, "estimated": estimated, "actual": actual,
            "variance": actual - estimated, "margin_impact": estimated - actual,
            "average": round(actual / vehicles, 2) if vehicles else 0,
            "overruns": sum(r["amount"] > Decimal(str(r["estimate"])) for r in rows)}


def _groups(rows, group):
    grouped = {}
    for row in rows:
        key, name = group(row)
        grouped.setdefault(key, (name, []))[1].append(row)
    return sorted((_totals(name, group_rows) for name, group_rows in grouped.values()),
                  key=lambda item: (-item["actual"], item["name"]))


@router.get("/summary")
async def summary(current: Manager):
    dealer = current["dealership_id"]
    page = await db.recon_costs.find(
        _recent(dealer, "actual"), _fields("submission_id", "condition_revision", "estimate", "amount",
                                          "make", "model", "supplier_id", "supplier_name", "agent_id", "agent_name")
    ).sort([("as_of", -1), ("id", 1)]).limit(MAX_ACTUALS + 1).to_text_page()
    rows = await _eligible(dealer, page[:MAX_ACTUALS])
    return {
        "overall": _totals("All recorded lines", rows),
        "by_vehicle": _groups(rows, lambda r: ((r.get("make"), r.get("model")),
            " ".join(filter(None, (r.get("make"), r.get("model")))) or "Unknown vehicle")),
        "by_supplier": _groups(rows, lambda r: (r.get("supplier_id"), r.get("supplier_name") or "Unassigned")),
        "by_agent": _groups(rows, lambda r: (r.get("agent_id"), r.get("agent_name") or "Unknown agent")),
        "truncated": len(page) > MAX_ACTUALS,
    }
