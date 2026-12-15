"""Cockpit > Secrets register (#1163). Admin only.

The list of secrets is the catalogue in core/secrets_register.py. This adds what an admin records about each one (an
owner, the date its value last changed, where the backup copy is kept, notes) and outside accounts the code does not
know about. It NEVER stores, returns or accepts a secret value: there is no field for one, every text field is
checked with `looks_secret`, and what the server knows about a value is only whether one is set and, for keys
installed in the cockpit, when.

Speed and cost: the catalogue costs no read. Opening the page reads three small settings rows once, with only the
fields needed from the two that also hold sealed keys. Nothing is polled and no supplier is called.

Changes compare the revision (409 when another admin saved first) and are audited in the same transaction. They do
not ask for a fresh passkey or authenticator code: nothing here is a credential, and the owner fills in dozens of
entries in one sitting.
"""
from __future__ import annotations

import os
import re
import uuid
from datetime import date, datetime, timedelta, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, ConfigDict, Field

import docstore
import governance
from core import secrets_register as register
from core.auth import require_admin
from core.db import db

router = APIRouter(prefix="/api/admin/secrets-register")
COLL = "operations_settings"
ID = "secrets_register"
MAX_CUSTOM = 100
REFUSED = ("That looks like a secret value. This register never holds values: say where the value is kept instead, "
           "for example the name of the password manager entry.")
_NOTIFICATION_PROVIDERS = ("postmark", "smtp", "bulksms")


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _text(value: Optional[str], label: str) -> str:
    """One line of register text: trimmed, no control characters, and never something that looks like a value."""
    text = re.sub(r"[\x00-\x08\x0b-\x1f\x7f]", "", value or "").strip()
    if register.looks_secret(text):
        raise HTTPException(422, {"code": "looks_secret", "field": label, "detail": REFUSED})
    return text


def _day(value: Optional[str]) -> Optional[str]:
    if not value:
        return None
    try:
        day = date.fromisoformat(value)
    except ValueError:
        raise HTTPException(422, "The date must be a real day, written YYYY-MM-DD.")
    if day > (datetime.now(timezone.utc) + timedelta(days=1)).date():
        raise HTTPException(422, "The date a value last changed can't be in the future.")
    if day.year < 2000:
        raise HTTPException(422, "That date is too long ago to be right.")
    return day.isoformat()


class Details(BaseModel):
    """What an admin records about an entry. There is no field for a value, and extra fields are refused."""
    model_config = ConfigDict(extra="forbid")
    revision: int = Field(ge=0)
    owner: str = Field("", max_length=80)
    last_changed: Optional[str] = Field(None, max_length=10)
    kept_in: str = Field("", max_length=160)
    notes: str = Field("", max_length=600)


class Custom(BaseModel):
    """An outside account or secret the code does not know about, with its details: one save writes both or neither."""
    model_config = ConfigDict(extra="forbid")
    revision: int = Field(ge=0)
    name: str = Field(min_length=2, max_length=80)
    purpose: str = Field("", max_length=300)
    where: str = Field("", max_length=160)
    owner: str = Field("", max_length=80)
    last_changed: Optional[str] = Field(None, max_length=10)
    kept_in: str = Field("", max_length=160)
    notes: str = Field("", max_length=600)


async def _installed() -> dict:
    """When each cockpit-installed key was installed, from the records that already exist. Only those dates and the
    chosen source are read; the sealed values stay in the database."""
    fields = {"_id": 0}
    for p in _NOTIFICATION_PROVIDERS:
        fields[f"providers.{p}.installed_at"] = 1
        fields[f"providers.{p}.source"] = 1
    notify = await db.notification_settings.find_one({"id": "notifications"}, fields) or {}
    ai = await db.ai_settings.find_one({"id": "ai"}, {"_id": 0, "anthropic.set_at": 1, "chatgpt.connected_at": 1}) or {}
    out = {}
    for p in _NOTIFICATION_PROVIDERS:
        row = (notify.get("providers") or {}).get(p) or {}
        out[f"notifications:{p}"] = row.get("installed_at") if row.get("source") == "cockpit" else None
    out["ai_settings:anthropic.api_key_enc"] = (ai.get("anthropic") or {}).get("set_at")
    out["ai_settings:chatgpt.token_enc"] = (ai.get("chatgpt") or {}).get("connected_at")
    return out


def _details(stored: dict, entry_id: str) -> dict:
    d = (stored.get("details") or {}).get(entry_id) or {}
    return {"owner": d.get("owner") or "", "last_changed": d.get("last_changed"), "kept_in": d.get("kept_in") or "",
            "notes": d.get("notes") or "", "updated_at": d.get("updated_at"), "updated_by": d.get("updated_by")}


def _view(stored: dict, installed: dict) -> dict:
    entries = []
    for e in register.ENTRIES:
        dates = [installed[s] for s in e["sealed"] if installed.get(s)]
        entries.append({
            "id": e["id"], "group": e["group"], "name": e["name"], "purpose": e["purpose"], "lives": list(e["lives"]),
            "rotate": e["rotate"], "provider": e["provider"], "confirmed": e["confirmed"],
            "unconfirmed": e["unconfirmed"], "custom": False,
            "settings": list(e["variables"]), "also": list(e["also"]),
            "elsewhere": [f"Worker: {n}" for n in e["worker"]] + [f"GitHub: {n}" for n in e["github"]],
            # Whether this server has a value: yes or no, never the value or its length.
            "set_here": {name: bool((os.environ.get(name) or "").strip()) for name in e["variables"]},
            "installed_in_cockpit": bool(dates) if e["sealed"] else None,
            "installed_at": max(dates) if dates else None,
            **_details(stored, e["id"])})
    for cid, c in sorted((stored.get("custom") or {}).items(), key=lambda kv: (kv[1].get("name") or "").lower()):
        entries.append({
            "id": cid, "group": "added", "name": c.get("name") or "", "purpose": c.get("purpose") or "",
            "lives": [], "where": c.get("where") or "", "rotate": "", "provider": "", "confirmed": True,
            "unconfirmed": "", "custom": True, "settings": [], "also": [], "elsewhere": [], "set_here": {},
            "installed_in_cockpit": None, "installed_at": None, **_details(stored, cid)})
    return {"revision": int(stored.get("revision") or 0), "updated_at": stored.get("updated_at"),
            "groups": [{"id": g, "label": label} for g, label in register.GROUPS] + [{"id": "added", "label": "Added here"}],
            "places": register.PLACES, "entries": entries}


async def _load() -> dict:
    return await db[COLL].find_one({"id": ID}, {"_id": 0}) or {}


@router.get("")
async def get_register(response: Response, current: dict = Depends(require_admin)):
    response.headers["Cache-Control"] = "private, no-store"
    return _view(await _load(), await _installed())


async def _change(revision: int, event: str, summary: str, entity_id: str, apply) -> dict:
    """One audited, compare-and-set change to the register's row. `apply(stored)` returns ($set, $unset, details)."""
    async with docstore.transaction(db):
        await docstore.lock("secrets.register")
        stored = await _load()
        if int(stored.get("revision") or 0) != revision:
            raise HTTPException(409, "Someone else changed the register. Reload and try again.")
        sets, unsets, details = apply(stored)
        update: dict = {"$set": {**sets, "id": ID, "revision": revision + 1, "updated_at": _now()}}
        if unsets:
            update["$unset"] = {k: "" for k in unsets}
        await db[COLL].update_one({"id": ID}, update, upsert=True)
        await governance.record(event, summary, entity_type="secrets_register", entity_id=entity_id, details=details)
    return _view(await _load(), await _installed())


def _known(stored: dict, entry_id: str) -> str:
    """The entry's name, or 404. Ids come from the catalogue or from this row, never from the request alone."""
    if entry_id in register.BY_ID:
        return register.BY_ID[entry_id]["name"]
    custom = (stored.get("custom") or {}).get(entry_id)
    if not custom:
        raise HTTPException(404, "That entry is not in the register.")
    return custom.get("name") or entry_id


@router.put("/entries/{entry_id}")
async def save_details(entry_id: str, body: Details, current: dict = Depends(require_admin)):
    after = {"owner": _text(body.owner, "owner"), "last_changed": _day(body.last_changed),
             "kept_in": _text(body.kept_in, "kept_in"), "notes": _text(body.notes, "notes")}

    def apply(stored: dict):
        name = _known(stored, entry_id)
        before = {k: v for k, v in _details(stored, entry_id).items() if k in after}
        if before == after:
            raise HTTPException(422, "Nothing to change.")
        row = {**after, "updated_at": _now(), "updated_by": current.get("email")}
        return {f"details.{entry_id}": row}, [], {"entry": name, "before": before, "after": after}

    return await _change(body.revision, "secrets_register.details_changed",
                         f"Secrets register: details changed for {_name_for_summary(entry_id)}", entry_id, apply)


def _name_for_summary(entry_id: str) -> str:
    entry = register.BY_ID.get(entry_id)
    return entry["name"] if entry else "an added entry"


def _custom(body: Custom) -> tuple[dict, dict]:
    """(the entry, its details), all validated before anything is written."""
    row = {"name": _text(body.name, "name"), "purpose": _text(body.purpose, "purpose"),
           "where": _text(body.where, "where")}
    if len(row["name"]) < 2:
        raise HTTPException(422, "Give the entry a name.")
    details = {"owner": _text(body.owner, "owner"), "last_changed": _day(body.last_changed),
               "kept_in": _text(body.kept_in, "kept_in"), "notes": _text(body.notes, "notes")}
    return row, details


def _name_free(stored: dict, name: str, own_id: Optional[str] = None) -> None:
    """Names are unique across the catalogue and the added entries, ignoring case and outer spaces. Checked inside
    the change's transaction, for a new entry and for a rename (which may keep its own name)."""
    taken = {e["name"].strip().lower() for e in register.ENTRIES}
    taken |= {(c.get("name") or "").strip().lower() for cid, c in (stored.get("custom") or {}).items() if cid != own_id}
    if name.strip().lower() in taken:
        raise HTTPException(422, "An entry with that name is already in the register.")


@router.post("/custom")
async def add_custom(body: Custom, current: dict = Depends(require_admin)):
    row, details = _custom(body)
    cid = "custom-" + uuid.uuid4().hex[:12]

    def apply(stored: dict):
        if len(stored.get("custom") or {}) >= MAX_CUSTOM:
            raise HTTPException(422, f"The register holds at most {MAX_CUSTOM} added entries.")
        _name_free(stored, row["name"])
        sets = {f"custom.{cid}": {**row, "added_at": _now(), "added_by": current.get("email")}}
        if any(details.values()):
            sets[f"details.{cid}"] = {**details, "updated_at": _now(), "updated_by": current.get("email")}
        return sets, [], {"entry": row, "details": details}

    return await _change(body.revision, "secrets_register.entry_added",
                         f"Secrets register: added {row['name']}", cid, apply)


@router.put("/custom/{entry_id}")
async def change_custom(entry_id: str, body: Custom, current: dict = Depends(require_admin)):
    row, details = _custom(body)

    def apply(stored: dict):
        before = (stored.get("custom") or {}).get(entry_id)
        if not before:
            raise HTTPException(404, "That entry is not in the register.")
        _name_free(stored, row["name"], own_id=entry_id)
        shown = {k: before.get(k) or "" for k in row}
        had = {k: v for k, v in _details(stored, entry_id).items() if k in details}
        if shown == row and had == details:
            raise HTTPException(422, "Nothing to change.")
        sets = {}
        if shown != row:
            sets[f"custom.{entry_id}"] = {**before, **row}
        if had != details:
            sets[f"details.{entry_id}"] = {**details, "updated_at": _now(), "updated_by": current.get("email")}
        return sets, [], {"before": {**shown, **had}, "after": {**row, **details}}

    return await _change(body.revision, "secrets_register.entry_changed",
                         f"Secrets register: changed {row['name']}", entry_id, apply)


@router.delete("/custom/{entry_id}")
async def remove_custom(entry_id: str, revision: int = Query(ge=0), current: dict = Depends(require_admin)):
    def apply(stored: dict):
        before = (stored.get("custom") or {}).get(entry_id)
        if not before:
            raise HTTPException(404, "That entry is not in the register.")
        return ({}, [f"custom.{entry_id}", f"details.{entry_id}"],
                {"removed": {k: before.get(k) for k in ("name", "purpose", "where")},
                 "details": {k: v for k, v in _details(stored, entry_id).items() if k in ("owner", "last_changed", "kept_in", "notes")}})

    return await _change(revision, "secrets_register.entry_removed", "Secrets register: removed an added entry",
                         entry_id, apply)
