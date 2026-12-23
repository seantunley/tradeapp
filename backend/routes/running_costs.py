"""Cost settings belong to a designated operator. The Operations poll only receives an access flag."""
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Response

import docstore
import governance
from core import ops_operator
from core.auth import require_admin
from core.db import db
from core.running_costs import store, tokens
from core.running_costs.model import Change, commercial, effective, record_month, snapshot

router = APIRouter(prefix="/operations", tags=["operations"])


def check(user):
    if not store.permitted(user):
        raise HTTPException(403, "Private cost dashboard")


def present(book, meter):
    prefs = effective(book.get("preferences", {}))
    history = {month: {k: v for k, v in entry.items() if k != "supplier_prices"}  # only closing a month needs them
               for month, entry in book.get("history", {}).items()}
    return {**snapshot(book.get("readings", {}), prefs, datetime.now(timezone.utc), meter),
            "commercial": commercial(),
            "long_text_rates": {m: tokens.prices(m, "", True) for m in tokens.TEXT},
            "text_rates": tokens.TEXT, "checked": book.get("checked"), "revision": book.get("revision", 0),
            "preferences": prefs.model_dump(), "history": history}


@router.get("/running-costs")
async def dashboard(response: Response, current: dict = Depends(require_admin)):
    check(current)
    response.headers["Cache-Control"] = "private, no-store"
    return present(await store.read(), await store.read("-tokens"))


@router.put("/running-costs")
async def change(body: Change, response: Response, current: dict = Depends(ops_operator.operator)):
    check(current)
    response.headers["Cache-Control"] = "private, no-store"
    async with docstore.transaction(db, lock=store.identity()):
        check(await ops_operator.confirm(db, current))
        book = await store.read()
        if book.get("revision", 0) != body.revision:
            raise HTTPException(409, "Refresh before editing a newer revision")
        kept = {}
        if "supplier_prices" not in body.preferences.model_fields_set:
            # A page opened before supplier prices existed (#1465) sends every setting but these. Don't clear them.
            kept["supplier_prices"] = effective(book.get("preferences", {})).supplier_prices
        book.update(revision=body.revision + 1, preferences={**effective(body.preferences).model_dump(), **kept})
        meter = await store.read("-tokens")
        record_month(book, datetime.now(timezone.utc), meter)
        await store.write(book)
        await governance.record("operations.costs", "Running cost settings changed",
                                entity_type="operations_settings", entity_id="running-costs",
                                details={"revision": book["revision"]})
    return present(book, meter)
