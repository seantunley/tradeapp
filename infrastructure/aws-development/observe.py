"""Publish only aggregate dev evidence. Run as a host timer once each minute, outside the API container."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import time

import webcopy

ROOT = Path("/opt/ta")
DEST = ROOT / "private/dev-rules"
WATCH = ("ta-api", "ta-dev-tunnel", "ta-dev-market", "ta-dev-notifications", "lago-db",
         "lago-redis", "lago-api", "lago-clock", "lago-worker", "lago-front", "ta-hook-relay",
         "ta-hook-destination", "ta-private-link", "ta-dev-market-link")


def run(*args):
    try:
        return subprocess.check_output(args, stderr=subprocess.DEVNULL, timeout=6, text=True).strip()
    except (OSError, subprocess.SubprocessError):
        return None  # silent-ok: omit the measurement on failure


def read(p):
    try:
        with p.open() as f:
            return f.read(8192).strip(), int(os.fstat(f.fileno()).st_mtime)
    except OSError:
        return "", 0  # silent-ok: an absent receipt cannot establish a successful copy


def web_drill(state, now):
    """Only a tested export matching this live tree counts. Expire the receipt after seven days."""
    stamp, when = read(state / "web-drill")
    parts = stamp.splitlines()
    if (len(parts) != 2 or not 0 <= now - when < 7 * 86400
            or not re.fullmatch(r"cpt-dev-full-[0-9]{8}T[0-9]{6}-SAST[.]aes", parts[0])
            or not re.fullmatch(r"[0-9a-f]{64}", parts[1])):
        return False
    try:
        return hashlib.sha256(webcopy.manifest(webcopy.LIVE).encode()).hexdigest() == parts[1]
    except (OSError, ValueError):
        return False  # silent-ok: an inaccessible or invalid export cannot be verified


def preserve_receipt(doc, state, job, stamp):
    """A short active copy still has the last completed readback, with its original age."""
    path = state / "last-matching-copy"
    if doc.get("matched"):
        receipt = {k: doc[k] for k in ("copy", "media", "bytes")}
        encoded = json.dumps(receipt, sort_keys=True)
        if read(path)[0] != encoded:
            temp = path.with_suffix(".new")
            temp.write_text(encoded)
            temp.chmod(0o600)
            temp.replace(path)
    elif job in {"databases", "media", "encrypting", "aws", "offsite"} and 0 <= doc["at"] - stamp <= 1800:
        try:
            saved = json.loads(read(path)[0])
        except (ValueError, RecursionError):
            return  # silent-ok: no previous matching copy
        if (isinstance(saved, dict) and all(type(saved.get(k)) is int and saved[k] > 0
                                           for k in ("copy", "media", "bytes"))
                and saved["copy"] < stamp):
            doc.update(copy=saved["copy"], media=saved["media"], bytes=saved["bytes"],
                       matched=True, db_backup=True, ops_backup=True)


def report():
    state = ROOT / "state"
    a, _ = read(state / "nightly-aws")
    b, _ = read(state / "nightly-offsite")
    job, stamp = read(state / "nightly")
    drill, restored = read(state / "isolated-restore")
    latest, _ = read(ROOT / "logs/nightly")
    # A successful run includes the server-side checksum and byte-for-byte AWS and Neon readbacks.
    doc = dict(version=1, at=int(time.time()), last_failed=job.startswith("failed"),
               restore_failed=drill.startswith("failed"), matched=False)
    if (job == "verified" and a == b and re.fullmatch(r"cpt-dev-full-[0-9]{8}T[0-9]{6}-SAST[.]aes", a)
            and "AWS readback verified" in latest and "app dump verified" in latest and "ops dump verified" in latest):
        length = re.findall(r"encrypted archive verified (\d+)", latest)
        offsite = re.findall(r"Neon readback correct (\d+)", latest)
        files = re.findall(r"sealed objects (\d+)", latest)
        if length and offsite and length[-1] == offsite[-1] and files and int(length[-1]) > 0:
            doc.update(copy=stamp, matched=True, media=int(files[-1]), bytes=int(length[-1]),
                       db_backup=True, ops_backup=True)
    # The hardened service can only write in its aggregate evidence directory.
    try:
        preserve_receipt(doc, DEST, job, stamp)
    except OSError:
        pass  # silent-ok: a cache failure may not suppress fresh observations
    doc["web_verified"] = web_drill(state, doc["at"])
    if drill == "verified":
        doc["restore"] = restored
    status = run("docker", "ps", "--format", "{{.Names}}")
    if status is not None:
        up = set(status.splitlines())
        doc.update(api="ta-api" in up, tunnel="ta-dev-tunnel" in up,
                   market={"ta-dev-market", "ta-dev-market-link"} <= up,
                   notifications="ta-dev-notifications" in up,
                   lago=set(WATCH[4:12]) <= up)
    for field, unit in (("gateway", "ta-gateway.service"), ("timer", "ta-cape-dev-backup.timer")):
        doc[field] = run("systemctl", "is-active", unit) == "active"
    return doc


def main():
    temp = DEST / ".health.new"
    temp.write_text(json.dumps(report(), separators=(",", ":")))
    os.chown(temp, 0, 10001)
    temp.chmod(0o640)
    temp.replace(DEST / "health.json")


if __name__ == "__main__":
    main()
