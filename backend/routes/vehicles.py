"""Vehicle catalogue: the progressive make/model picker, the admin make catalogue and Kredo spec reloads."""
from __future__ import annotations

import docstore
import governance

import asyncio
import base64
import csv
import gzip
import hashlib
import json
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import APIRouter, Depends, File, Header, HTTPException, UploadFile
from pydantic import BaseModel, Field

from core import vin_match
from core.auth import _resolve_user_from_token, get_current_user, require_admin
from core.config import KREDO_SPECS_PATH, logger
from core.tenancy import dealership_scope
from core.db import db
from core.util import _read_kredo_specs, now_utc

router = APIRouter()


async def get_optional_user(
    authorization: Optional[str] = Header(None),
) -> Optional[dict]:
    """Best-effort auth. Returns the user if a valid Bearer token is
    present, otherwise returns None WITHOUT raising. Used by public-ish
    GET endpoints (e.g. `/vehicles/options`) that want to serve
    unauthenticated callers with the default rules but apply role-based
    tweaks when the caller happens to be logged in.
    """
    if not authorization or not authorization.startswith("Bearer "):
        return None
    token = authorization.split(" ", 1)[1]
    try:
        return await _resolve_user_from_token(token)
    except HTTPException:  # invalid or expired token: treat as signed out
        return None
    except Exception:
        logger.warning("Optional sign-in lookup failed; treating the caller as signed out", exc_info=True)
        return None


def _write_kredo_specs(rows: list) -> None:
    """Replace the bundled catalogue file, keeping the previous one as .bak-<timestamp> (container storage may
    not survive a redeploy, so this is a session guardrail; the database copy is the live one)."""
    import gzip
    if KREDO_SPECS_PATH.exists():
        try:
            ts = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
            KREDO_SPECS_PATH.with_name(f"{KREDO_SPECS_PATH.name}.bak-{ts}").write_bytes(KREDO_SPECS_PATH.read_bytes())
        except OSError:
            logger.warning("Could not back up the previous Kredo catalogue file", exc_info=True)
    with gzip.open(KREDO_SPECS_PATH, "wt", encoding="utf-8") as f:
        json.dump(rows, f, ensure_ascii=False)


# /vehicles/options answers, keyed by the filters: the catalogue only changes on a reload or a visibility
# edit, both of which clear this (CORE-12: every picker step used to read all the catalogue's rows).
_VEHICLE_OPTIONS_CACHE: dict = {}
_options_generation = 0  # moves on every such change: an answer read before one is never kept after it (#1021 review)


def _forget_options() -> None:
    """The catalogue or what an admin hides has changed (call it once that is committed): drop the kept picker
    answers, and keep none that is still being worked out from what was read before."""
    global _options_generation
    _options_generation += 1
    _VEHICLE_OPTIONS_CACHE.clear()


# The only fields a picker answer is made from (#1019: the list holds 20 years of cars, ~54,000 rows).
_PICKER_FIELDS = ["make", "model", "fuel_type", "year_of_production", "transmission"]


def catalogue_digest(rows: list[dict]) -> str:
    """A fingerprint of a catalogue's content (ids and load markers left out), to tell which data is loaded."""
    import hashlib
    import json as _json
    payload = _json.dumps([{k: v for k, v in r.items() if k not in CATALOGUE_SKIP} for r in rows], sort_keys=True,
                          default=str)
    return hashlib.sha256(payload.encode()).hexdigest()


CATALOGUE_SKIP = ("id", "spec_generation", "_id")  # per-load fields, left out of every catalogue fingerprint
KREDO = {"spec_source": "kredo"}
VEHICLE_KEY = ["make", "model", "derivative", "year_of_production"]  # one vehicle, as the converter dedupes them


async def catalogue_checksum(digest: str) -> dict:
    """The marker's db_checksum: the loaded Kredo rows' count and content checksum, computed inside Postgres (a few
    bytes leave the database, not the ~40 MB catalogue), tied to the `digest` of the same trusted load. Start-up
    trusts the catalogue when this still matches, without reading a row."""
    rows, md5 = await db.vehicle_specs.content_checksum(KREDO, CATALOGUE_SKIP)
    return {"digest": digest, "rows": rows, "md5": md5}


class _Preview(Exception):
    """Rolls a preview's transaction back, carrying what it found."""


class CatalogueChanged(Exception):
    """The loaded catalogue is no longer the one a preview was compared with."""


class CatalogueRefused(Exception):
    """A file fails a blocking check; the message says why, for the admin."""


CATALOGUE_LOCK = "vehicle-specs-reload"  # held by every catalogue reload, preview and start-up check


async def _replace_kredo_specs(rows: list[dict], *, preview: bool = False, validate: bool = False,
                               baseline: Optional[str] = None, before_commit=None) -> tuple[int, int, dict]:
    """Swap the Kredo catalogue for `rows` (RPT-7). The new rows go in first and the old ones are removed
    after, so the picker is never empty or half-loaded mid-reload; a lock stops two reloads interleaving.
    Rows with a custom spec_source are kept. Returns (deleted, inserted, report): report["changes"] counts the
    vehicles added, removed, changed and repriced against the previous Kredo catalogue, compared inside Postgres.

    validate=True (an admin's file): in the same lock and snapshot, the file is checked against the loaded catalogue:
    CatalogueRefused when it has fewer than half its vehicles; report also gets baseline (the loaded catalogue's
    checksum), current_rows, the newest years and the warnings to acknowledge.
    preview=True: all of that, then rolled back: nothing changes (deleted is 0).
    baseline: the loaded catalogue must still have this checksum (the one a preview was compared with; a direct edit
    changes it too), else CatalogueChanged and nothing changes.
    before_commit(report): awaited inside the transaction once the swap is done; if it raises, nothing changes."""
    generation = str(uuid.uuid4())
    for r in rows:
        r["id"] = str(uuid.uuid4())
        r["spec_source"] = "kredo"
        r["spec_generation"] = generation
    import asyncpg
    from pymongo.errors import DuplicateKeyError
    for attempt in range(3):
        try:
            return await _swap_kredo_specs(rows, generation, preview=preview, validate=validate, baseline=baseline,
                                           before_commit=before_commit)
        except _Preview as p:  # rolled back: nothing changed
            return 0, len(rows), p.args[0]
        except (asyncpg.exceptions.SerializationError, asyncpg.exceptions.DeadlockDetectedError, DuplicateKeyError):
            # A direct write raced this snapshot: rolled back, so run it again on a fresh one (re-checking the
            # baseline). Inside a caller's transaction (start-up repair) the caller retries instead.
            if attempt == 2 or docstore._TX_CONN.get() is not None:
                raise


async def _swap_kredo_specs(rows: list[dict], generation: str, *, preview: bool, validate: bool,
                            baseline: Optional[str], before_commit) -> tuple[int, int, dict]:
    """_replace_kredo_specs' transaction; a preview leaves it by raising _Preview, which rolls it back.
    One transaction: the picker keeps showing the old catalogue until the new one is complete, and a failure part-way
    leaves the old one untouched (R32-11). A checked load reads one snapshot taken once the lock is held, so every
    number in its report describes the same version of the catalogue."""
    checked = validate or baseline is not None
    async with docstore.transaction(db, isolation="repeatable_read" if checked else None, lock=CATALOGUE_LOCK):
        report: dict = {}
        if checked:
            n, md5 = await db.vehicle_specs.content_checksum(KREDO, CATALOGUE_SKIP)
            report["baseline"] = f"{n}:{md5}"
            if baseline is not None and report["baseline"] != baseline:
                raise CatalogueChanged()
        if validate:
            loaded = await _loaded_years()
            if len(rows) < loaded["current_rows"] / 2:
                raise CatalogueRefused(
                    f"This file has only {len(rows):,} vehicles; the current catalogue has {loaded['current_rows']:,}. "
                    "A file with fewer than half is refused. Check it is the full file.")
        inserted = 0
        for i in range(0, len(rows), 2000):
            inserted += len((await db.vehicle_specs.insert_many(rows[i:i + 2000])).inserted_ids)
        diff = await db.vehicle_specs.content_diff(KREDO, "spec_generation", generation, VEHICLE_KEY,
                                                   CATALOGUE_SKIP, watch=["new_list_price_zar"])
        report["changes"] = {"added": diff["added"], "removed": diff["removed"], "changed": diff["changed"],
                             "price_changed": diff["watch_changed"]}
        if validate:
            years = {r["year_of_production"] for r in rows}
            report.update(current_rows=loaded["current_rows"], newest_year_file=max(years),
                          newest_year_catalogue=loaded["newest"])
            report["warnings"] = catalogue_warnings(
                current_rows=loaded["current_rows"], changes=report["changes"], newest_file=max(years),
                newest_loaded=loaded["newest"], loaded_newest_count=loaded["newest_count"], file_years=years,
                this_year=loaded["this_year"], loaded_current_count=loaded["current_year_count"])
        if preview:
            raise _Preview(report)
        deleted = (await db.vehicle_specs.delete_many(
            {"spec_source": {"$in": ["mock", "kredo", None]}, "spec_generation": {"$ne": generation}}
        )).deleted_count
        digest = catalogue_digest(rows)
        await db.catalogue_versions.update_one(
            {"_id": "vehicle_specs"},
            {"$set": {"rows": inserted, "digest": digest, "db_checksum": await catalogue_checksum(digest),
                      "source": "reload", "verified": True, "loaded_at": now_utc()},
             "$unset": {"observed_rows": "", "observed_digest": "", "unverified_reason": "", "checked_at": ""}},
            upsert=True,
        )
        if before_commit is not None:
            await before_commit(report)
        docstore.after_commit(_forget_options)  # the start-up repair runs this inside its own transaction
    return deleted, inserted, report


async def _loaded_years() -> dict:
    """The loaded Kredo catalogue's size and model years, counted in Postgres (a handful of rows leave it)."""
    this_year = datetime.now(timezone.utc).year
    newest = await db.vehicle_specs.find(KREDO, {"_id": 0, "year_of_production": 1}).sort(
        "year_of_production", -1).limit(1).to_list(1)
    newest = newest[0].get("year_of_production") if newest else None
    count = db.vehicle_specs.count_documents
    return {"current_rows": await count(KREDO), "newest": newest, "this_year": this_year,
            "newest_count": await count({**KREDO, "year_of_production": newest}) if newest else 0,
            "current_year_count": await count({**KREDO, "year_of_production": {"$in": [this_year, this_year + 1]}})}


class VinCheck(BaseModel):
    """The car as picked. The VIN is in the body, never in the address, so no access log keeps it."""
    vin: str = Field(max_length=40)
    make: str = Field(max_length=80)
    model: str = Field(max_length=120)
    year_of_production: int = Field(ge=1900, le=2100)
    manual_entry: bool = False
    tu_quote_id: Optional[str] = Field(default=None, max_length=64)  # the TransUnion value the dealer accepted, at the last check


@router.post("/vehicles/vin-check")
async def check_vin(payload: VinCheck, current: dict = Depends(get_current_user)):
    """What the VIN says differently from the car picked (#1044, core/vin_match): empty when it fits or can't tell.
    Reads the catalogue and the caller's own TransUnion lookups only; never makes one. It is asked for the dealership
    the car is for (X-Dealership-Id, as the lookup and the submit send it, already refused by sign-in unless the caller
    acts for it) and, at the last check, for the quote the dealer accepted, so the model it compares is the one the
    server will record when the car is saved. A group manager viewing all dealerships names none: no model verdict."""
    dealership_id = None if current.get("view_all") else current.get("dealership_id")
    scope = await dealership_scope(current)
    if dealership_id and scope is not None and dealership_id not in scope:
        raise HTTPException(403, "That dealership is not one of yours.")
    return {"problems": await vin_match.problems(vin=payload.vin, make=payload.make, model=payload.model,
                                                 year=payload.year_of_production, user_id=current["id"],
                                                 dealership_id=dealership_id, quote_id=payload.tu_quote_id,
                                                 manual=payload.manual_entry)}


@router.get("/vehicles/options")
async def vehicle_options(
    make: Optional[str] = None,
    fuel_type: Optional[str] = None,
    year_of_production: Optional[int] = None,
    transmission: Optional[str] = None,
    model: Optional[str] = None,
    derivative: Optional[str] = None,
    current: Optional[dict] = Depends(get_optional_user),
):
    """Progressive filter over the seeded Disk Drive-shaped vehicle spec DB.

    Given any subset of filters, returns the DISTINCT remaining values for
    every other field. The mobile submit form uses this to eliminate options
    as the dealer moves through the wheel-picker sequence:
    Make → Fuel Type → Year → Transmission → Model → Derivative.

    `derivative` is an optional post-selection filter used by the client to
    look up the full manufacture-year range of a single variant so we can
    warn when the registration year falls outside it.

    The derivatives and their M&M codes are read and sent only once a model (or a derivative) is chosen: before that
    they are thousands of names no picker shows (#1019).

    Admin-visibility filter: dealers (and unauthenticated callers) never
    see makes or models that the admin has disabled in the Make
    Catalogue. Admins bypass the filter so they can still see the full
    flatfile for review purposes.
    """
    query: dict = {}
    if make:
        query["make"] = make
    if fuel_type:
        query["fuel_type"] = fuel_type
    if year_of_production is not None:
        query["year_of_production"] = year_of_production
    if transmission:
        query["transmission"] = transmission
    if model:
        query["model"] = model
    if derivative:
        query["derivative"] = derivative

    is_admin = bool(current and current.get("role") == "admin")
    cache_key = (tuple(sorted(query.items())), is_admin)
    if cache_key in _VEHICLE_OPTIONS_CACHE:
        return _VEHICLE_OPTIONS_CACHE[cache_key]
    generation = _options_generation  # before anything is read
    # No make or model holds a NUL character, and SQL can't look for one: the answer is simply empty.
    rows = [] if any("\x00" in str(v) for v in query.values()) else await db.vehicle_specs.distinct_rows(
        _PICKER_FIELDS + (["derivative", "mm_code"] if model or derivative else []), query)

    # Apply the admin curation for non-admin callers.
    if not is_admin:
        settings = await _load_catalogue_settings()
        disabled_makes = set(settings.get("disabled_makes") or [])
        disabled_models = {
            k: set(v or []) for k, v in (settings.get("disabled_models") or {}).items()
        }
        if disabled_makes or disabled_models:
            def _keep(row: dict) -> bool:
                mk = row.get("make")
                md = row.get("model")
                if mk in disabled_makes:
                    return False
                if mk and md and md in disabled_models.get(mk, set()):
                    return False
                return True
            rows = [(r, n) for r, n in rows if _keep(r)]

    def distinct_sorted(key: str, numeric: bool = False):
        vals = sorted({r[key] for r, _ in rows if r.get(key) is not None}, reverse=numeric)
        return list(vals)

    # Build a map of derivative-name -> mm_code so the mobile client
    # can display the authoritative M&M catalogue code wherever the
    # derivative is shown (submit helper line, submissions / history /
    # cover lists, vehicle-detail Identity card) without having to add
    # a new endpoint. Strictly additive — existing fields unchanged.
    # One name can have another code in another year (1,439 of them in the
    # 20-year list), so a code is given only when every matching row has
    # it; once the year is chosen there is one (#1021 review).
    codes: dict[str, set] = {}
    for r, _ in rows:
        if r.get("derivative"):
            codes.setdefault(r["derivative"], set()).add(r.get("mm_code") or None)
    derivative_mm_codes = {d: str(c) for d, (c, *more) in codes.items() if c and not more}

    result = {
        "makes": distinct_sorted("make"),
        "fuel_types": distinct_sorted("fuel_type"),
        "years": distinct_sorted("year_of_production", numeric=True),
        "transmissions": distinct_sorted("transmission"),
        "models": distinct_sorted("model"),
        "derivatives": distinct_sorted("derivative"),
        "derivative_mm_codes": derivative_mm_codes,
        "count": sum(n for _, n in rows),
    }
    if generation == _options_generation:  # nothing changed while it was read
        if len(_VEHICLE_OPTIONS_CACHE) > 5000:  # bounded: filter combinations are finite but don't grow forever
            _VEHICLE_OPTIONS_CACHE.clear()
        _VEHICLE_OPTIONS_CACHE[cache_key] = result
    return result


# ============ Admin: Make/Model catalogue curation ============
# `catalogue_settings` holds a single doc with the sets of makes and
# models the admin has hidden from the dealer submit dropdown. We store
# the DISABLED sets (not the enabled ones) so the default state — an
# empty document — means "everything is visible", which matches the
# behaviour that shipped before this feature.
CATALOGUE_SETTINGS_ID = "singleton"


async def _load_catalogue_settings() -> dict:
    doc = await db.catalogue_settings.find_one(
        {"_id": CATALOGUE_SETTINGS_ID}, {"_id": 0}
    )
    if not doc:
        return {"disabled_makes": [], "disabled_models": {}}
    return {
        "disabled_makes": list(doc.get("disabled_makes") or []),
        # `disabled_models` is stored as {make: [model, model, ...]}. We
        # rebuild empty containers defensively so callers can always
        # `.get(make, [])` without KeyErrors.
        "disabled_models": {
            str(k): list(v or []) for k, v in (doc.get("disabled_models") or {}).items()
        },
    }


@router.get("/admin/makes-catalogue")
async def admin_get_makes_catalogue(current: dict = Depends(require_admin)):
    """Admin-only. Returns every make + model in the seeded vehicle_specs
    collection along with an `enabled` flag and per-item live-submission
    counts (so the admin can see the impact of hiding a brand). The
    payload is designed to power the "Make Catalogue" screen in
    WebAdminDashboard."""

    # 1) Every make/model pair in the catalogue, worked out inside Postgres.
    pairs = await db.vehicle_specs.distinct_rows(["make", "model"])

    make_to_models: dict[str, list[str]] = {}
    for pair, _ in pairs:
        mk = pair.get("make")
        md = pair.get("model")
        if not mk:
            continue
        make_to_models.setdefault(mk, [])
        if md and md not in make_to_models[mk]:
            make_to_models[mk].append(md)

    # 2) Submission counts by make and model, also worked out inside Postgres. Useful UX
    # signal: "hiding this make will remove 34 submissions from dealer
    # dropdowns, though existing ones still open fine".
    make_counts: dict[str, int] = {}
    model_counts: dict[tuple, int] = {}
    for car, n in await db.submissions.distinct_rows(["make_name", "model_name"]):
        mk, md = car.get("make_name"), car.get("model_name")
        if not isinstance(mk, str):
            continue
        make_counts[mk] = make_counts.get(mk, 0) + n
        if isinstance(md, str):
            model_counts[(mk, md)] = n

    # 3) Merge with current enabled/disabled state.
    settings = await _load_catalogue_settings()
    disabled_makes = set(settings.get("disabled_makes") or [])
    disabled_models = {
        k: set(v or []) for k, v in (settings.get("disabled_models") or {}).items()
    }

    makes_out = []
    for mk in sorted(make_to_models.keys(), key=lambda s: s.lower()):
        models = make_to_models[mk]
        makes_out.append({
            "name": mk,
            "enabled": mk not in disabled_makes,
            "submission_count": make_counts.get(mk, 0),
            "model_count": len(models),
            "models": [
                {
                    "name": md,
                    "enabled": md not in disabled_models.get(mk, set()),
                    "submission_count": model_counts.get((mk, md), 0),
                }
                for md in sorted(models, key=lambda s: s.lower())
            ],
        })

    return {
        "makes": makes_out,
        "total_makes": len(makes_out),
        "enabled_makes": sum(1 for m in makes_out if m["enabled"]),
    }


class CatalogueChange(BaseModel):
    make: str
    model: Optional[str] = None  # none: the whole make
    enabled: bool


class MakesCataloguePatch(BaseModel):
    # What was switched, applied to the stored sets: two admins, or two quick ticks, never undo each other (#1499).
    changes: Optional[list[CatalogueChange]] = None
    # Without `changes` (an older cockpit) the complete sets, which replace the stored ones.
    disabled_makes: list[str] = []
    disabled_models: dict[str, list[str]] = {}


@router.patch("/admin/makes-catalogue")
async def admin_patch_makes_catalogue(
    payload: MakesCataloguePatch, current: dict = Depends(require_admin)
):
    """Admin-only. Switches makes and models on or off for dealers, and answers with everything hidden now."""

    # Sanitise: drop empties, dedupe, and drop entries for makes that
    # aren't in the flatfile any more (so a Kredo refresh doesn't leave
    # ghost rules around).
    known = {(p.get("make"), p.get("model")) for p, _ in await db.vehicle_specs.distinct_rows(["make", "model"])}
    known_makes_set = {m for m, _ in known if m}

    await docstore.prepare(db, ("catalogue_settings",))
    async with docstore.transaction(db, lock="makes-catalogue"):  # one save at a time, each on what the last one stored
        hidden_makes, hidden_models = payload.disabled_makes, payload.disabled_models
        if payload.changes is not None:
            stored = await _load_catalogue_settings()
            hidden_makes, hidden_models = set(stored["disabled_makes"]), {k: set(v) for k, v in stored["disabled_models"].items()}
            for c in payload.changes:
                hidden = hidden_makes if c.model is None else hidden_models.setdefault(c.make, set())
                (hidden.discard if c.enabled else hidden.add)(c.make if c.model is None else c.model)

        disabled_makes = sorted({m.strip() for m in (hidden_makes or []) if m and m.strip() in known_makes_set})

        disabled_models_clean: dict[str, list[str]] = {}
        for mk, mds in (hidden_models or {}).items():
            mk_clean = (mk or "").strip()
            if not mk_clean or mk_clean not in known_makes_set:
                continue
            # Only keep model names that still exist for that make.
            known_models_set = {md for m, md in known if m == mk_clean and md}
            cleaned = sorted({m.strip() for m in (mds or []) if m and m.strip() in known_models_set})
            if cleaned:
                disabled_models_clean[mk_clean] = cleaned

        await db.catalogue_settings.update_one(
            {"_id": CATALOGUE_SETTINGS_ID},
            {"$set": {
                "disabled_makes": disabled_makes,
                "disabled_models": disabled_models_clean,
                "updated_at": datetime.now(timezone.utc).isoformat(),
                "updated_by": current.get("id"),
            }},
            upsert=True,
        )
        docstore.after_commit(_forget_options)
    return {
        "status": "ok",
        "disabled_makes": disabled_makes,
        "disabled_models": disabled_models_clean,
    }


@router.post("/admin/vehicle-specs/upload-flatfile")
async def admin_upload_flatfile(
    file: UploadFile = File(...),
    current: dict = Depends(require_admin),
):
    """Preview a fresh TransUnion / Kredo flat-file (CSV or XLSX) from the admin cockpit: convert and check it,
    without changing the catalogue, and return what replacing it would change, any warnings and a token for
    /upload-flatfile/confirm.

    Uses the same conversion logic that the local script uses so the output is bit-for-bit identical. A file with
    no rows, missing columns or fewer than half the current vehicles is refused. Warnings (an older file, many
    vehicles removed or repriced, no current-year vehicles) must be acknowledged at confirm.
    """
    import openpyxl as _openpyxl
    from io import BytesIO as _BytesIO
    # Errors are said in our own words; an exception's own text never reaches the caller, only the log (#369).
    try:
        from scripts.import_kredo_flatfile import (  # no sys.path changes (ARCH-12)
            MissingColumns, convert_workbook_to_specs, workbook_from_csv)
    except Exception:
        logger.exception("Flat-file converter import failed")
        raise HTTPException(500, "The flat-file importer isn't available on this server.")

    name = (file.filename or "").lower()
    if not name.endswith((".csv", ".xlsx", ".xlsm")):
        raise HTTPException(400, "Please upload the TransUnion flat-file (.csv or .xlsx).")

    payload = await file.read()
    if not payload:
        raise HTTPException(400, "Empty upload.")
    if len(payload) > 60 * 1024 * 1024:
        # Kredo's latest flat-file sits around 12–18 MB; a 60 MB safety
        # ceiling stops an accidental gigabyte upload from blowing up
        # the worker.
        raise HTTPException(413, "Flat-file is unexpectedly large (>60 MB).")

    # Parsing a 12-30 MB file takes seconds of CPU: done on a worker thread so other requests keep flowing.
    try:
        if name.endswith(".csv"):
            wb = await asyncio.to_thread(workbook_from_csv, payload)
        else:
            wb = await asyncio.to_thread(_openpyxl.load_workbook, _BytesIO(payload), read_only=True, data_only=True)
    except Exception as e:
        logger.warning("Flat-file upload could not be read (%s)", type(e).__name__)
        raise HTTPException(400, "Could not read the file. Is it the monthly flat-file (.csv or .xlsx)?")

    try:
        rows, stats = await asyncio.to_thread(convert_workbook_to_specs, wb)
    except MissingColumns as e:  # the column names are ours to say; nothing else of the exception is
        raise HTTPException(400, f"The flat-file is missing these columns: {', '.join(map(str, e.columns))}.")
    except csv.Error as e:  # a malformed CSV row: refused before anything is staged or changed
        logger.warning("Flat-file CSV row could not be read (%s)", type(e).__name__)
        raise HTTPException(400, "A row in the CSV file couldn't be read. Nothing was changed.")
    except Exception:
        logger.exception("Flat-file conversion failed")
        raise HTTPException(500, "The flat-file couldn't be converted. Nothing was changed.")

    if not rows:
        raise HTTPException(400, "The uploaded flat-file produced zero rows — refusing to wipe the DB.")

    staged = gzip.compress(json.dumps(rows, ensure_ascii=False).encode())  # before the preview adds its fields
    # The size gate, the comparison, the year counts, the warnings and the baseline checksum: all under the reload
    # lock, in one snapshot, so they describe one version of the catalogue.
    try:
        _, _, report = await _replace_kredo_specs(rows, preview=True, validate=True)
    except CatalogueRefused as e:
        raise HTTPException(400, str(e))
    changes, warnings = report["changes"], report["warnings"]

    token = secrets.token_urlsafe(32)
    expires_at = (datetime.now(timezone.utc) + PREVIEW_TTL).isoformat()
    await db.catalogue_previews.delete_many(  # one preview per admin; expired ones go too
        {"$or": [{"admin_id": current.get("id")}, {"expires_at": {"$lt": now_utc()}}]})
    await db.catalogue_previews.insert_one({
        "_id": _preview_key(token), "admin_id": current.get("id"), "created_at": now_utc(), "expires_at": expires_at,
        "filename": file.filename, "rows_gz": base64.b64encode(staged).decode(), "warnings": warnings,
        "baseline": report["baseline"]})
    preview = {"rows": len(rows), "current_rows": report["current_rows"], "changes": changes,
               "newest_year_file": report["newest_year_file"], "newest_year_catalogue": report["newest_year_catalogue"]}
    # The audit trail keeps who and the counts only, never vehicle data.
    await governance.record(
        "vehicle_specs.upload_previewed", f"Previewed a vehicle catalogue file: {_summary_line(len(rows), changes)}",
        entity_type="vehicle_specs", db=db,
        details={**preview, "warnings": len(warnings), "admin_id": current.get("id"), "filename": file.filename})
    logger.info("Admin flat-file preview by %s: file=%r size=%d KB rows=%d changes=%s warnings=%d",
                current.get("id"), file.filename, len(payload) // 1024, len(rows), changes, len(warnings))
    return {"filename": file.filename, "file_size_bytes": len(payload), "conversion_stats": stats,
            "preview": preview, "summary": _summary_line(len(rows), changes), "warnings": warnings,
            "notes": catalogue_notes(stats),
            "token": token, "expires_at": expires_at}


PREVIEW_TTL = timedelta(minutes=30)


async def purge_expired_previews() -> int:
    """Delete staged catalogue files whose 30 minutes are up. Returns how many."""
    return (await db.catalogue_previews.delete_many({"expires_at": {"$lt": now_utc()}})).deleted_count


async def preview_purge_loop() -> None:
    """Hourly, started at server start (server.py): an abandoned preview's staged file doesn't wait for the next
    upload to be deleted. The next pass retries a failed one; in economy mode it runs at the shared wake-up."""
    from core import job_loop
    await job_loop.run_tracked("catalogue_preview_retention", 3600, purge_expired_previews, logger)


def _preview_key(token: str) -> str:
    """Staged previews are stored under the token's hash: reading the database never yields a usable token."""
    return hashlib.sha256(token.encode()).hexdigest()


def _summary_line(rows: int, changes: dict) -> str:
    return (f"{rows:,} vehicles: {changes['added']:,} new, {changes['removed']:,} removed, "
            f"{changes['changed']:,} updated")


def catalogue_warnings(*, current_rows: int, changes: dict, newest_file: int, newest_loaded: Optional[int],
                       loaded_newest_count: int, file_years: set, this_year: int, loaded_current_count: int) -> list[str]:
    """What an admin must acknowledge before a new catalogue file replaces the loaded one, in plain words."""
    out = []
    if newest_loaded and newest_file < newest_loaded:
        out.append(f"The newest vehicles in this file are {newest_file} models; the current catalogue has "
                   f"{loaded_newest_count:,} {newest_loaded} vehicles. It may be an old file.")
    if not file_years & {this_year, this_year + 1}:
        out.append(f"This file has no {this_year} or {this_year + 1} vehicles; the current catalogue has "
                   f"{loaded_current_count:,}. It may be an old file.")
    if current_rows:
        pct = lambda n: f"{round(100 * n / current_rows, 1):g}"
        if changes["removed"] > 0.05 * current_rows:
            out.append(f"{changes['removed']:,} of the current {current_rows:,} vehicles ({pct(changes['removed'])}%) "
                       "would be removed.")
        if changes["price_changed"] > 0.30 * current_rows:
            out.append(f"{changes['price_changed']:,} of the current {current_rows:,} vehicles "
                       f"({pct(changes['price_changed'])}%) would change price.")
    return out


def catalogue_notes(stats: dict) -> list[str]:
    """What an admin should know about a new file, with nothing to acknowledge."""
    n = stats["incomplete_variants"]
    return [f"{n:,} vehicles in this file have no fuel type or no transmission. They are loaded as they are; a dealer who "
            "picks one is asked to type the car in."] if n else []


class FlatfileConfirm(BaseModel):
    token: str
    acknowledged: bool = False


@router.post("/admin/vehicle-specs/upload-flatfile/confirm")
async def admin_confirm_flatfile(body: FlatfileConfirm, current: dict = Depends(require_admin)):
    """Replace the catalogue with exactly the rows of a preview (upload-flatfile), by the admin who made it, within
    30 minutes. When the preview had warnings, `acknowledged` must be true. The preview is used once.

    Under the reload lock, in one transaction: the loaded catalogue must still have the checksum the preview was
    compared with (a reload or a direct edit since refuses it), the size gate and the warnings are checked again, the
    catalogue is swapped, the preview is used up and the audit event is written. Any failure changes none of it, so
    the same preview can be confirmed again. Saving the file in the container afterwards is best-effort and
    reported (file_saved), never a failed confirm: the database copy is the live one."""
    key = _preview_key(body.token)
    staged = await db.catalogue_previews.find_one({"_id": key})
    if not staged or staged.get("admin_id") != current.get("id") or staged.get("expires_at", "") < now_utc():
        raise HTTPException(410, "This preview has expired. Upload the file again.")
    if staged.get("warnings") and not body.acknowledged:
        raise HTTPException(409, "Tick “I understand” to replace the catalogue despite the warnings.")
    rows = json.loads(gzip.decompress(base64.b64decode(staged["rows_gz"])))

    async def finish(report: dict) -> None:  # inside the swap's transaction
        if report["warnings"] and not body.acknowledged:
            raise _NeedsAcknowledging()
        # Used up here, under the lock: once, by its admin, and only while it is still in date.
        if (await db.catalogue_previews.delete_one(
                {"_id": key, "admin_id": current.get("id"), "expires_at": {"$gt": now_utc()}})).deleted_count != 1:
            raise _PreviewGone()
        await governance.record(  # inside the transaction: if it can't be written, the swap rolls back too
            "vehicle_specs.upload_confirmed",
            f"Replaced the vehicle catalogue: {_summary_line(len(rows), report['changes'])}",
            entity_type="vehicle_specs", db=db,
            details={"admin_id": current.get("id"), "inserted": len(rows), "changes": report["changes"],
                     "filename": staged.get("filename"), "warnings_acknowledged": len(report["warnings"])})

    # Same as /admin/vehicle-specs/reseed: only rows tagged mock/kredo/null are replaced; a custom spec_source stays.
    try:
        deleted, inserted, report = await _replace_kredo_specs(
            [dict(r) for r in rows], validate=True, baseline=staged.get("baseline"), before_commit=finish)
    except CatalogueChanged:
        raise HTTPException(409, "The catalogue changed after this preview. Upload the file again.")
    except CatalogueRefused as e:
        raise HTTPException(400, str(e))
    except _NeedsAcknowledging:
        raise HTTPException(409, "Tick “I understand” to replace the catalogue despite the warnings.")
    except _PreviewGone:
        raise HTTPException(410, "This preview has expired. Upload the file again.")
    changes = report["changes"]
    try:
        _write_kredo_specs(rows)
        file_saved = True
    except OSError:
        logger.warning("The new vehicle catalogue is live, but its file could not be saved in the container",
                       exc_info=True)
        file_saved = False
    logger.info("Admin flat-file confirmed by %s: file=%r deleted=%d inserted=%d changes=%s",
                current.get("id"), staged.get("filename"), deleted, inserted, changes)
    return {"filename": staged.get("filename"), "deleted": deleted, "inserted": inserted, "changes": changes,
            "summary": _summary_line(inserted, changes), "file_saved": file_saved}


class _NeedsAcknowledging(Exception):
    pass


class _PreviewGone(Exception):
    pass


@router.get("/admin/vehicle-specs/status")
async def admin_vehicle_specs_status(current: dict = Depends(require_admin)):
    """Whether the loaded catalogue is the one last loaded completely (shared by every server; #37 RR-20). While
    it is not, picking a vehicle from the catalogue is refused (manual entry still works) and start-up logs an
    error to the system log."""
    from core.startup import catalogue_status
    return await catalogue_status()


@router.post("/admin/vehicle-specs/reseed")
async def admin_vehicle_specs_reseed(current: dict = Depends(require_admin)):
    """Explicit, admin-only reseed of the `vehicle_specs` collection
    from the bundled Kredo flat-file.

    This is intentionally OFF the startup path (no code path may
    destructively delete records on boot) — so if the vendor ships a refreshed flat-file we run this
    once from the admin cockpit to replace the seed. Dealer-owned rows
    with a custom `spec_source` are preserved; only rows tagged
    `mock`, `kredo` or `None` are wiped and reinserted.
    """
    if not KREDO_SPECS_PATH.exists():
        raise HTTPException(404, "The Kredo vehicle catalogue is not bundled with this build")
    rows = _read_kredo_specs()
    deleted, inserted, report = await _replace_kredo_specs(rows)
    logger.info(
        "Admin reseed of vehicle_specs by %s: removed %s, inserted %s",
        current.get("id"), deleted, inserted,
    )
    return {"deleted": deleted, "inserted": inserted, "changes": report["changes"]}
