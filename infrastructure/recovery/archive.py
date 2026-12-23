"""Versioned, streaming AES-256-GCM envelope. A fresh process can open it using only KMS."""
import hashlib
import json
import os
import re
import tarfile
from contextlib import closing

from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

from database import require

CHUNK = 1024 * 1024
# What one backup may hold. The jobs have 20 minutes, 2 GiB of memory and the task's own disk: check those before
# raising a limit. A source over one fails with the reason limit_files or limit_size (incremental.OverLimit).
LIMIT = 2048 * CHUNK  # media and database export together
HALF = LIMIT // 2  # each of them
MAX_FILES = 20000  # media files, and files of the database export
MAGIC = b"TADEV01\n"


def sha(path):
    with path.open("rb") as src:
        return hashlib.file_digest(src, "sha256").hexdigest()


def acceptable(name):
    return (name in ("database.dump", "manifest.json") or
            bool(re.fullmatch(r"objects/(?:photos|documents|brand-assets)/[A-Za-z0-9_./-]{1,512}", name)
                 and all(part not in ("", ".", "..") for part in name.split("/"))))


def context(bucket, run):
    require(re.fullmatch(r"[0-9]{10}-[a-f0-9]{32}", run), "Invalid run")
    return {"purpose": "tradeapp-development", "bucket": bucket, "run": run}


def pack(root, folder, kms, key, bucket, run):
    raw = root / "plain.tar"
    with tarfile.open(raw, "x") as tar:
        for path in sorted(folder.rglob("*")):
            if path.is_file():
                name = path.relative_to(folder).as_posix()
                require(acceptable(name) and not path.is_symlink(), "Unexpected file")
                tar.add(path, name, recursive=False)
    require(0 < raw.stat().st_size < LIMIT - CHUNK, "Archive over development limit")
    ctx = context(bucket, run)
    response = kms.generate_data_key(KeyId=key, KeySpec="AES_256", EncryptionContext=ctx)
    wrapped, iv = response["CiphertextBlob"], os.urandom(12)
    header = MAGIC + len(wrapped).to_bytes(2, "big") + wrapped + iv
    encoder = Cipher(algorithms.AES(response["Plaintext"]), modes.GCM(iv)).encryptor()
    encoder.authenticate_additional_data(header + json.dumps(ctx, sort_keys=True).encode())
    target = root / "encrypted"
    with raw.open("rb") as src, target.open("xb") as out:
        out.write(header)
        while block := src.read(CHUNK):
            out.write(encoder.update(block))
        out.write(encoder.finalize() + encoder.tag)
    raw.unlink()
    return target


def unpack(root, folder, kms, key, bucket, run, response):
    ctx = context(bucket, run)
    raw = root / "restored.tar"
    with closing(response["Body"]) as src, raw.open("xb") as out:
        total = response["ContentLength"]
        require(64 < total <= LIMIT, "Invalid archive length")
        prefix = src.read(10)
        n = int.from_bytes(prefix[8:], "big")
        require(prefix[:8] == MAGIC and 0 < n <= 6144, "Unknown archive")
        wrapped, iv = src.read(n), src.read(12)
        data_key = kms.decrypt(KeyId=key, CiphertextBlob=wrapped, EncryptionContext=ctx)["Plaintext"]
        decoder = Cipher(algorithms.AES(data_key), modes.GCM(iv)).decryptor()
        header = prefix + wrapped + iv
        decoder.authenticate_additional_data(header + json.dumps(ctx, sort_keys=True).encode())
        remaining = total - len(header) - 16
        require(remaining > 0, "Truncated archive")
        while remaining:
            block = src.read(min(remaining, CHUNK))
            require(block, "Incomplete archive")
            out.write(decoder.update(block))
            remaining -= len(block)
        out.write(decoder.finalize_with_tag(src.read(16)))
    # No member is interpreted until authentication has passed. No links, devices,
    # absolute paths, alternate spellings, repeated names or executable modes.
    names = set()
    size = 0
    with tarfile.open(raw, "r:") as tar:
        for entry in tar:
            size += entry.size
            require(0 <= entry.size and size <= LIMIT and len(names) < MAX_FILES + 2 and entry.isfile()
                    and acceptable(entry.name) and entry.name not in names, "Invalid archive member")
            names.add(entry.name)
            path = folder / entry.name
            path.parent.mkdir(parents=True, exist_ok=True)
            with tar.extractfile(entry) as src, path.open("xb") as out:
                while block := src.read(CHUNK):
                    out.write(block)
            require(path.stat().st_size == entry.size, "Incomplete member")
    raw.unlink()
    index = folder / "manifest.json"
    require(index.stat().st_size <= 32 * CHUNK, "Oversized manifest")
    manifest = json.loads(index.read_bytes())
    require(manifest["run"] == run and manifest["version"] == 1 and
            names == {"database.dump", "manifest.json"} | {"objects/" + name for name in manifest["objects"]}
            and sha(folder / "database.dump") == manifest["dump"], "Manifest mismatch")
    for name, (digest, _) in manifest["objects"].items():
        require(sha(folder / "objects" / name) == digest, "Media mismatch")
    return manifest
