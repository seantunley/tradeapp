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
_meter = {"served": 0, "errors": 0, "last_served": None}
_lock = threading.Lock()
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
    import botocore.session
    from botocore.config import Config
    access, secret = os.environ["RECOVERY_ACCESS_KEY_ID"], os.environ["RECOVERY_SECRET_ACCESS_KEY"]
    if not access or not secret or os.getenv("APP_STAGE") != "development":
        raise ValueError("Invalid development recovery reader")
    return botocore.session.get_session().create_client(
        "s3", region_name=REGION, aws_access_key_id=access, aws_secret_access_key=secret,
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
        return {"ok": False, "at": doc["at"]}
    if not RUN.fullmatch(doc["run"]) or int(doc["run"][:10]) > doc["at"]:
        raise ValueError()
    if any(type(doc[k]) is not int or not 0 <= doc[k] < 10**12 for k in ("tables", "rows", "objects", "mirrored")):
        raise ValueError()
    if not doc["tables"] or not doc["objects"] or doc["mirrored"] > doc["objects"]:
        raise ValueError()
    return doc


def current(now):
    global _pointer
    # Only a successful restore can be used. Never block healthy R2 reads on S3.
    with _lock:
        if not _pointer or _pointer[0] <= time.monotonic():
            doc = record("verified", now)
            if not doc["ok"]:
                raise ValueError()
            _pointer = time.monotonic() + 60, doc["run"]
        run = _pointer[1]
    if now - int(run[:10]) > FRESH:
        raise ValueError("Expired mirror")
    return run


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
        sealed, mime = read("mirror/" + current(time.time()) + "/" + name, recovery_check.MAX_FILE)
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


def report(now):
    details = {}
    with _lock:
        details.update(_meter, enabled=fallback_enabled())

    def result(status, source, action):
        return {"id": "backups", "status": status, "source": source, "checked_at": now,
                "recovery": {**details, "action": action}}

    def load(kind):
        try:
            return record(kind, now)
        except Exception:
            return None  # unavailable evidence must not clear an incident

    copy, verified, restore = (load(k) for k in ("copy", "verified", "restore"))
    if verified and verified["ok"]:
        details.update(restored=verified["at"], point=int(verified["run"][:10]),
                       **{k: verified[k] for k in ("rows", "objects", "tables", "mirrored")})
    if copy and copy["ok"]:
        details["copied"] = copy["at"]
    if not copy:
        return result("failed", "No valid backup report", "Check the Cape Town reader and scheduled copy task.")
    if not copy["ok"]:
        return result("failed", "Encrypted backup failed", "Inspect the copy task stage, fix access or capacity and rerun.")
    age = now - int(copy["run"][:10])
    if age > FRESH:
        return result("failed", "Daily backup overdue", "Check the copy schedule and last task exit. Run a new copy.")
    if restore and not restore["ok"] and restore["at"] >= copy["at"]:
        return result("failed", "Restore failed", "Preserve the last verified point. Check the restore task stage and retry.")
    if not restore or not verified or not verified["ok"] or not restore["ok"] or \
            restore.get("run") != copy["run"] or verified["run"] != copy["run"] or \
            not copy["at"] <= verified["at"] <= restore["at"] or not verified["mirrored"] or \
            any(copy[k] != verified[k] or restore[k] != verified[k] for k in ("tables", "rows", "objects")):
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
