"""A push and an email to administrators when a NOC panel turns red, and again when it clears (#1468).

The colours come from core/noc_status, so an alert can't disagree with the screens. One message for each panel at a time:
a new red problem is told once, a second one of the same kind is told again, and "back to normal" goes out when every
red problem is gone. A panel that can't be read keeps what was said, and so does one problem a reading can't judge
(`unsure`, such as an audit check with no verdict since a restart): unknown is never a recovery.

- **Operations and Backups** are looked at every 30 seconds, from the operations store. Security, Billing and Running
  costs are looked at after something is written to the business database (at most every five minutes). So in economy
  mode nothing here wakes a sleeping database until a red problem starts, grows, shrinks or ends.
- **What was told** is one row, written in the same transaction as the queued messages. A restart or a second server
  doesn't tell it twice. It is also written when a problem shrinks or goes while others stay red. Without that, the
  same problem coming back looks as if it was told already.
- **Delivery** is the notice queue's (core/notify_outbox): kept, retried, and recorded in the alert centre.
- **When the business database itself is down** nothing can be queued. For Operations and Backups the devices read
  earlier are rung directly with the fixed label alone, and the full message follows once the database answers. The other
  panels only try again: they are read from that same database, and Running costs is private to its owner. GitHub's
  uptime check covers a server that is down altogether.
- **Words:** a lock screen shows only a fixed label (push_direct.SAFE_TITLES). An email goes to administrators' own
  addresses. Neither has an amount. Security sends no email here, because each serious finding already has one
  (core/log_scans)."""
from __future__ import annotations

import asyncio
import html
import logging
import os
import time
from datetime import datetime, timedelta, timezone

import docstore
from core import job_loop, noc_status, notify_outbox
from core.db import db
from core.running_costs import store as cost_store
from core.tenancy import live

_log = logging.getLogger(__name__)
ROW = "noc-alerts"  # in operations_settings
PREF = "noc_alerts"  # the switch in routes/account.NOTIFICATION_PREF_KEYS
FROM_OPERATIONS = ("operations", "backups")
FROM_BUSINESS = ("security", "billing", "costs")
WATCH_S, JOB_S, SEND_S = 30, 300, 20
# A server problem that comes and goes is one problem: it must stay away this long before it counts as cleared.
HOLD_S = {"operations": 600, "backups": 600}
NO_EMAIL = {"security"}
_told: dict[str, dict] = {}  # this server's copy of the row, with when each problem was last missing
_devices: list[dict] = []
_rung: set[tuple[str, str]] = set()
_loaded = False
_lock = asyncio.Lock()


def titles(name: str) -> dict[str, str]:
    return {"red": f"{name}: needs attention", "clear": f"{name}: back to normal"}


TITLES = frozenset(title for name in noc_status.PANELS.values() for title in titles(name).values())


def step(told: dict, reading: dict, now: float, hold: float = 0) -> tuple[dict, str | None, list[dict]]:
    """What to remember, "red", "clear" or None, and the problems that are new. Pure."""
    before = told.get("open", {})
    if reading["tone"] == "unknown":
        return told, None, []
    if reading["tone"] == "off":  # switched off, or no budget any more: nothing to clear and nobody to tell
        return {**told, "open": {}, "gone": {}}, None, []
    red = {p["key"]: p for p in reading["problems"] if p["tone"] == "red"}
    fresh = [p for key, p in red.items() if not p["waiting"] and p["n"] > before.get(key, 0)]
    still, gone = {}, {}
    for key, n in before.items():
        if key in red:
            still[key] = min(n, red[key]["n"])
        elif key in reading["unsure"]:
            still[key] = n
        else:
            since = told.get("gone", {}).get(key, now)
            if now - since < hold:
                still[key], gone[key] = n, since
    still.update({p["key"]: p["n"] for p in fresh})
    kind = "red" if fresh else "clear" if before and not still else None
    return {**told, "open": still, "gone": gone}, kind, fresh


def words(reading: dict, kind: str, fresh: list[dict]) -> str:
    if kind == "red":
        shown = ". ".join(p["title"] for p in fresh[:3])
        return shown + (f". And {len(fresh) - 3} more" if len(fresh) > 3 else "") + "."
    amber = sum(p["tone"] == "amber" for p in reading["problems"])
    return "Every red problem has cleared." + (f" {noc_status.many(amber, 'amber item')} left to look at." if amber else "")


def _page(title: str, message: str, fresh: list[dict]) -> str:
    from routes.auth import setup_origin
    rows = "".join(f"<li><b>{html.escape(p['title'])}</b>{'<br>' + html.escape(p['detail']) if p.get('detail') else ''}</li>"
                   for p in fresh)
    link = setup_origin()
    return (f"<p><b>{html.escape(title)}</b></p>" + (f"<ul>{rows}</ul>" if rows else f"<p>{html.escape(message)}</p>")
            + (f'<p><a href="{html.escape(link, quote=True)}/status">Open the status page</a></p>' if link else "")
            + "<p>You can turn these alerts off on the status page.</p>")


async def _people(panel: str) -> list[dict]:
    """Administrators who can sign in now. Running costs goes to its owner alone."""
    query = {"role": "admin", **({"id": cost_store.owner_id()} if panel == "costs" else {})}
    rows = await db.users.find(query, {
        "_id": 0, "id": 1, "email": 1, "role": 1, "active": 1, "archived_at": 1, "deleted_at": 1, "security_operator": 1,
        "security_locked_at": 1, "security_hold_until": 1, "notification_preferences": 1, "notification_email": 1}).to_list(50)
    now = datetime.now(timezone.utc).isoformat()
    return [u for u in rows if live(u) and not u.get("security_locked_at") and (u.get("security_hold_until") or "") <= now
            and (panel != "costs" or cost_store.permitted(u))]


async def _queue(key: str, panel: str, title: str, message: str, fresh: list[dict], people: list[dict]) -> None:
    from notifications import _switched_on
    await notify_outbox.enqueue(key, "push", [u["id"] for u in people], {
        "title": title, "message": message, "action_url": "/status", "personal": True, "kind": "noc", "pref": PREF})
    if panel in NO_EMAIL:
        return
    page = _page(title, message, fresh)
    for u in people:
        if u.get("email") and _switched_on(u, PREF):
            await notify_outbox.enqueue(f"{key}:{u['id']}", "email", u["email"], {"subject": f"TradeApp {title}", "html": page})


async def _tell(panel: str, reading: dict, now: float) -> dict:
    """Decide again from the shared row, under its lock. Queue what is still untold and save what is open now, in the same
    transaction."""
    async with docstore.transaction(db, lock=ROW):
        row = await db.operations_settings.find_one({"id": ROW}, {"_id": 0, "panels": 1}) or {}
        saved = {**(row.get("panels") or {}).get(panel, {}), "gone": _told.get(panel, {}).get("gone", {})}
        told, kind, fresh = step(saved, reading, now, HOLD_S.get(panel, 0))
        told["seq"] = saved.get("seq", 0) + bool(kind)
        if kind:
            title = titles(noc_status.PANELS[panel])[kind]
            await _queue(f"noc-alert:{panel}:{told['seq']}", panel, title, words(reading, kind, fresh), fresh,
                         await _people(panel))
        if kind or told["open"] != saved.get("open", {}):
            await db.operations_settings.update_one({"id": ROW}, {"$set": {
                "id": ROW, f"panels.{panel}": {"open": told["open"], "seq": told["seq"]}}}, upsert=True)
    return told


async def _ring(panel: str, fresh: list[dict]) -> None:
    """The database didn't take the message. Ring the administrators' devices known from before, once for each problem."""
    import push_direct
    new = {(panel, p["key"]) for p in fresh} - _rung
    if new and _devices:
        _rung.update(new)
        await push_direct.ring(_devices, titles(noc_status.PANELS[panel])["red"])


async def _remember_devices() -> None:
    import push_direct
    from core.notifications import filter_recipients_by_pref
    ids = await filter_recipients_by_pref([u["id"] for u in await _people("operations")], PREF)
    since = (datetime.now(timezone.utc) - timedelta(days=push_direct.PUSH_BINDING_DAYS)).isoformat()
    _devices[:] = await db.push_tokens.find({"user_id": {"$in": ids}, "updated_at": {"$gte": since}},
                                            {"_id": 0, "device_token": 1, "platform": 1}).to_list(100)


async def check(panels) -> None:
    """Compare each panel with what was last told. The database is written only when the open red problems changed."""
    global _loaded
    async with _lock:
        if not _loaded:
            row = await db.operations_settings.find_one({"id": ROW}, {"_id": 0, "panels": 1}) or {}
            _told.update(row.get("panels") or {})
            await _remember_devices()
            _loaded = True
        now = time.time()
        for panel, reading in (await noc_status.read(panels)).items():
            before = _told.get(panel, {})
            told, kind, fresh = step(before, reading, now, HOLD_S.get(panel, 0))
            if kind or told.get("open", {}) != before.get("open", {}):
                try:
                    async with asyncio.timeout(SEND_S):
                        told = await _tell(panel, reading, now)
                except Exception as exc:
                    # Nothing was told, saved or remembered, so the next pass tries again.
                    noc_status.warn(f"alert for {panel}", exc)
                    if kind == "red" and panel in FROM_OPERATIONS:  # every administrator may see these
                        await _ring(panel, fresh)
                    continue
                _rung.difference_update({key for key in _rung if key[0] == panel})
            _told[panel] = told


async def business() -> None:
    """The tracked job. The database is awake here, so the devices to ring without it are read again too."""
    panels = [p for p in FROM_BUSINESS if p != "costs" or cost_store.owner_id()]
    await check(panels)
    await _remember_devices()


def start(background: set) -> None:
    job_loop.start("noc_alerts", JOB_S, business, background, _log, schedule="activity")
    if os.getenv("OPS_DATABASE_URL"):  # "always": it reads the operations store, never the database economy mode lets sleep
        job_loop.start("noc_watch", WATCH_S, lambda: check(FROM_OPERATIONS), background, _log, schedule="always")


async def test(user: dict) -> dict:
    """One push now and one queued email, to the administrator who asked."""
    import push_direct
    from notifications import _switched_on
    title, message = "NOC alerts: test", "Alerts from the NOC panels reach you here."
    sent = await push_direct.send(db, [user["id"]], {"title": title, "message": message, "action_url": "/status",
                                                     "personal": True, "kind": "noc"})
    me = await db.users.find_one({"id": user["id"]}, {"_id": 0, "email": 1, "notification_preferences": 1,
                                                      "notification_email": 1}) or {}
    email = bool(me.get("email")) and _switched_on(me, PREF)
    if email:
        await notify_outbox.enqueue(f"noc-alert-test:{user['id']}:{int(time.time())}", "email", me["email"],
                                    {"subject": f"TradeApp {title}", "html": _page(title, message, [])})
    return {"devices": sent["devices"], "delivered": sent["delivered"], "email": email}
