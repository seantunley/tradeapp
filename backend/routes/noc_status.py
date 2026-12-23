"""The NOC panels' shared status and its alerts (#1468). Administrators only. Reads no supplier and changes nothing."""
import time

from fastapi import APIRouter, Depends, HTTPException, Response

from core import noc_alerts, noc_status
from core.auth import require_admin

router = APIRouter(prefix="/operations", tags=["operations"])
TEST_EVERY_S = 60
_tested: dict[str, float] = {}


@router.get("/panels")
async def panels(response: Response, current: dict = Depends(require_admin)):
    """Red, amber or green for each panel this administrator may open. A panel that can't be read says so."""
    response.headers["Cache-Control"] = "private, no-store"
    found = await noc_status.read(noc_status.visible(current))
    return {"panels": [{k: v for k, v in p.items() if k != "unsure"} for p in found.values()]}  # that one is for the alerts


@router.post("/panels/test-alert")
async def test_alert(current: dict = Depends(require_admin)):
    """A test push and email to the caller only, at most once a minute."""
    now = time.monotonic()
    if now - _tested.get(current["id"], float("-inf")) < TEST_EVERY_S:
        raise HTTPException(429, "Wait a minute before sending another test.")
    _tested[current["id"]] = now
    return await noc_alerts.test(current)
