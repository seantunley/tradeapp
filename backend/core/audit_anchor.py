"""Independently retained audit heads (#641). Only seal numbers and digests leave the server.

The first object must come from a separately checked head. Never commission trust from an empty bucket.
Every version's key carries its anchor. An additional version or a delete marker cannot hide an older one.
"""
from __future__ import annotations

import logging
import os
import re
from datetime import datetime, timedelta, timezone

logging.getLogger("botocore").setLevel(logging.WARNING)


class Unconfirmed(RuntimeError):
    """A check failed. Messages are fixed, with no provider error, key or bucket name."""


def _settings():
    return (os.environ.get("AUDIT_ANCHOR_BUCKET", "").strip(), os.environ.get("AUDIT_ANCHOR_OWNER", "").strip(),
            os.environ.get("AUDIT_ANCHOR_REGION", "").strip(), os.environ.get("AUDIT_ANCHOR_TRACK", "").strip(),
            os.environ.get("AUDIT_ANCHOR_ACCESS_KEY_ID", "").strip(), os.environ.get("AUDIT_ANCHOR_SECRET_ACCESS_KEY", "").strip())


def configured() -> bool:
    return any(_settings())


def open_store():
    from botocore.config import Config
    from botocore.session import get_session

    values = _settings()
    bucket, owner, region, track, access, secret = values
    if (not all(values) or not re.fullmatch(r"[a-z0-9][a-z0-9-]{1,61}[a-z0-9]", bucket)
            or not re.fullmatch(r"[0-9]{12}", owner) or not re.fullmatch(r"[a-z]{2}(-[a-z]+)+-[0-9]+", region)
            or not re.fullmatch(r"[a-z0-9_-]{1,64}", track)):
        raise Unconfirmed("incomplete configuration")
    client = get_session().create_client(
        "s3", region_name=region, aws_access_key_id=access, aws_secret_access_key=secret,
        config=Config(signature_version="s3v4", ignore_configured_endpoint_urls=True, connect_timeout=4, read_timeout=8,
                      retries={"mode": "standard", "total_max_attempts": 2}))
    return Store(client, bucket, owner, track)


class Store:
    def __init__(self, client, bucket: str, owner: str, track: str):
        self.client = client
        self.target = {"Bucket": bucket, "ExpectedBucketOwner": owner}
        self.prefix = f"audit/{track}/"

    def _key(self, n: int, chain: str) -> str:
        if not 0 < n < 10**19 or not re.fullmatch("[a-f0-9]{64}", chain):
            raise Unconfirmed("invalid anchor")
        return f"{self.prefix}{n:019d}-{chain}.txt"

    def read(self) -> dict[int, str]:
        """Check the highest version's actual retention, then compare every listed head in one local pass."""
        anchors, versions = {}, {}
        pages = self.client.get_paginator("list_object_versions").paginate(**self.target, Prefix=self.prefix)
        for page_no, page in enumerate(pages):
            if page_no >= 32 or page.get("DeleteMarkers"):
                raise Unconfirmed("unexpected anchor history")
            for item in page.get("Versions", ()):
                key = item["Key"]
                match = re.fullmatch(r"([0-9]{19})-([a-f0-9]{64})\.txt", key.removeprefix(self.prefix))
                if not match or not item.get("IsLatest") or item.get("VersionId") in (None, "", "null"):
                    raise Unconfirmed("unexpected anchor version")
                n, chain = int(match[1]), match[2]
                if n in anchors or self._key(n, chain) != key:
                    raise Unconfirmed("conflicting anchor versions")
                anchors[n], versions[n] = chain, item["VersionId"]
        if not anchors:
            raise Unconfirmed("independently checked starting anchor required")
        newest = max(anchors)
        self._check_locked(newest, anchors[newest], versions[newest])
        return anchors

    def _check_locked(self, n: int, chain: str, version: str) -> None:
        obj = self.client.get_object(**self.target, Key=self._key(n, chain), VersionId=version)
        body = obj["Body"]
        try:
            if (obj.get("VersionId") != version or obj.get("ObjectLockMode") != "COMPLIANCE"
                    or not obj.get("ObjectLockRetainUntilDate")
                    or obj["ObjectLockRetainUntilDate"] <= datetime.now(timezone.utc) + timedelta(days=2)
                    or body.read(100) != f"{n}:{chain}".encode("ascii")):
                raise Unconfirmed("anchor or retention could not be confirmed")
        finally:
            body.close()

    def publish(self, previous: dict[int, str], head: dict) -> None:
        """Conditional append with the bucket's default retention. No permission to change retention."""
        n, chain = head["n"], head["chain"]
        if n == max(previous) and chain == previous[n]:
            return
        if n <= max(previous):
            raise Unconfirmed("head behind or inconsistent with stored anchor")
        try:
            self.client.put_object(**self.target, Key=self._key(n, chain), Body=f"{n}:{chain}".encode("ascii"),
                                   IfNoneMatch="*", ChecksumAlgorithm="SHA256")
        except self.client.exceptions.ClientError as exc:
            if exc.response["ResponseMetadata"]["HTTPStatusCode"] != 412:
                raise
            # Another replica may have stored this exact anchor. Require the same independent read-back.
        after = self.read()
        if after != {**previous, n: chain}:
            raise Unconfirmed("anchor history changed during publication")
