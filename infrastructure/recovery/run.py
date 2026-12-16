"""One-shot jobs. No API startup, secrets, file names or provider errors in task logs."""
import base64
import hashlib
import json
import logging
import os
import re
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
from core import media_refs, recovery_check
from database import require

REGION = "af-south-1"
MIME = {"image/jpeg", "image/png", "image/webp", "application/pdf"}
STAGE = "configuration"


def stage(name):
    global STAGE
    STAGE = name
    print(json.dumps({"stage": name}), flush=True)


def inventory(client, bucket):
    result = {}
    total = 0
    for page in client.get_paginator("list_objects_v2").paginate(Bucket=bucket):
        for item in page.get("Contents", []):
            name = item["Key"]
            total += item["Size"]
            require(archive.acceptable("objects/" + name) and name not in result and len(result) < archive.MAX_FILES
                    and 0 < item["Size"] <= recovery_check.MAX_FILE and total <= archive.LIMIT // 2, "Invalid inventory")
            result[name] = (item["Size"], item["ETag"])
    require(result, "Empty inventory")
    return result


def download(client, bucket, folder):
    initial = inventory(client, bucket)

    def fetch(name):
        size, etag = initial[name]
        item = client.get_object(Bucket=bucket, Key=name, IfMatch=etag)
        with closing(item["Body"]) as body:
            data = body.read(size + 1)
        require(len(data) == size and (name.startswith("brand-assets/") or data.startswith(b"fe1:")), "Invalid media")
        path = folder / "objects" / name
        path.parent.mkdir(exist_ok=True, parents=True)
        with path.open("xb") as out:
            out.write(data)
        mime = item.get("ContentType")
        return name, [hashlib.sha256(data).hexdigest(), mime if mime in MIME else "application/octet-stream"]

    with ThreadPoolExecutor(max_workers=4) as workers:
        data = dict(workers.map(fetch, initial))
    require(initial == inventory(client, bucket), "R2 changed during transfer")
    return data


def publish(s3, bucket, kind, ok, **fields):
    body = {"version": 1, "kind": kind, "ok": ok, "at": int(time.time()), **fields}
    s3.put_object(Bucket=bucket, Key="state/" + kind + ".json", Body=json.dumps(body).encode(),
                  ServerSideEncryption="AES256", ContentType="application/json", CacheControl="no-store")


def counts(manifest, mirrored=0):
    tables = manifest["database"]["tables"]
    return {"run": manifest["run"], "tables": len(tables), "rows": sum(x[0] for x in tables.values()),
            "objects": len(manifest["objects"]), "mirrored": mirrored}


def copy(root, folder, s3, kms, bucket, key, r2, source_bucket, params):
    run = str(int(time.time())) + "-" + uuid.uuid4().hex
    stage("database_snapshot")
    before = database.dump(params, folder)
    stage("media_snapshot")
    files = download(r2, source_bucket, folder)
    manifest = {"version": 1, "run": run, "database": before, "objects": files,
                "dump": archive.sha(folder / "database.dump")}
    (folder / "manifest.json").write_text(json.dumps(manifest, sort_keys=True), encoding="utf-8")
    stage("encryption")
    encrypted = archive.pack(root, folder, kms, key, bucket, run)
    stage("upload")
    checksum = base64.b64encode(bytes.fromhex(archive.sha(encrypted))).decode()
    with encrypted.open("rb") as stream:
        result = s3.put_object(Bucket=bucket, Key="archives/" + run, Body=stream, ChecksumSHA256=checksum,
                               IfNoneMatch="*", ServerSideEncryption="AES256")
    require(result.get("ChecksumSHA256") == checksum and result.get("VersionId") not in (None, "null"),
            "No confirmed versioned upload")
    report = counts(manifest)
    publish(s3, bucket, "copy", True, **report)
    return report


def mirror(folder, manifest, s3, bucket, keys):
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
    run = historical or latest(s3, bucket)
    archive.context(bucket, run)
    if not historical:
        require(0 <= time.time() - int(run[:10]) < 26 * 3600, "Stale recovery point")
    response = s3.get_object(Bucket=bucket, Key="archives/" + run, ChecksumMode="ENABLED")
    stage("authenticate_archive")
    manifest = archive.unpack(root, folder, kms, key, bucket, run, response)
    stage("restore_and_reconcile")
    database.verify(folder, manifest["database"], keys)
    if historical:
        return counts(manifest)  # a manual drill can never replace a live pointer
    stage("mirror")
    report = counts(manifest, mirror(folder, manifest, s3, bucket, keys))
    require(report["mirrored"] > 0 and run == latest(s3, bucket), "Superseded copy or missing mirror")
    stage("publish_verified_point")
    publish(s3, bucket, "verified", True, **report)
    publish(s3, bucket, "restore", True, **report)
    return report


def main(args):
    os.umask(0o077)
    logging.disable(logging.CRITICAL)
    signal.alarm(1200)
    mode, s3, bucket = "", None, None
    try:
        require(args in (["copy"], ["restore"]) or (len(args) == 2 and args[0] == "verify"), "Unknown mode")
        mode = args[0]
        bucket, key = os.environ["RECOVERY_BUCKET"], os.environ["ARCHIVE_KEY_ARN"]
        require(os.environ["APP_STAGE"] == "development" and os.environ["AWS_REGION"] == REGION and
                re.fullmatch(r"arn:aws:kms:af-south-1:[0-9]{12}:key/[a-f0-9-]+", key), "Wrong environment")
        session = botocore.session.get_session()
        config = Config(ignore_configured_endpoint_urls=True, retries={"total_max_attempts": 3, "mode": "standard"},
                        connect_timeout=5, read_timeout=45)
        s3 = session.create_client("s3", region_name=REGION, config=config)
        kms = session.create_client("kms", region_name=REGION, config=config)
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
                result = copy(root, folder, s3, kms, bucket, key, r2, os.environ["R2_BUCKET"],
                              database.source(os.environ["BACKUP_DATABASE_URL"]))
            else:
                result = restore(root, folder, s3, kms, bucket, key, recovery_check._keyring(),
                                 args[1] if mode == "verify" else None)
        print(json.dumps({"result": "passed", "job": mode, **{k: v for k, v in result.items() if k != "run"}}))
        return 0
    except Exception:
        if s3 is not None and mode in {"copy", "restore"}:
            try:
                publish(s3, bucket, mode, False, stage=STAGE)
            except Exception:
                print('{"evidence":"unavailable"}')
        print(json.dumps({"result": "failed", "stage": STAGE}))
        return 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
