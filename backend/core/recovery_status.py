"""Read-only Cape Town access. Only the verifier can publish the current media generation."""
import asyncio
import functools
import hashlib
import json
import os
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from contextvars import ContextVar

from core import media_refs, recovery_check

FRESH = 26 * 3600
GRACE = 90 * 60
REGION = "af-south-1"
RUN = re.compile(r"[0-9]{10}-[a-f0-9]{32}")
# Whitelist the job's public stage codes. Provider strings and object keys never
# become incident text, even if a private state document is malformed.
REMEDIES = {
    "configuration": ("Task setup", "Verify the task role, development settings, region and secret bindings."),
    "database_snapshot": ("Database capture", "Check the direct TLS connection and SELECT grants. Retry in a quiet interval."),
    "media_snapshot": ("Media capture", "Check R2 list and read access, file limits and concurrent uploads."),
    "capture_blocks": ("Database blocks", "Check dump size, versioning, encryption and block upload rights."),
    "commit_manifest": ("Recovery manifest", "Check the encrypted index write and KMS data key grant."),
    "restore_blocks": ("Shared data", "Preserve all points and suspend cleanup. Check missing blocks, checksums and key access."),
    "encryption": ("Archive encryption", "Check the archive size and the writer’s KMS data key grant."),
    "upload": ("Archive upload", "Check bucket versioning, conditional write access and the S3 checksum."),
    "read_archive": ("Archive read", "Check the latest copy time and the verifier’s read permission."),
    "authenticate_archive": ("Archive integrity", "Preserve the previous version. Check the KMS key and archive integrity."),
    "restore_and_reconcile": ("Restore comparison", "Keep the previous point. Check schema dependencies, media references and historical field keys."),
    "mirror": ("Media mirror", "Check media authentication and mirror write permission before retrying."),
    "publish_verified_point": ("Restore reporting", "Check state write permission and rerun the verifier."),
}
# A reason the task gives for a failed run (infrastructure/recovery/run.py failure_reason), and what to do about it.
REASONS = {
    "counters": "Counters changed during capture. Retry in a quieter interval.",
    "permission": "Access denied. Check the reader grants and the failing task role.",
    "timeout": None,  # the stage's own advice
    "media": "Photos were replaced or deleted during three attempts. Run a new copy in a quieter interval.",
    "limit_files": "More files than one backup may hold. Check the task's time, disk and memory, then raise MAX_FILES in"
                   " infrastructure/recovery/archive.py. A new copy fails until then.",
    "limit_size": "More data than one backup may hold, or one file over 32 MiB. Check the task's time, disk and memory, then"
                  " raise LIMIT in infrastructure/recovery/archive.py. A new copy fails until then.",
}
_meter = {"served": 0, "errors": 0, "last_served": None}
_lock = threading.Lock()
_pointer_lock = threading.Lock()
_pointer = None
_reports = ThreadPoolExecutor(max_workers=1, thread_name_prefix="recovery-status")
_cache = None
_pending = None
media_request = ContextVar("recovery_media_request", default=False)


def configured():
    return bool(os.getenv("RECOVERY_BUCKET", "").strip())


def fallback_enabled():
    return configured() and os.getenv("MEDIA_READ_FAILOVER") == "enabled" and os.getenv("APP_STAGE") == "development"


@functools.lru_cache(maxsize=1)
def client():
    from core.r2 import storage_client
    from botocore.config import Config
    access, secret = os.environ["RECOVERY_ACCESS_KEY_ID"], os.environ["RECOVERY_SECRET_ACCESS_KEY"]
    if not access or not secret or os.getenv("APP_STAGE") != "development":
        raise ValueError("Invalid development recovery reader")
    return storage_client(
        region_name=REGION, aws_access_key_id=access, aws_secret_access_key=secret,
        config=Config(ignore_configured_endpoint_urls=True, signature_version="s3v4",
                      connect_timeout=1, read_timeout=3, retries={"total_max_attempts": 1}))


def read(key, maximum):
    bucket = os.environ["RECOVERY_BUCKET"]
    if not re.fullmatch(r"[a-z0-9-]{3,63}", bucket):
        raise ValueError("Invalid recovery bucket")
    result = client().get_object(Bucket=bucket, Key=key)
    with closing(result["Body"]) as body:
        if not 0 < result["ContentLength"] <= maximum:
            raise ValueError("Invalid recovery file size")
        data = body.read(maximum + 1)
        if len(data) != result["ContentLength"]:
            raise ValueError("Incomplete download")
        return data, result.get("ContentType")


def record(kind, now):
    doc = json.loads(read("state/" + kind + ".json", 4096)[0])
    if (doc["kind"] != kind or doc["version"] != 1 or type(doc["ok"]) is not bool
            or type(doc["at"]) is not int or not 0 < doc["at"] <= now + 60):
        raise ValueError()
    if not doc["ok"]:
        return {"ok": False, "at": doc["at"],
                "stage": doc.get("stage") if doc.get("stage") in REMEDIES else None,
                "reason": doc.get("reason") if doc.get("reason") in REASONS else None}
    if not RUN.fullmatch(doc["run"]) or int(doc["run"][:10]) > doc["at"]:
        raise ValueError()
    if any(type(doc[k]) is not int or not 0 <= doc[k] < 10**12 for k in ("tables", "rows", "objects", "mirrored")):
        raise ValueError()
    if not doc["tables"] or not doc["objects"] or doc["mirrored"] > doc["objects"]:
        raise ValueError()
    if type(doc.get("layout", 1)) is not int or doc.get("layout", 1) not in (1, 2):
        raise ValueError()
    if doc.get("layout") == 2 and kind != "copy" and not re.fullmatch("[0-9a-f]{64}", doc["mirror_index"]):
        raise ValueError()
    return doc


def current(now):
    global _pointer
    # Only a successful restore can be used. Never block healthy R2 reads on S3.
    with _pointer_lock:
        if not _pointer or _pointer[0] <= time.monotonic():
            # Single flight, including failures. No network call holds the reporting lock.
            _pointer = time.monotonic() + 60, None, None
            doc = record("verified", now)
            if not doc["ok"]:
                raise ValueError()
            members = None
            if doc.get("layout") == 2:
                raw = read("standby-sets/" + doc["run"], 4 * 1024 * 1024)[0]
                if hashlib.sha256(raw).hexdigest() != doc["mirror_index"]:
                    raise ValueError("Mirror index mismatch")
                index = json.loads(raw)
                members = index["files"]
                if (index["version"] != 2 or index["run"] != doc["run"] or not isinstance(members, dict)
                        or not 0 < len(members) == doc["mirrored"] <= 20000):
                    raise ValueError("Invalid mirror membership")
            _pointer = time.monotonic() + 60, doc["run"], members
        _, run, members = _pointer
    if not run or now - int(run[:10]) > FRESH:
        raise ValueError("Expired mirror")
    return run, members


def eligible(name):
    return bool(re.fullmatch("documents/pdf/[0-9a-f]{64}", name) or
                (name.startswith("photos/") and recovery_check.PHOTO_KEY.fullmatch(name[7:])))


def transient(error):
    from botocore import exceptions as errors
    if isinstance(error, errors.ClientError):
        return (error.response.get("ResponseMetadata", {}).get("HTTPStatusCode") in {429, 500, 502, 503, 504}
                and error.response.get("Error", {}).get("Code") in
                {"InternalError", "ServiceUnavailable", "SlowDown", "RequestTimeout", "TooManyRequests", "BadGateway",
                 "GatewayTimeout", "429", "500", "502", "503", "504"})
    return isinstance(error, (errors.EndpointConnectionError, errors.ConnectTimeoutError, errors.ReadTimeoutError,
                              errors.ConnectionClosedError, errors.IncompleteReadError, errors.ResponseStreamingError))


def mirror(name, keys):
    try:
        if not eligible(name):
            raise ValueError()
        run, members = current(time.time())
        if members is None:
            sealed, mime = read("mirror/" + run + "/" + name, recovery_check.MAX_FILE)
        else:
            address = members[hashlib.sha256(name.encode()).hexdigest()]
            if not re.fullmatch("[0-9a-f]{64}", address):
                raise ValueError()
            sealed, mime = read("standby-objects/" + address, recovery_check.MAX_FILE)
            if hashlib.sha256(sealed).hexdigest() != address:
                raise ValueError()
        data = media_refs.open_file(sealed, name, keys)
        digest = name.rsplit("/", 1)[1]
        if not data or not hashlib.sha256(data).hexdigest().startswith(digest):
            raise ValueError()
        if name.startswith("documents/") and not data.startswith(b"%PDF"):
            raise ValueError()
        safe_type = mime if mime in {"image/jpeg", "image/png", "image/webp", "application/pdf"} else "application/octet-stream"
        with _lock:
            _meter["served"] += 1
            _meter["last_served"] = int(time.time())
        return data, safe_type
    except Exception:
        with _lock:
            _meter["errors"] += 1
        raise RuntimeError("Verified media copy unavailable") from None


def _numbers(data, names):
    if not isinstance(data, dict) or any(type(data.get(k)) is not int or not 0 <= data[k] < 10**15 for k in names):
        raise ValueError()
    return {k: data[k] for k in names}


def _efficiency(verified, now, details):
    """Only bounded numbers leave this process. A delayed maintenance run is separate from restore health."""
    latest = _numbers(verified["transfer"], ("logical_bytes", "new_bytes", "uploaded_bytes", "manifest_bytes",
                                             "db_blocks", "reused_blocks", "fetched"))
    if (not latest["logical_bytes"] or not latest["manifest_bytes"] or not latest["db_blocks"] or
            latest["new_bytes"] > latest["logical_bytes"] or
            latest["fetched"] > verified["objects"] or latest["reused_blocks"] > latest["db_blocks"]):
        raise ValueError()
    details["transfer"] = latest
    data = json.loads(read("state/efficiency.json", 4096)[0])
    if data["kind"] != "efficiency" or data["version"] != 1 or data["ok"] is not True:
        raise ValueError()
    if data["run"] != verified["run"]:
        return
    totals = _numbers(data, ("points", "logical_bytes", "unique_bytes", "physical_bytes", "mirror_bytes",
                             "marked_bytes", "candidates", "at"))
    if (not totals["points"] or not 0 < totals["unique_bytes"] <= totals["logical_bytes"]
            or totals["logical_bytes"] < latest["logical_bytes"] or not totals["physical_bytes"]
            or not totals["mirror_bytes"] or (not data["applied"] and totals["marked_bytes"])
            or not verified["at"] <= totals["at"] <= now + 60 or type(data["applied"]) is not bool):
        raise ValueError()
    details["efficiency"] = {**totals, "applied": data["applied"]}


def report(now):
    from botocore.exceptions import BotoCoreError, ClientError
    details = {}
    with _lock:
        details.update(_meter, enabled=fallback_enabled())

    def result(status, source, action):
        return {"id": "backups", "status": status, "source": source, "checked_at": now,
                "recovery": {**details, "action": action}}

    def load(kind):
        try:
            return record(kind, now)
        except (BotoCoreError, ClientError, KeyError, TypeError, ValueError, OSError, OverflowError, RecursionError):
            return None  # unavailable evidence must not clear an incident

    def failed(doc, title, action):
        details["job"] = "copy" if doc is copy else "restore"
        details.update(stage=doc["stage"], attempted=doc["at"], reason=doc.get("reason"))
        if doc["stage"]:
            label, action = REMEDIES[doc["stage"]]
            title += " · " + label
        return result("failed", title, REASONS.get(doc.get("reason")) or action)

    copy, verified, restore = (load(k) for k in ("copy", "verified", "restore"))
    if verified and verified["ok"]:
        details.update(restored=verified["at"], point=int(verified["run"][:10]),
                       **{k: verified[k] for k in ("rows", "objects", "tables", "mirrored")})
        if verified.get("layout") == 2:
            try:
                _efficiency(verified, now, details)
            except (BotoCoreError, ClientError, KeyError, TypeError, ValueError, OSError, OverflowError, RecursionError):
                # A missing scan during the grace period is normal on the first run.
                details.pop("efficiency", None)
            details["storage_check"] = ("reported" if "efficiency" in details else
                                        "pending" if now - verified["at"] < GRACE else "unavailable")
    if copy and copy["ok"]:
        details["copied"] = copy["at"]
    if not copy:
        return result("failed", "No valid backup report", "Check the Cape Town reader and scheduled copy task.")
    if not copy["ok"]:
        return failed(copy, "Encrypted backup failed", "Inspect the copy task stage, fix access or capacity and rerun.")
    age = max(0, now - int(copy["run"][:10]))
    if age > FRESH:
        return result("failed", "Daily backup overdue", "Check the copy schedule and last task exit. Run a new copy.")
    if restore and not restore["ok"] and restore["at"] >= copy["at"]:
        return failed(restore, "Restore failed", "Preserve the last verified point. Check the restore task stage and retry.")
    if not restore or not verified or not verified["ok"] or not restore["ok"] or \
            restore.get("run") != copy["run"] or verified["run"] != copy["run"] or \
            not copy["at"] <= verified["at"] <= restore["at"] or not verified["mirrored"] or \
            any(copy.get(k) != verified.get(k) or restore.get(k) != verified.get(k)
                for k in ("tables", "rows", "objects", "layout", "transfer")) or \
            restore.get("mirror_index") != verified.get("mirror_index"):
        waiting = now - copy["at"] < GRACE and (not verified or now - details.get("point", 0) <= FRESH)
        return result("degraded" if waiting else "failed", "Awaiting restore" if waiting else "Restore proof missing or late",
                      "Check the verifier schedule and run it on the latest archive. Keep the prior verified point.")
    return result("healthy", f"Restored and checked · recovery point {age // 3600}h old",
                  "Keep the field key history available. Investigate any media fallback errors separately.")


async def reading():
    """One bounded worker and a shared refresh per process, even with multiple NOC viewers."""
    global _cache, _pending
    loop = asyncio.get_running_loop()
    if _cache and _cache[0] > time.monotonic():
        return _cache[1]
    if _pending is None or _pending.get_loop() is not loop:
        _pending = loop.run_in_executor(_reports, report, int(time.time()))
    future = _pending
    try:
        row = await asyncio.wait_for(asyncio.shield(future), 1.5)
    except TimeoutError:
        return {"id": "backups", "status": "unknown", "source": "Waiting for backup evidence"}
    _cache = time.monotonic() + 180, row
    if future is _pending:
        _pending = None
    return row
