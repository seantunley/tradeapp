"""One-shot jobs. No API startup, secrets, file names or provider errors in task logs."""
import base64
import hashlib
import json
import logging
import os
import re
import shutil
import signal
import sys
import tempfile
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path

import botocore.session
from botocore.config import Config

import archive
import database
import incremental
import maintenance
import vault
from core import media_refs, recovery_check
from database import require

REGION = "af-south-1"
STAGE = "configuration"
ATTEMPT = None
POINT = None


def note(result, report=None):
    if not ATTEMPT:
        return
    safe = {k: v for k, v in (report or {}).items()
            if k in {"tables", "objects", "points", "rows", "marked_bytes"} and type(v) is int and 0 <= v < 10**15}
    print(json.dumps({"backup_event": 1, **ATTEMPT, "point": POINT, "stage": STAGE,
                      "duration": round(time.monotonic() - START, 2), "outcome": result, **safe}), flush=True)


def stage(name):
    global STAGE
    STAGE = name
    print(json.dumps({"stage": name}), flush=True)


def publish(s3, bucket, kind, ok, **fields):
    body = {"version": 1, "kind": kind, "ok": ok, "at": int(time.time()), **fields}
    s3.put_object(Bucket=bucket, Key="state/" + kind + ".json", Body=json.dumps(body).encode(),
                  ServerSideEncryption="AES256", ContentType="application/json", CacheControl="no-store")


def counts(manifest, mirrored=0):
    tables = manifest["database"]["tables"]
    return {"run": manifest["run"], "tables": len(tables), "rows": sum(x[0] for x in tables.values()),
            "objects": len(manifest["objects"]), "mirrored": mirrored}


def transfer(point, stored):
    return {**point["transfer"], "logical_bytes": incremental.validate(point), "manifest_bytes": stored}


def failure_reason(error):
    if isinstance(error, ValueError) and str(error) == "Counters changed, retry":
        return "counters"
    if isinstance(error, incremental.MediaChanged):
        return "media"
    if isinstance(error, incremental.OverLimit):
        return "limit_" + str(error)
    if getattr(error, "sqlstate", None) == "42501":
        return "permission"
    if isinstance(error, TimeoutError):
        return "timeout"
    return "unknown"


def snapshot(params, folder):
    global POINT
    token = os.getenv("BACKUP_COPY_REQUEST") or uuid.uuid4().hex
    require(re.fullmatch("[0-9a-f]{32}", token), "Invalid request")
    for attempt in range(3):
        POINT = str(int(time.time())) + "-" + token
        try:
            return database.dump(params, folder)
        except ValueError as exc:
            if attempt == 2 or failure_reason(exc) != "counters":
                raise
            # A moving sequence invalidates the entire snapshot. No blocks have been published.
            shutil.rmtree(folder / "database.dump")
            time.sleep(2 ** (attempt + 1))


def copy(root, folder, *args):
    for attempt in range(3):
        try:
            return copy_once(root, folder, *args)
        except incremental.MediaChanged:
            if attempt == 2:
                raise
            # Start again from a new snapshot: the old one may name the file that went. Blocks already stored are reused.
            shutil.rmtree(folder / "database.dump")
            time.sleep(2 ** (attempt + 1))


def copy_once(root, folder, s3, kms, bucket, key, r2, source_bucket, params):
    stage("database_snapshot")
    before = snapshot(params, folder)
    run = POINT
    stage("capture_blocks")
    capture = incremental.Capture(s3, kms, bucket, key, run)
    files = capture.database_files(folder / "database.dump")
    stage("media_snapshot")
    objects = capture.media(r2, source_bucket)
    point = {"version": 2, "run": run, "database": before, "objects": objects,
             "files": files, "transfer": capture.transfer}
    stage("commit_manifest")
    stored = incremental.commit(s3, kms, bucket, key, point)
    report = {**counts(point), "layout": 2, "transfer": transfer(point, stored)}
    publish(s3, bucket, "copy", True, **report)
    return report


def legacy_mirror(folder, manifest, s3, bucket, keys):
    def put(name):
        if name.startswith("brand-assets/"):
            return 0
        require((name.startswith("photos/") and recovery_check.PHOTO_KEY.fullmatch(name[7:]))
                or re.fullmatch("documents/pdf/[0-9a-f]{64}", name), "Unknown media")
        data = (folder / "objects" / name).read_bytes()
        opened = media_refs.open_file(data, name, keys)
        digest = name.rsplit("/", 1)[1]
        require(opened and hashlib.sha256(opened).hexdigest().startswith(digest), "Content address mismatch")
        checksum, mime = manifest["objects"][name]
        check = base64.b64encode(bytes.fromhex(checksum)).decode()
        result = s3.put_object(Bucket=bucket, Key="mirror/" + manifest["run"] + "/" + name, Body=data,
                               ChecksumSHA256=check, ContentType=mime, ServerSideEncryption="AES256")
        require(result.get("ChecksumSHA256") == check, "Mirror checksum failed")
        return 1

    with ThreadPoolExecutor(max_workers=4) as workers:
        return sum(workers.map(put, manifest["objects"]))


def latest(s3, bucket):
    with closing(s3.get_object(Bucket=bucket, Key="state/copy.json")["Body"]) as body:
        doc = json.loads(body.read(4097))
    require(doc["ok"] is True and doc["kind"] == "copy" and doc["version"] == 1, "Copy failed")
    return doc["run"]


def restore(root, folder, s3, kms, bucket, key, keys, historical=None):
    stage("read_archive")
    global POINT
    POINT = run = historical or latest(s3, bucket)
    request = os.getenv("BACKUP_COPY_REQUEST")
    if request:
        require(re.fullmatch("[0-9a-f]{32}", request) and run.endswith("-" + request), "Superseded request")
    archive.context(bucket, run)
    if not historical:
        require(0 <= time.time() - int(run[:10]) < 26 * 3600, "Stale recovery point")
    v2 = any(i["Key"] == "points/" + run for i in vault.listing(s3, bucket, "points/"))
    stage("authenticate_archive")
    if v2:
        opener = vault.Opener(kms, key, bucket)
        manifest, stored = incremental.load(s3, bucket, opener, run)
        stage("restore_blocks")
        incremental.reconstruct(folder, manifest, s3, bucket, opener)
    else:
        response = s3.get_object(Bucket=bucket, Key="archives/" + run, ChecksumMode="ENABLED")
        manifest = archive.unpack(root, folder, kms, key, bucket, run, response)
    stage("restore_and_reconcile")
    database.verify(folder, manifest["database"], keys)
    if historical:
        return counts(manifest)  # a manual drill can never replace a live pointer
    stage("mirror")
    require(run == latest(s3, bucket), "Superseded capture")
    if v2:
        mirrored, index = incremental.publish_media(folder, manifest, s3, bucket, keys)
        report = {**counts(manifest, mirrored), "layout": 2, "mirror_index": index,
                  "transfer": transfer(manifest, stored)}
    else:
        report = counts(manifest, legacy_mirror(folder, manifest, s3, bucket, keys))
    require(report["mirrored"] > 0 and run == latest(s3, bucket), "Superseded copy or missing mirror")
    stage("publish_verified_point")
    publish(s3, bucket, "verified", True, **report)
    publish(s3, bucket, "restore", True, **report)
    return report


def task(args, s3, kms, bucket, key, session, config):
    mode = args[0]
    if mode == "collect":
        stage("inspect_retention")
        result = maintenance.collect(s3, kms, bucket, key, apply=os.getenv("RECLAIM") == "apply")
        publish(s3, bucket, "efficiency", True, **result)
        return result
    with tempfile.TemporaryDirectory(prefix="recovery-") as temp:
        root = Path(temp)
        folder = root / "payload"
        folder.mkdir()
        if mode == "copy":
            endpoint = os.environ["R2_ENDPOINT"].rstrip("/")
            require(re.fullmatch(r"https://[a-f0-9]{32}(\.(eu|fedramp))?\.r2\.cloudflarestorage\.com", endpoint),
                    "Invalid R2 endpoint")
            r2 = session.create_client("s3", region_name="auto", endpoint_url=endpoint,
                                       aws_access_key_id=os.environ["R2_ACCESS_KEY_ID"],
                                       aws_secret_access_key=os.environ["R2_SECRET_ACCESS_KEY"],
                                       config=config.merge(Config(signature_version="s3v4",
                                                                  s3={"addressing_style": "path"})))
            return copy(root, folder, s3, kms, bucket, key, r2, os.environ["R2_BUCKET"],
                          database.source(os.environ["BACKUP_DATABASE_URL"]))
        else:
            return restore(root, folder, s3, kms, bucket, key, recovery_check._keyring(),
                             args[1] if mode == "verify" else None)


class Stopped(BaseException):
    """Leave the mutex before reporting cancellation or timeout."""


def stop(signum, frame):
    signal.alarm(0)
    raise Stopped()


def main(args):
    global ATTEMPT, START, POINT, STAGE
    START, ATTEMPT, POINT, STAGE = time.monotonic(), None, None, "configuration"
    os.umask(0o077)
    logging.disable(logging.CRITICAL)
    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGALRM, stop)
    signal.alarm(1200)
    mode, s3, bucket = "", None, None
    try:
        require(args in (["copy"], ["restore"], ["collect"]) or (len(args) == 2 and args[0] == "verify"), "Unknown mode")
        mode = args[0]
        ATTEMPT = {"job": mode, "attempt": uuid.uuid4().hex}
        if mode == "verify":
            require(re.fullmatch(r"[0-9]{10}-[a-f0-9]{32}", args[1]), "Invalid point")
            POINT = args[1]
        note("started")
        bucket, key = os.environ["RECOVERY_BUCKET"], os.environ["ARCHIVE_KEY_ARN"]
        require(os.environ["APP_STAGE"] == "development" and os.environ["AWS_REGION"] == REGION and
                re.fullmatch(r"arn:aws:kms:af-south-1:[0-9]{12}:key/[a-f0-9-]+", key), "Wrong environment")
        session = botocore.session.get_session()
        config = Config(ignore_configured_endpoint_urls=True, retries={"total_max_attempts": 3, "mode": "standard"},
                        connect_timeout=5, read_timeout=45)
        s3 = session.create_client("s3", region_name=REGION, config=config)
        kms = session.create_client("kms", region_name=REGION, config=config)
        stage("exclusive")
        with vault.exclusive(s3, bucket):
            try:
                stage("configuration")
                result = task(args, s3, kms, bucket, key, session, config)
            except Exception as exc:
                superseded = mode == "restore" and os.getenv("BACKUP_COPY_REQUEST") and STAGE == "read_archive" and (
                    not POINT or not POINT.endswith("-" + os.environ["BACKUP_COPY_REQUEST"]))
                if mode != "verify" and not superseded:
                    kind = "efficiency" if mode == "collect" else mode
                    publish(s3, bucket, kind, False, stage=STAGE, reason=failure_reason(exc))
                raise
        note("passed", result)
        print(json.dumps({"result": "passed", "job": mode, **{k: v for k, v in result.items()
                                                              if k not in {"run", "mirror_index"}}}))
        return 0
    except Stopped:
        if ATTEMPT:
            note("failed")
        print(json.dumps({"result": "interrupted", "stage": STAGE}))
        return 1
    except vault.Busy:
        note("busy")
        print('{"result":"busy"}')
        return 75
    except Exception:
        note("failed")
        print(json.dumps({"result": "failed", "stage": STAGE}))
        return 1
    finally:
        signal.alarm(0)


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
