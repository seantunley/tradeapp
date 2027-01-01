"""Private, explicit inspection corrections. No free text in storage, audit or instructions."""
import hashlib
import json
import re

import docstore
from fastapi import APIRouter, Depends, HTTPException, Request, Response

from core import ava_settings
from core.auth import get_current_user
from core.db import db
from core.tenancy import write_guard
from models.submission import DETAILING, OTHER_PARTS, PART_STATES
from routes import inspection
from services import ava_metrics

router = APIRouter(prefix="/inspection/learning")
LIMIT = 50
PARTS = set(PART_STATES) - set(DETAILING)


def _part(panel):
    # Numbering of Other slots is local to the form. A section is stable across inspections.
    return panel.split("_other")[0] + "_other" if panel in OTHER_PARTS else panel


def _digest(*parts):
    return hashlib.sha256(json.dumps(parts).encode()).hexdigest()


async def _scope(current):
    if not inspection.enabled() or not await ava_settings.is_enabled("learning"):
        raise HTTPException(404, "Inspection corrections are unavailable.")
    user, dealer = inspection._identity(current)
    return dealer, "ava-terms:" + _digest(user, dealer)


def _term(scope, item):
    if isinstance(item, dict) and set(item) == {"panel", "other"}:
        panel, label = item["panel"], item["other"]
        if (isinstance(panel, str) and panel in PARTS and isinstance(label, str)
                and re.fullmatch(r"[a-zA-Z][a-zA-Z /'-]{2,59}", label) and len(label.strip()) >= 3):
            return _digest(scope, _part(panel), " ".join(label.lower().split()))
    raise HTTPException(400, "Choose a short item description.")


async def _read(scope):
    row = await db.operations_settings.find_one({"_id": scope}, {"_id": 0, "term_hashes": 1, "revision": 1}) or {}
    return row.get("term_hashes", {}), row.get("revision", 0)


@router.post("/suggestions")
async def suggestions(request: Request, response: Response, current=Depends(get_current_user)):
    """One indexed, bounded read for all eligible observations. No list of private terms on the wire."""
    _, scope = await _scope(current)
    data = await inspection._json(request, 16_384)
    items = data.get("items")
    if set(data) != {"items"} or not isinstance(items, list) or len(items) > len(PARTS):
        raise HTTPException(400, "Invalid inspection items.")
    keys = [_term(scope, item) for item in items]
    terms, revision = await _read(scope)
    response.headers["Cache-Control"] = "no-store"
    return {"revision": revision, "count": len(terms), "matches": [terms.get(key) for key in keys]}


@router.put("")
async def correct(request: Request, current=Depends(get_current_user)):
    dealer, scope = await _scope(current)
    data = await inspection._json(request, 1024)
    reset = set(data) == {"revision", "clear"} and data["clear"] is True
    if type(data.get("revision")) is not int or (not reset and set(data) != {"revision", "item", "target"}):
        raise HTTPException(400, "Invalid correction.")
    target = data.get("target")
    if not reset:
        key = _term(scope, data["item"])
        source = _part(data["item"]["panel"])
        if target is not None and (not isinstance(target, str) or target not in PARTS
                                   or target != _part(target) or target == source):
            raise HTTPException(400, "Choose a different part.")

    await docstore.prepare(db, ("operations_settings",))
    async with write_guard(dealer, current):
        terms, revision = await _read(scope)
        if revision != data["revision"]:
            raise HTTPException(409, "Your corrections changed. Refresh and try again.")
        if (reset and not terms) or (not reset and terms.get(key) == target):
            return {"revision": revision, "count": len(terms)}
        if reset:
            terms = {}
            change = {"action": "clear"}
        else:
            previous = terms.pop(key, None)
            if target is not None:
                if len(terms) >= LIMIT:
                    raise HTTPException(409, "Your saved corrections are full.")
                terms[key] = target
            change = {"action": "approve" if target else "forget", "source": source,
                      "previous": previous, "target": target}
        # Docstore records the change in this transaction. Governance masks term_hashes.
        await db.operations_settings.update_one({"_id": scope}, {"$set": {
            "term_hashes": terms, "revision": revision + 1, "change": change, "dealership_id": dealer,
        }}, upsert=True, join_transaction=True)
    if target is not None:
        ava_metrics.note(learned=1)
    return {"revision": revision + 1, "count": len(terms)}
