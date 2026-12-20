"""Trusted jobs only. No AWS request occurs while importing this file."""
import base64
from concurrent.futures import ThreadPoolExecutor
import json
import mimetypes
import os
import re
import subprocess
import sys
import time
from urllib.request import Request, urlopen

from bundle import LIMIT, RELEASE, collect, pack, recovery_for_site, require, sha, startup, verify

REGION = "af-south-1"
PREFIX = "releases/"
KEY = re.compile(r"releases/([0-9a-f]{40})-([0-9a-f]{64})\.zip")
KEEP = 30
MIME = {".js": "text/javascript", ".wasm": "application/wasm",
        ".webmanifest": "application/manifest+json", ".vtt": "text/vtt",
        ".wav": "audio/wav"}


def checksum(data):
    return base64.b64encode(bytes.fromhex(sha(data))).decode()


def inventory(s3, bucket):
    rows = []
    pages = s3.get_paginator("list_objects_v2").paginate(Bucket=bucket, Prefix=PREFIX)
    for page in pages:
        rows.extend((x["LastModified"], x["Key"]) for x in page.get("Contents", [])
                    if KEY.fullmatch(x["Key"]))
    return [key for _, key in sorted(rows, reverse=True)]


def select(keys, selection):
    if selection == "latest":
        require(keys, "No archived releases")
        return keys[0]
    require(RELEASE.fullmatch(selection) or re.fullmatch("[0-9a-f]{64}", selection),
            "Select latest, a full commit, or a release SHA-256")
    matches = [k for k in keys if selection in KEY.fullmatch(k).groups()]
    require(len(matches) == 1, "Missing or ambiguous revision. Use the release SHA-256.")
    return matches[0]


def readback(s3, bucket, key):
    rev, digest = KEY.fullmatch(key).groups()
    obj = s3.get_object(Bucket=bucket, Key=key, ChecksumMode="ENABLED")
    with obj["Body"] as stream:
        data = stream.read(2 * LIMIT + 1)
    return verify(data, rev, digest)


def archive(s3, bucket, revision, files):
    blob = pack(files, revision)
    key = f"{PREFIX}{revision}-{sha(blob)}.zip"
    if key not in inventory(s3, bucket):
        s3.put_object(Bucket=bucket, Key=key, Body=blob, ContentType="application/zip",
                      ChecksumSHA256=checksum(blob), IfNoneMatch="*")
    tree = readback(s3, bucket, key)
    keys = inventory(s3, bucket)
    require(key in keys[:KEEP], "Refusing to rotate for an obsolete or missing release")
    # Delete current names only. The vault retains prior versions for a grace period.
    for old in keys[KEEP:]:
        s3.delete_object(Bucket=bucket, Key=old)
    return key, tree


def stage(s3, bucket, digest, tree):
    def upload(path):
        body = tree[path]
        ext = os.path.splitext(path)[1]
        mime = MIME.get(ext) or mimetypes.guess_type(path)[0] or "application/octet-stream"
        key = f"site/{digest}/{path}"
        immutable = path.startswith("_expo/static/")
        response = s3.put_object(Bucket=bucket, Key=key, Body=body, ContentType=mime,
                                 CacheControl="public,max-age=31536000,immutable" if immutable else "no-cache",
                                 ChecksumSHA256=checksum(body))
        require(response.get("ChecksumSHA256") == checksum(body), "Staging checksum failed")
    with ThreadPoolExecutor(max_workers=6) as pool:
        list(pool.map(upload, tree))


def fetch(url, origin=None):
    headers = {"Origin": origin} if origin else {}
    with urlopen(Request(url, headers=headers), timeout=12) as r:
        require(r.status == 200 and r.geturl() == url, "Unexpected status or redirect")
        return r.read(25 * 1024 * 1024 + 1), r.headers


def check_api(site):
    body, _ = fetch(site + "/api/app-config")
    data = json.loads(body)
    require(isinstance(data, dict) and all(isinstance(data.get(field), str) and data[field]
                                          for field in ("latest_version", "min_app_version")),
            "Invalid recovery API configuration")


def smoke(site, tree):
    paths = ["login", "sw.js", "manifest.webmanifest", "zxing_reader.wasm", *startup(tree).values()]
    # Prefer the smallest renamed detail script. Some exports have only a fallback.
    routes = [p for p in tree if re.fullmatch(r"_expo/static/js/web/route-(?:id|not-found)-[a-f0-9]{32}\.js", p)]
    if routes:
        paths.append(min(routes, key=lambda p: ("route-not-found-" in p, len(tree[p]), p)))
    for path in paths:
        body, headers = fetch(site + "/" + path)
        require(body == tree["index.html" if path == "login" else path], "Recovery content mismatch")
        csp = headers.get("Content-Security-Policy", "")
        require(headers.get("X-Content-Type-Options") == "nosniff"
                and re.search(r"(?:^|;\s*)connect-src\s+'self'(?:[\s;]|$)", csp), "Missing recovery protections")


def activate(kvs, arn, digest, probe):
    # Only this distribution reads this key. Compare-and-swap protects other restores.
    info = kvs.describe_key_value_store(KvsARN=arn)
    try:
        prior = kvs.get_key(KvsARN=arn, Key="active")["Value"]
    except kvs.exceptions.ResourceNotFoundException:
        require(info["ItemCount"] == 0, "Unexpected recovery store")
        prior = ""
    require(not prior or re.fullmatch("[0-9a-f]{64}", prior), "Invalid prior release")
    updated = kvs.put_key(KvsARN=arn, Key="active", Value=digest, IfMatch=info["ETag"])
    try:
        for attempt in range(10):
            try:
                probe()
                return
            except Exception:
                if attempt == 9:
                    raise
                time.sleep(4)
    except Exception:
        args = dict(KvsARN=arn, Key="active", IfMatch=updated["ETag"])
        if prior:
            kvs.put_key(**args, Value=prior)
        else:
            kvs.delete_key(**args)
        raise


def require_main_tip(revision):
    # Main CI runs are serialized, but an operator can retry an old run after a newer one.
    # Check before writing even a started receipt, so a retry cannot mask a newer result.
    require(RELEASE.fullmatch(revision), "Invalid archive revision")
    ref = "refs/heads/main"
    # The repository is private (owner, 17 Dec 2026): the job's own token, through git's environment config so it is
    # never on a command line.
    token = os.environ.get("GITHUB_TOKEN", "")
    auth = {"GIT_CONFIG_COUNT": "1", "GIT_CONFIG_KEY_0": "http.https://github.com/.extraheader",
            "GIT_CONFIG_VALUE_0": "AUTHORIZATION: basic " + base64.b64encode(f"x-access-token:{token}".encode()).decode()
            } if token else {}
    line = subprocess.check_output(
        ["git", "ls-remote", "--exit-code", "https://github.com/seantunley/tradeapp.git", ref],
        text=True, timeout=30, env={**os.environ, "GIT_TERMINAL_PROMPT": "0", **auth})
    require(line.split() == [revision, ref], "Archive revision is no longer the tip of main")


def run(action, s3, bucket, session):
    require(action in ("archive", "verify", "deploy"), "Unknown operation")
    if action == "archive":
        require_main_tip(os.environ["GITHUB_SHA"])
    report = {"version": 1, "action": action, "status": "started", "at": int(time.time())}

    def record(state):
        report.update(status=state, at=int(time.time()))
        raw = json.dumps(report).encode()
        s3.put_object(Bucket=bucket, Key="reports/" + action + ".json", Body=raw,
                      ContentType="application/json", ChecksumSHA256=checksum(raw))

    record("started")
    try:
        if action == "archive":
            key, tree = archive(s3, bucket, os.environ["GITHUB_SHA"], collect("mobile/dist"))
        else:
            key = select(inventory(s3, bucket), os.environ.get("RELEASE", "latest"))
            tree = readback(s3, bucket, key)
        revision, digest = KEY.fullmatch(key).groups()
        report.update(commit=revision, digest=digest, files=len(tree), count=len(inventory(s3, bucket)))
        print("Verified", revision, digest, len(tree), "recovery assets")
        if action == "deploy":
            host = os.environ["WEB_HOST"]
            require(re.fullmatch(r"d[a-z0-9]+\.cloudfront\.net", host), "Invalid distribution")
            site = "https://" + host
            check_api(site)
            tree = recovery_for_site(tree, site)
            # The archive digest still selects the original release. The served variant gets its own
            # immutable prefix, including when rolling back to an archived release from before this route.
            site_digest = sha(json.dumps({name: sha(body) for name, body in tree.items()}, sort_keys=True).encode())
            stage(s3, os.environ["WEB_SITE_BUCKET"], site_digest, tree)
            kvs = session.create_client("cloudfront-keyvaluestore", region_name="us-east-1")
            activate(kvs, os.environ["WEB_KVS_ARN"], site_digest, lambda: smoke(site, tree))
            print("Isolated recovery frontend", site)
        record("passed")
    except Exception:
        record("failed")
        raise


if __name__ == "__main__":
    import botocore.session
    session = botocore.session.get_session()
    run(sys.argv[1], session.create_client("s3", region_name=REGION), os.environ["WEB_ARCHIVE_BUCKET"], session)
