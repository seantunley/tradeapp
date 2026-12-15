"""Development audit checkpoints (#641). Synchronous, used only on the verifier's
background thread. The database, media credentials and signing keys never enter R2.

The operator pins the SHA-256 of the ordered seed files outside the database.
Each locked generation repeats the complete history. Keep every seed and
generation present even after its lock expires. A missing object leaves
verification incomplete and the application cannot rebuild it.
The next key commits to its predecessor,
giving concurrent writers the same conditional PUT target. No mutable pointer.
"""
from __future__ import annotations

from contextlib import closing, contextmanager
from datetime import datetime
import hashlib
import logging
import os
import re
import time

from botocore.exceptions import ClientError

from core.audit_anchor import Unconfirmed

PREFIX = "development/v1/"
CANARY = PREFIX + "retention-test.txt"
RECORD = re.compile(rb"([1-9][0-9]{0,18}):([a-f0-9]{64})\n")
SEED = re.compile(r"([1-9][0-9]{0,18})\.txt")
GENERATION = re.compile(r"history/([0-9]{5})-([a-f0-9]{64})\.txt")
MAX_ROWS = 32000
MAX_SEEDS = 16
MAX_BYTES = MAX_ROWS * 85


def _settings() -> tuple[str, str, str, str, str]:
    return (os.environ.get("AUDIT_R2_ACCOUNT_ID", "").strip(),
            os.environ.get("AUDIT_R2_BUCKET", "").strip(),
            os.environ.get("AUDIT_R2_ACCESS_KEY_ID", "").strip(),
            os.environ.get("AUDIT_R2_SECRET_ACCESS_KEY", "").strip(),
            os.environ.get("AUDIT_R2_SEED_SHA256", "").strip())


def configured() -> bool:
    return any(_settings())


def _require(ok):
    if not ok:
        raise Unconfirmed("R2 checkpoint evidence or configuration unconfirmed")


def _client(account, key, secret):
    import botocore.session
    from botocore.config import Config
    logging.getLogger("botocore").setLevel(logging.WARNING)
    return botocore.session.get_session().create_client(
        "s3", region_name="auto", endpoint_url=f"https://{account}.eu.r2.cloudflarestorage.com",
        aws_access_key_id=key, aws_secret_access_key=secret,
        config=Config(signature_version="s3v4", connect_timeout=3, read_timeout=5,
                      retries={"total_max_attempts": 2, "mode": "standard"},
                      s3={"addressing_style": "path"}, request_checksum_calculation="when_required",
                      response_checksum_validation="when_required"))


def _key(index: int, previous: str) -> str:
    return f"{PREFIX}history/{index:05d}-{previous}.txt"


class R2History:
    def __init__(self):
        self._next = None
        self.uploads = []

    @contextmanager
    def _open(self):
        account, bucket, key, secret, pin = _settings()
        _require(os.environ.get("APP_STAGE", "").strip().lower() == "development"
                 and os.environ.get("RAILWAY_ENVIRONMENT_NAME", "development") == "development")
        _require(re.fullmatch("[a-f0-9]{32}", account) and re.fullmatch("[a-f0-9]{64}", pin))
        _require(re.fullmatch(r"[a-z0-9][a-z0-9-]{1,61}[a-z0-9]", bucket)
                 and bucket != os.environ.get("R2_BUCKET", "").strip())
        _require(key and secret and key != os.environ.get("R2_ACCESS_KEY_ID", "").strip()
                 and secret != os.environ.get("R2_SECRET_ACCESS_KEY", "").strip())
        with closing(_client(account, key, secret)) as client:
            yield client, bucket, pin

    @staticmethod
    def _list(client, bucket, deadline):
        seeds, generations, tokens, keys = {}, {}, set(), set()
        page = {}
        while True:
            _require(time.monotonic() < deadline)
            result = client.list_objects_v2(Bucket=bucket, Prefix=PREFIX, MaxKeys=1000, **page)
            rows = result.get("Contents", [])
            _require(result.get("KeyCount") == len(rows) and not result.get("CommonPrefixes"))
            for item in rows:
                key = item["Key"]
                _require(key.startswith(PREFIX) and key not in keys)
                keys.add(key)
                if key == CANARY:
                    continue
                _require(len(seeds) + len(generations) < MAX_ROWS)
                name = key[len(PREFIX):]
                if match := SEED.fullmatch(name):
                    _require(len(seeds) < MAX_SEEDS and 0 < item["Size"] <= 85)
                    seeds[int(match[1])] = key
                else:
                    match = GENERATION.fullmatch(name)
                    _require(match and int(match[1]) not in generations and 0 < item["Size"] <= MAX_BYTES)
                    generations[int(match[1])] = (key, item.get("LastModified"))
            if result.get("IsTruncated") is False:
                _require(not result.get("NextContinuationToken"))
                break
            token = result.get("NextContinuationToken")
            _require(result.get("IsTruncated") is True and rows and token and token not in tokens and len(tokens) < 64)
            tokens.add(token)
            page = {"ContinuationToken": token}
        _require(seeds and len(seeds) + len(generations) <= MAX_ROWS
                 and sorted(generations) == list(range(1, len(generations) + 1)))
        return seeds, generations

    @staticmethod
    def _read(client, bucket, key, bound, prove_lock, deadline):
        _require(time.monotonic() < deadline)
        response = client.get_object(Bucket=bucket, Key=key)
        with closing(response["Body"]) as stream:
            _require(0 < response["ContentLength"] <= bound)
            data = stream.read(bound + 1)
            _require(len(data) == response["ContentLength"])
        if prove_lock:
            # Cloudflare checks the bucket lock BEFORE preconditions. An impossible
            # ETag makes this a non-mutating check even if the lock was removed.
            # Never accept a generic conflict, permission denial or HTTP 412.
            tag = '"' + '0' * 32 + '"'
            _require(response["ETag"] != tag and time.monotonic() < deadline)
            try:
                client.put_object(Bucket=bucket, Key=key, Body=data, IfMatch=tag)
            except ClientError as exc:
                _require(exc.response.get("ResponseMetadata", {}).get("HTTPStatusCode") == 409
                         and exc.response.get("Error", {}).get("Code") == "ObjectLockedByBucketPolicy")
            else:
                raise Unconfirmed("missing retention protection")
        return data

    def read_retained(self):
        self._next = None
        self.uploads = []
        deadline = time.monotonic() + 45
        with self._open() as (client, bucket, pin):
            seeds, generations = self._list(client, bucket, deadline)
            root = bytearray()
            for n, key in sorted(seeds.items()):
                data = self._read(client, bucket, key, 85, not generations, deadline)
                match = RECORD.fullmatch(data)
                _require(match and int(match[1]) == n)
                root.extend(data)
            _require(hashlib.sha256(root).hexdigest() == pin)
            latest = len(generations)
            history = self._read(client, bucket, generations[latest][0], MAX_BYTES, True, deadline) if latest else bytes(root)
            _require(history.startswith(root))
            lines = history.splitlines(keepends=True)
            _require(len(lines) == len(seeds) + latest)
            fingerprint = hashlib.sha256()
            anchors = []
            for i, line in enumerate(lines):
                match = RECORD.fullmatch(line)
                _require(match and (not anchors or int(match[1]) > anchors[-1][0]))
                if i >= len(seeds):
                    index = i - len(seeds) + 1
                    _require(generations[index][0] == _key(index, fingerprint.hexdigest()))
                fingerprint.update(line)
                anchors.append((int(match[1]), match[2].decode("ascii")))
            # Optional display metadata from the existing listing. It never proves
            # retention or changes the comparison. Seed files are not automatic uploads.
            for index in range(latest, max(0, latest - 5), -1):
                stamp = generations[index][1]
                at = stamp.isoformat() if isinstance(stamp, datetime) and stamp.tzinfo is not None else None
                self.uploads.append({"seal": anchors[len(seeds) + index - 1][0], "at": at})
            self._next = (bucket, pin, _key(latest + 1, fingerprint.hexdigest()), history, anchors[-1][0], len(lines))
            return anchors

    def append_once(self, number, digest):
        _require(self._next is not None)
        destination, trusted, key, history, last, count = self._next
        self._next = None
        line = f"{number}:{digest}\n".encode("ascii")
        _require(RECORD.fullmatch(line) and last < number and count < MAX_ROWS)
        with self._open() as (client, bucket, pin):
            _require(bucket == destination and pin == trusted)
            client.put_object(Bucket=bucket, Key=key, Body=history + line, IfNoneMatch="*")
