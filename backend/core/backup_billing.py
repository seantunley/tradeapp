"""Small, strictly projected receipts. This reader cannot fetch the billing vault."""
import json
import os
import re

from core import recovery_status
from core.backup_store import event, fingerprint


def enabled():
    return os.getenv("APP_STAGE") == "development" and os.getenv("BACKUP_BILLING_OFFSITE") == "enabled"


def receipt(source, now):
    if source not in ("billing", "redis"):
        raise ValueError()
    item = json.loads(recovery_status.read("state/" + source + "-offsite.json", 2048)[0])
    at, stage = item["at"], item["stage"]
    expected = {"inventory": "failed", "prepare": "unavailable", "decrypt": "failed",
                "restore": "failed", "verified": "passed"}
    if (item["target"] != source or type(item["version"]) is not int or item["version"] != 1
            or type(at) is not int or not 0 < at <= now + 60
            or not isinstance(stage, str) or stage not in expected or item["status"] != expected[stage]):
        raise ValueError()
    data = {"offsite": True, "stage": stage, "status": item["status"], "at": at}
    if stage == "inventory":
        return data, [event(source, "copy", "failed", at=at, stage=stage, key=fingerprint(source, stage, at))]
    run, copied = item["point"], item["copied"]
    if (not re.fullmatch(r"[0-9]{10}-[0-9a-f]{32}", run) or type(copied) is not int
            or not 0 < int(run[:10]) <= copied <= at or copied - int(run[:10]) > 600):
        raise ValueError()
    data.update(latest=copied, point=int(run[:10]), run=run)
    details = {}
    if stage == "verified":
        for name in (("tables", "rows") if source == "billing" else ("loaded", "expired")):
            value = item[name]
            if type(value) is not int or not (1 if name in ("tables", "rows") else 0) <= value < 10**12:
                raise ValueError()
            details[name] = value
        data.update(details, restored=at)
    return data, [
        event(source, "copy", "captured", at=copied, run=run, key=fingerprint(source, "copy", run)),
        event(source, "restore", item["status"], at=at, stage=stage, run=run,
              key=fingerprint(source, "restore", run, at, stage), **details)]
