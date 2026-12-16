"""Mark every restorable version before reclaiming any shared data. Caller holds the recovery mutex."""
import json
import time

import incremental
import vault
from database import require

MIN_AGE = 48 * 3600


def _versions(s3, bucket, prefix):
    # A delete marker hides a version from ordinary LIST without removing the
    # ability to recover it. Honor noncurrent versions until lifecycle removes them.
    seen = set()
    for item in vault.listing(s3, bucket, prefix, versions=True):
        run = item["Key"][len(prefix):]
        require(vault.RUN.fullmatch(run) and (run, item["VersionId"]) not in seen, "Invalid point listing")
        seen.add((run, item["VersionId"]))
        yield run, item


def _plan(pool, protected, now):
    require(protected and protected.issubset(pool), "Incomplete content pool")
    return [obj for address, obj in pool.items() if address not in protected
            and now - obj["LastModified"].timestamp() >= MIN_AGE]


def collect(s3, kms, bucket, key, *, apply=False):
    now = int(time.time())
    require(s3.get_bucket_versioning(Bucket=bucket).get("Status") == "Enabled", "Bucket versioning required")
    proof = json.loads(vault.read(s3, bucket, "state/verified.json", 4096))
    latest = proof["run"]
    require(proof["ok"] is True and proof["kind"] == "verified" and proof["layout"] == 2 and proof["version"] == 1
            and vault.RUN.fullmatch(latest) and 0 <= now - int(latest[:10]) < 26 * 3600,
            "Fresh restore proof required")
    opener = vault.Opener(kms, key, bucket)
    sizes, live, protected, standby = {}, set(), set(), set()
    current, memberships = set(), {}
    logical = metadata = mirror_indexes = 0
    for run, item in _versions(s3, bucket, "points/"):
        point, stored = incremental.load(s3, bucket, opener, run, VersionId=item["VersionId"])
        require(stored == item["Size"], "Point listing changed")
        expected = vault.digest(incremental.membership(point)[0])
        require(memberships.setdefault(run, expected) == expected, "Conflicting recovery point versions")
        if item["IsLatest"]:
            metadata += stored
            current.add(run)
        for address, size in incremental.references(point):
            require(sizes.setdefault(address, size) == size, "Conflicting block lengths")
            protected.add(address)
            if item["IsLatest"]:
                logical += size
                live.add(address)
    require(latest in current, "No live verified point")
    found = False
    for run, item in _versions(s3, bucket, "standby-sets/"):
        raw = vault.read(s3, bucket, item["Key"], vault.MAX_INDEX, VersionId=item["VersionId"])
        require(memberships.get(run) == vault.digest(raw), "Unmatched standby membership")
        doc = json.loads(raw)
        require(len(raw) == item["Size"] and doc["run"] == run and doc["version"] == 2 and isinstance(doc["files"], dict)
                and doc["files"] and all(vault.HASH.fullmatch(k) and vault.HASH.fullmatch(v)
                                         for k, v in doc["files"].items()), "Invalid standby set")
        if item["IsLatest"]:
            mirror_indexes += len(raw)
            if run == latest:
                require(vault.digest(raw) == proof["mirror_index"] and len(doc["files"]) == proof["mirrored"],
                        "Incorrect current mirror")
                found = True
        standby.update(doc["files"].values())
    require(found, "Missing active mirror")
    pool = vault.pool(s3, bucket, "chunks/")
    mirror = vault.pool(s3, bucket, "standby-objects/")
    candidates = _plan(pool, protected, now) + _plan(mirror, standby, now)
    # Finish checking both graphs before the first deletion. Only create a
    # versioned delete marker, never permanently remove a specific version.
    require(all(obj.get("ETag") for obj in candidates), "Unconditional delete refused")
    if apply:
        for obj in candidates:
            s3.delete_object(Bucket=bucket, Key=obj["Key"], IfMatch=obj["ETag"])
    reclaimed = sum(obj["Size"] for obj in candidates) if apply else 0
    return dict(run=latest, points=len(current), logical_bytes=logical,
                unique_bytes=sum(sizes[h] for h in live),
                physical_bytes=metadata + sum(pool[h]["Size"] for h in live),
                mirror_bytes=mirror_indexes + sum(obj["Size"] for obj in mirror.values()),
                candidates=len(candidates), marked_bytes=reclaimed, applied=apply)
