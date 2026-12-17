"""Kill switches an operator can pull from the Operations console (#96, remediation).

A kill switch only ever moves a feature towards its safe state; it never turns on something the deployment's settings
leave off. Releasing it hands control back to the setting:

- `live_listings`: stop reading the listing sites (services/live_listings.enabled), whatever LIVE_LISTINGS_ENABLED says.
- `threat_enforce`: threat detection records findings but restricts nobody (core/threat), whatever
  THREAT_DETECTION_MODE says. Address blocks and holds already in force stay until they lapse or are released.

The engaged switches live in one small `operations_settings` row ("kill-switches") and in this process. They are read
at start-up and changed only through routes/operations_remediation, which updates this process at once. Additional
APIs refresh their copy periodically. The market worker also checks the database before every outbound hop."""
from __future__ import annotations

import logging
import asyncio

logger = logging.getLogger(__name__)

ROW = "kill-switches"
SWITCHES: dict[str, dict[str, str]] = {
    "live_listings": {
        "label": "Live listing searches",
        "effect": "Stops reading the listing sites. Dealers are sent to open the search on the site instead.",
        "setting": "LIVE_LISTINGS_ENABLED",
    },
    "threat_enforce": {
        "label": "Threat detection enforcement",
        "effect": "Threat detection keeps recording findings but stops locking, holding or blocking anyone. Restrictions "
                  "already in force stay until they lapse or are released.",
        "setting": "THREAT_DETECTION_MODE",
    },
}

_engaged: dict[str, dict] = {}  # name -> {"by": email, "at": iso time, "reason": text}


def engaged(name: str) -> bool:
    return name in _engaged


async def refresh(db):
    """Only used for multi-process deployments. Retain the last known state on read failures."""
    while True:
        await asyncio.sleep(10)
        await load(db)


def state() -> dict[str, dict]:
    return {name: dict(info) for name, info in _engaged.items()}


def apply(stored: dict | None) -> None:
    """Replace this process's view with the stored row's (unknown names are ignored)."""
    global _engaged
    _engaged = {k: dict(v) for k, v in ((stored or {}).get("engaged") or {}).items() if k in SWITCHES}


async def load(db) -> None:
    """At start-up. A database that doesn't answer leaves every switch released, as the settings say."""
    try:
        apply(await db.operations_settings.find_one({"id": ROW}, {"_id": 0, "engaged": 1}))
    except Exception:  # silent-ok: logged; the deployment's own settings stay in force, which is the state before any switch
        logger.warning("Kill switches could not be read at start-up; the deployment settings apply")
