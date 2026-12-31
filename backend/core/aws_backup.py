"""Local Cape Town observer receipts for the independent, append-only backup journal."""
from core import aws_development as dev, backup_store as store


def issues(values, now):
    found = {}

    def add(key, problem, action, severity="critical"):
        found[key] = dict(source=key, problem=problem, action=action, severity=severity)

    doc = values.get("cape", {})
    limits = values.get("settings", {}).get("limits", {}).get("age", [24, 26])
    if not 0 <= now - values.get("heartbeat", {}).get("at", 0) <= 240:
        add("collector", "Backup collector is silent", "Check the independent operations store and timer.")
    if not values.get("integrity", {}).get("valid"):
        add("journal", "Journal integrity unconfirmed", "Check restricted grants and verify the chain.")
    if not 0 <= now - doc.get("at", 0) <= 180:
        add("vault", "Cape Town evidence is missing or stale", "Check the host evidence timer and read-only mount.")
        return found
    if not doc.get("timer"):
        add("events", "Daily copy timer is down", "Check the 03:15 SAST timer in Cape Town.")
    copy = doc.get("copy")
    if doc.get("last_failed") or not doc.get("matched") or not copy or copy > now:
        add("vault", "Matching readbacks are unconfirmed", "Check the AWS checksum and Frankfurt readback receipts.")
    elif now - copy >= 3600 * limits[0]:
        add("vault", "Combined copy is ageing", "Check the last completed archive in Cape Town and Frankfurt.",
            "critical" if now - copy >= 3600 * limits[1] else "warning")
    if doc.get("restore_failed"):
        add("restore", "Restore drill failed", "Preserve the archive. Check the isolated restore log.")
    elif not doc.get("restore") or not 0 <= now - doc["restore"] < dev.DRILL_MAX_AGE:
        add("restore", "No verified restore in the past seven days", "Test all four databases, files and billing Redis in isolation.")
    if not doc.get("web_verified"):
        add("web", "AWS frontend restore unconfirmed", "Compare the released assets with the independent web copy.", "gap")
    if not doc.get("kit_verified"):
        add("kit", "AWS configuration recovery unconfirmed", "Confirm separate recovery key custody and test the dev configuration kit.", "gap")
    if not doc.get("railway_verified"):
        add("points", "Railway recovery unconfirmed", "Verify a recent cold copy and manual recovery before transferring dealers.", "warning")
    return found


async def capture(conn, now):
    """A fresh observation does not refresh the age of a backup or a drill."""
    doc = dev.evidence(now)
    prior = await store.state(conn, "cape")
    if prior == doc:
        return
    events = []
    for key in ("copy", "restore"):
        if doc.get(key) and prior.get(key) != doc[key]:
            stamp = doc[key]
            events.append(store.event("aws", key, "passed", at=stamp,
                                      key=store.fingerprint("cape-dev", key, stamp),
                                      objects=doc.get("media") if key == "copy" else None))
    await store.append(conn, events)
    await store.put(conn, "cape", doc)
