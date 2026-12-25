"""Find anything (#1546): one small read behind the dealer's search box, for their own cars, cars to cover, cars
they covered and saved external dealers. It finds only what each list already shows this person, by the lists' own scope and search rules."""
import asyncio
import re
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, StringConstraints

from core import cover_browse, cover_view
from core.auth import get_current_user, is_cover_agent, is_manager
from core.db import db
from core.tenancy import dealership_scope
from core.vehicle_page import VehiclePage, vehicle_ids
from routes import cover
from routes.submissions import my_submissions_scope

router = APIRouter()
SHOWN = 6  # rows of each kind; `more` says when others match too
_NONE = {"rows": [], "more": False}
_CAR = {"_id": 0, "id": 1, "reference": 1, "license_number": 1, "vin": 1, "year": 1, "year_registered": 1, "make_name": 1,
        "model_name": 1, "derivative_name": 1, "status": 1, "deal.done": 1}


class Find(BaseModel):
    model_config = ConfigDict(extra="forbid")
    q: Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=80, pattern=r"^[^\x00]*$")]


async def _own(current, q):
    scope = await my_submissions_scope(current)
    # Every car of the dealership's, finished or not, newest first: My Valuations' own search.
    ids, page = await vehicle_ids(db, scope, VehiclePage(q=q, limit=SHOWN, history=True), {})
    if not ids:
        return _NONE
    rows = await db.submissions.find({"$and": [scope, {"id": {"$in": ids}}, {"retracted": {"$ne": True}}]}, _CAR).to_list(len(ids))
    by_id = {row["id"]: row for row in rows}
    return {"rows": [by_id[i] for i in ids if i in by_id], "more": page["total"] > SHOWN}


async def _feed(current, q, tab):
    """Give cover's own list: `waiting` for this person's cover, or `given`."""
    if not is_cover_agent(current):
        return _NONE
    scope = list(await dealership_scope(current) or [])
    browse = cover_browse.Browse()
    browse.f = cover_browse.Filters(q=q)
    ids, page = await cover_browse.page(db, current, tab, 0, SHOWN, scope, browse, since=None, saved=[], reach=[],
                                        picks=None, learned=None)
    cars, _ = await cover._window_members(current, ids, tab, scope, dashboard=True)  # each car's access again
    return {"rows": [{**cover_view.for_cover_agent({k: car[k] for k in cover._DASHBOARD_IDENTITY if k in car}),
                      **cover._plate_for_cover(car)} for car in cars], "more": page["total"] > SHOWN}


async def _dealers(current, q):
    # As the External dealers page: managers only, one dealership at a time.
    if not is_manager(current) or current.get("view_all") or not current.get("dealership_id"):
        return _NONE
    query = {"tenant": current["dealership_id"], "active": True, "name": {"$regex": re.escape(q), "$options": "i"}}
    rows = await db.outside_contacts.find(query, {"_id": 0, "id": 1, "name": 1}).sort("name", 1).limit(SHOWN + 1).to_list(SHOWN + 1)
    return {"rows": rows[:SHOWN], "more": len(rows) > SHOWN}


def _dealer(current: dict = Depends(get_current_user)) -> dict:
    if current["role"] != "dealer":
        raise HTTPException(403, "Only dealers can search here")
    return current


@router.post("/find")
async def find(payload: Find, current: dict = Depends(_dealer)):
    """The term stays in the body, out of addresses and logs. Photos and prices are left out."""
    q = payload.q
    cars, waiting, given, dealers = await asyncio.gather(
        _own(current, q), _feed(current, q, "waiting"), _feed(current, q, "given"), _dealers(current, q))
    return {"cars": cars, "waiting": waiting, "given": given, "dealers": dealers}
