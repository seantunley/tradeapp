"""Publish only aggregate dev evidence. Run as a host timer once each minute, outside the API container."""
from datetime import datetime, timedelta, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import time

import webcopy

ROOT = Path("/opt/ta")
SAST = timezone(timedelta(hours=2))
WEEK = 7 * 86400
ARCHIVE = r"cpt-dev-full-[0-9]{8}T[0-9]{6}-SAST[.]aes"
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
    except (OSError, UnicodeError):
        return "", 0  # silent-ok: an absent receipt cannot establish a successful copy


def drill(state, scope, now):
    """Only the independent operator's private receipt can attest to a kit or cold recovery test."""
    try:
        with open(state / (scope + "-drill"), "rb", opener=_open_receipt) as f:
            info = os.fstat(f.fileno())
            if (not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o077
                    or info.st_size > 1024):
                return False
            data = json.loads(f.read(1025))
        if (type(data) is not dict or data.get("scope") != scope or data.get("verified") is not True
                or type(data.get("at")) is not int or not 0 <= now - data["at"] < WEEK
                or not isinstance(data.get("archive"), str) or not re.fullmatch(ARCHIVE, data["archive"])):
            return False
        stamp = datetime.strptime(data["archive"], "cpt-dev-full-%Y%m%dT%H%M%S-SAST.aes").replace(tzinfo=SAST)
        return 0 <= data["at"] - stamp.timestamp() < 26 * 3600
    except (OSError, ValueError, RecursionError, OverflowError):
        return False  # silent-ok: a bad receipt proves nothing and must not interrupt other checks


def _open_receipt(path, flags):
    if not hasattr(os, "O_NOFOLLOW"):
        raise OSError("receipt checks require the Linux observer")
    return os.open(path, flags | os.O_NOFOLLOW | os.O_NONBLOCK)


def web_drill(state, now):
    """Only a tested export matching this live tree counts. Expire the receipt after seven days."""
    stamp, when = read(state / "web-drill")
    parts = stamp.splitlines()
    if (len(parts) != 2 or not 0 <= now - when < WEEK
            or not re.fullmatch(ARCHIVE, parts[0])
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


def relay_health():
    """Read both pinned leaves from the running link's read-only bind. Never export PEM data."""
    mount = run("docker", "inspect", "--format",
                'link{{range .Mounts}}{{if eq .Destination "/run/at"}}:{{.RW}}:{{.Source}}{{end}}{{end}}',
                "ta-dev-market-link")
    if mount == "link":  # direct route, no certificate directory
        return {}
    if not mount or not mount.startswith("link:false:/"):
        return {"relay_client": False, "relay_server": False}
    directory = Path(mount.split(":", 2)[2])
    return {"relay_" + role: run("openssl", "x509", "-noout", "-checkend", str(14 * 86400),
                                "-in", str(directory / filename)) is not None
            for role, filename in (("client", "client.pem"), ("server", "server.crt"))}


def report():
    state = ROOT / "state"
    a, _ = read(state / "nightly-aws")
    b, _ = read(state / "nightly-offsite")
    job, stamp = read(state / "nightly")
    restore, restored = read(state / "isolated-restore")
    latest, _ = read(ROOT / "logs/nightly")
    # A successful run includes the server-side checksum and byte-for-byte AWS and Neon readbacks.
    doc = dict(version=1, at=int(time.time()), last_failed=job.startswith("failed"),
               restore_failed=restore.startswith("failed"), matched=False)
    if (job == "verified" and a == b and re.fullmatch(ARCHIVE, a)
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
    for scope in ("kit", "railway"):
        doc[scope + "_verified"] = drill(state, scope, doc["at"])
    if restore == "verified":
        doc["restore"] = restored
    status = run("docker", "ps", "--format", "{{.Names}}")
    if status is not None:
        up = set(status.splitlines())
        doc.update(api="ta-api" in up, tunnel="ta-dev-tunnel" in up,
                   market={"ta-dev-market", "ta-dev-market-link"} <= up,
                   notifications="ta-dev-notifications" in up,
                   lago=set(WATCH[4:12]) <= up)
        if doc["market"]:
            doc.update(relay_health())
    for field, unit in (("gateway", "ta-gateway.service"), ("timer", "ta-cape-dev-backup.timer")):
        status = run("systemctl", "show", "--property=ActiveState", "--value", unit)
        if status:
            doc[field] = status == "active"
    return doc


def main():
    temp = DEST / ".health.new"
    temp.write_text(json.dumps(report(), separators=(",", ":")))
    os.chown(temp, 0, 10001)
    temp.chmod(0o640)
    temp.replace(DEST / "health.json")


if __name__ == "__main__":
    main()
