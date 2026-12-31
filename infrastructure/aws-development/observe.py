"""Publish only aggregate dev evidence. Run as a host timer once each minute, outside the API container."""
import json
import os
from pathlib import Path
import re
import subprocess
import time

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
