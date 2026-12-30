"""Cockpit controls and a minimal, signed-in capability response for inspection clients."""
import docstore
from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field, StrictBool

from core import ava_settings, business_events, ops_operator
from core.auth import get_current_user, require_admin
from core.db import db
from core.util import now_utc
from routes import inspection
from services import ava_metrics, ava_sessions


def private(response: Response):
    response.headers["Cache-Control"] = "private, no-store"


router = APIRouter(dependencies=[Depends(private)])


class Change(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    feature: ava_settings.Feature
    enabled: StrictBool
    revision: int = Field(strict=True, ge=0)
    reason: str = Field(min_length=5, max_length=240)


@router.get("/inspection/features")
async def capabilities(current=Depends(get_current_user)):
    if current.get("role") != "dealer":
        raise HTTPException(403, "A dealer account is required.")
    return await ava_settings.features()


@router.get("/admin/ava")
async def settings(current=Depends(require_admin)):
    return {**await ava_settings.read(), "operator": bool(current.get("security_operator")),
            "voice_available": inspection.enabled(),
            "capacity": await ava_sessions.capacity(), "days": await ava_metrics.history()}


@router.patch("/admin/ava")
async def change(body: Change, current=Depends(ops_operator.operator)):
    async with business_events.change("operations_settings", "users"):
        await docstore.lock("operations.ava")
        await ops_operator.confirm(db, current)
        saved = await ava_settings.read()
        if saved["revision"] != body.revision:
            raise HTTPException(409, "Ava settings have changed. Refresh before making another change.")
        before = saved["features"][body.feature]
        if before == body.enabled:
            return saved
        saved["features"][body.feature] = body.enabled
        saved["revision"] += 1
        await db.operations_settings.update_one({"_id": ava_settings.ROW}, {"$set": {
            **saved, "id": ava_settings.ROW, "updated_at": now_utc(), "updated_by": current["id"]}},
            upsert=True, join_transaction=True)
        await business_events.emit("ava.settings", f"Ava platform setting changed. {body.reason}",
                                   "operations_settings", ava_settings.ROW, feature=body.feature,
                                   before=before, after=body.enabled, revision=saved["revision"])
    return saved
