"""Small S3 operations and independently decryptable, content-addressed v2 envelopes."""
import base64
import hashlib
import json
import os
import re
import threading
import zlib
from contextlib import closing, contextmanager

from botocore.exceptions import ClientError
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

import archive
from database import require

HASH = re.compile(r"[0-9a-f]{64}")
RUN = re.compile(r"[0-9]{10}-[0-9a-f]{32}")
MAX_INDEX = 32 * archive.CHUNK
OVERHEAD = 8192
MAGIC = b"TADUP02\n"
LOCK = "locks/recovery-v2"


def digest(data):
    return hashlib.sha256(data).hexdigest()


def encode(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()


def read(s3, bucket, path, limit, **options):
    result = s3.get_object(Bucket=bucket, Key=path, ChecksumMode="ENABLED", **options)
    with closing(result["Body"]) as body:
        require(0 < result["ContentLength"] <= limit, "Size outside recovery bounds")
        data = body.read(limit + 1)
    require(len(data) == result["ContentLength"], "Incomplete object")
    return data


def put(s3, bucket, path, data, *, replace=False, mime="application/octet-stream"):
    checksum = base64.b64encode(hashlib.sha256(data).digest()).decode()
    result = s3.put_object(Bucket=bucket, Key=path, Body=data, ServerSideEncryption="AES256",
                           ContentType=mime, ChecksumSHA256=checksum, CacheControl="no-store",
                           **({} if replace else {"IfNoneMatch": "*"}))
    require(result.get("VersionId") not in (None, "", "null") and result.get("ChecksumSHA256") == checksum,
            "Versioned write was not acknowledged")
    return result["ETag"]


class Busy(Exception):
    pass


@contextmanager
def exclusive(s3, bucket):
    """All writers, restore exercises and collectors share the same conditional mutex.

    No process may force a takeover. A dead worker's lock ages out under a separate
    one-day lifecycle rule, well beyond the task's hard twenty-minute process limit.
    """
    try:
        tag = put(s3, bucket, LOCK, os.urandom(32))
    except ClientError as exc:
        if exc.response["ResponseMetadata"]["HTTPStatusCode"] in (409, 412):
            raise Busy() from None
        raise
    try:
        yield
    finally:
        s3.delete_object(Bucket=bucket, Key=LOCK, IfMatch=tag)


def listing(s3, bucket, prefix, *, versions=False):
    operation = "list_object_versions" if versions else "list_objects_v2"
    more = True
    for page in s3.get_paginator(operation).paginate(Bucket=bucket, Prefix=prefix):
        require(more and type(page.get("IsTruncated")) is bool, "Invalid listing page")
        more = page["IsTruncated"]
        for item in page.get("Versions" if versions else "Contents", []):
            require(item["Key"].startswith(prefix), "Out of scope listing")
            if versions:
                require(item["VersionId"] not in (None, "null", "") and type(item["IsLatest"]) is bool,
                        "Unversioned recovery point")
            yield item
    require(not more, "Incomplete listing")


def pool(s3, bucket, prefix):
    seen = {}
    for obj in listing(s3, bucket, prefix):
        address = obj["Key"][len(prefix):]
        require(HASH.fullmatch(address) and address not in seen and obj["Size"] > 0, "Unexpected pool entry")
        seen[address] = obj
    return seen


def context(bucket, run, part):
    return {**archive.context(bucket, run), "part": part}


class Sealer:
    """A random data key per capture and purpose, independent nonces for each block.

    Each block carries its own wrapped key and original key context. It needs no
    earlier manifest, no deterministic encryption and no writer decryption grant.
    """

    def __init__(self, kms, key, bucket, run, part):
        self.ctx = context(bucket, run, part)
        generated = kms.generate_data_key(KeyId=key, KeySpec="AES_256", EncryptionContext=self.ctx)
        self.cipher = AESGCM(generated["Plaintext"])
        wrapped = generated["CiphertextBlob"]
        self.header = MAGIC + run.encode() + len(wrapped).to_bytes(2, "big") + wrapped

    def seal(self, path, data, *, compress=False):
        payload = zlib.compress(data, 3) if compress else data
        compressed = len(payload) < len(data)
        iv = os.urandom(12)
        header = self.header + bytes([int(compressed)]) + iv
        aad = header + encode([self.ctx, path])
        return header + self.cipher.encrypt(iv, payload if compressed else data, aad)


class Opener:
    def __init__(self, kms, key, bucket):
        self.kms, self.key, self.bucket = kms, key, bucket
        self.cache = {}
        self.lock = threading.Lock()

    def open(self, part, path, data, maximum):
        require(data.startswith(MAGIC) and 84 < len(data) <= maximum + OVERHEAD, "Unknown envelope")
        run = data[8:51].decode("ascii")
        ctx = context(self.bucket, run, part)
        if part == "manifest":
            require(path == "points/" + run, "Wrong recovery point")
        length = int.from_bytes(data[51:53], "big")
        end = 53 + length
        require(0 < length <= 6144 and end + 29 <= len(data) and data[end] in (0, 1), "Invalid key envelope")
        wrapped = data[53:end]
        with self.lock:
            cache_key = (part, run, wrapped)
            if cache_key not in self.cache:
                key = self.kms.decrypt(KeyId=self.key, CiphertextBlob=wrapped, EncryptionContext=ctx)
                if len(self.cache) >= 128:
                    self.cache.clear()
                self.cache[cache_key] = AESGCM(key["Plaintext"])
            cipher = self.cache[cache_key]
        header = data[:end + 13]
        value = cipher.decrypt(header[-12:], data[len(header):], header + encode([ctx, path]))
        if data[end]:
            inflater = zlib.decompressobj()
            value = inflater.decompress(value, maximum + 1)
            require(inflater.eof and not inflater.unused_data, "Invalid compressed block")
        require(0 < len(value) <= maximum, "Excess payload")
        return value
