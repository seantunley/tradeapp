"""Recovery format 2. Database blocks and exact source-object bytes, before backup encryption."""
import base64
import json
import re
import threading
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing

from botocore.exceptions import ClientError

import archive
import vault
from core import media_refs, recovery_check
from database import require

MIME = {"image/jpeg", "image/png", "image/webp", "application/pdf", "application/octet-stream"}
MEMBER = re.compile(r"toc\.dat|[0-9]{1,12}\.dat")
CATALOG = "catalog/confirmed.json"
GONE = {"NoSuchKey", "404", "PreconditionFailed", "412"}


class MediaChanged(ValueError):
    """A file in this copy's list was replaced or deleted before it was read. A new copy can succeed."""


class OverLimit(ValueError):
    """The source is larger than one backup may hold (archive.py): "files" or "size". A new copy can't succeed."""


def within(count, size):
    """`count` files of `size` bytes so far fit in half a backup (the media, or the database export)."""
    if count > archive.MAX_FILES:
        raise OverLimit("files")
    if size > archive.HALF:
        raise OverLimit("size")


def inventory(client, bucket):
    result = {}
    total = 0
    for item in vault.listing(client, bucket, ""):
        name, size, etag = item["Key"], item["Size"], item["ETag"]
        total += size
        within(len(result) + 1, total)
        if size > recovery_check.MAX_FILE:
            raise OverLimit("size")
        require(archive.acceptable("objects/" + name) and name not in result and size > 0 and etag, "Invalid inventory")
        # Opaque source identity, never a substitute for the SHA-256 of the bytes.
        modified = item.get("LastModified")
        identity = [client.meta.endpoint_url, bucket, name, size, etag, str(modified)]
        result[name] = (size, etag, vault.digest(vault.encode(identity)) if modified else None)
    require(result, "Empty inventory")
    return result


def previous(s3, bucket):
    # The writer reads only hashed source identities vouched for by the verifier.
    if not any(item["Key"] == CATALOG for item in vault.listing(s3, bucket, "catalog/")):
        return {}
    index = json.loads(vault.read(s3, bucket, CATALOG, vault.MAX_INDEX))
    require(index["version"] == 2 and isinstance(index["files"], dict), "Invalid verified inventory")
    return index["files"]


class Capture:
    def __init__(self, s3, kms, bucket, key, run):
        self.s3, self.bucket = s3, bucket
        self.known = set(vault.pool(s3, bucket, "chunks/"))
        self.sealer = vault.Sealer(kms, key, bucket, run, "content")
        self.lock = threading.Lock()
        self.transfer = dict(new_bytes=0, uploaded_bytes=0, fetched=0, db_blocks=0, reused_blocks=0)

    def block(self, data, *, db=False):
        address = vault.digest(data)
        with self.lock:
            if db:
                self.transfer["db_blocks"] += 1
            if address in self.known:
                if db:
                    self.transfer["reused_blocks"] += 1
                return address
            # A concurrent duplicate can return immediately. The enclosing pool drains
            # every producer and propagates any failed PUT before a point can commit.
            self.known.add(address)
        path = "chunks/" + address
        sealed = self.sealer.seal(path, data, compress=db)
        vault.put(self.s3, self.bucket, path, sealed)
        with self.lock:
            self.transfer["new_bytes"] += len(data)
            self.transfer["uploaded_bytes"] += len(sealed)
        return address

    def database_files(self, folder):
        files = {}
        total = 0
        for path in sorted(folder.iterdir()):
            require(MEMBER.fullmatch(path.name) and path.is_file() and not path.is_symlink(), "Unexpected dump member")
            total += path.stat().st_size
            within(len(files) + 1, total)
            blocks = []
            with path.open("rb") as src:
                while data := src.read(archive.CHUNK):
                    blocks.append([self.block(data, db=True), len(data)])
            files[path.name] = blocks
        return files

    def media(self, r2, source_bucket):
        """Every file listed now, each read as it was listed (its ETag). The database snapshot is older than the list,
        so a file added during the copy is not named by it and waits for the next one, and a file deleted after it was
        read stays in this copy. One that changed or went before it was read could be named by that snapshot: the
        caller starts again from a new snapshot (MediaChanged)."""
        initial = inventory(r2, source_bucket)
        confirmed = previous(self.s3, self.bucket)

        def fetch(name):
            size, etag, identity = initial[name]
            if identity and identity in confirmed:
                address, length, mime = confirmed[identity]
                if length == size and address in self.known and vault.HASH.fullmatch(address) and mime in MIME:
                    return name, [address, size, mime, identity]
            try:
                item = r2.get_object(Bucket=source_bucket, Key=name, IfMatch=etag)
            except ClientError as exc:
                if exc.response.get("Error", {}).get("Code") in GONE:
                    raise MediaChanged("Media changed, retry") from None
                raise
            with closing(item["Body"]) as body:
                data = body.read(size + 1)
            require(len(data) == size and (name.startswith("brand-assets/") or data.startswith(b"fe1:")), "Invalid media")
            with self.lock:
                self.transfer["fetched"] += 1
            mime = item.get("ContentType")
            return name, [self.block(data), size, mime if mime in MIME else "application/octet-stream", identity]

        with ThreadPoolExecutor(max_workers=4) as workers:
            return dict(workers.map(fetch, initial))


def references(point):
    """Single validation path for restore and reclamation. No filesystem writes here."""
    require(point["version"] == 2 and vault.RUN.fullmatch(point["run"]), "Unknown layout")
    files, objects = point["files"], point["objects"]
    require(isinstance(files, dict) and 0 < len(files) <= archive.MAX_FILES and files.get("toc.dat")
            and isinstance(objects, dict) and 0 < len(objects) <= archive.MAX_FILES, "Invalid point size")
    for member, blocks in files.items():
        require(MEMBER.fullmatch(member) and isinstance(blocks, list), "Unknown database member")
        for address, length in blocks:
            require(vault.HASH.fullmatch(address) and type(length) is int and 0 < length <= archive.CHUNK,
                    "Invalid database block")
            yield address, length
    for name, (address, length, mime, identity) in objects.items():
        require(archive.acceptable("objects/" + name) and vault.HASH.fullmatch(address) and mime in MIME
                and (identity is None or vault.HASH.fullmatch(identity))
                and type(length) is int and 0 < length <= recovery_check.MAX_FILE, "Invalid object")
        yield address, length


def validate(point):
    logical = sum(length for _, length in references(point))
    require(0 < logical <= archive.LIMIT, "Excessive logical size")
    stats = point["transfer"]
    require(all(type(stats[k]) is int and stats[k] >= 0 for k in
                ("new_bytes", "uploaded_bytes", "fetched", "db_blocks", "reused_blocks"))
            and stats["new_bytes"] <= logical and stats["fetched"] <= len(point["objects"])
            and stats["reused_blocks"] <= stats["db_blocks"] == sum(map(len, point["files"].values())),
            "Invalid transfer report")
    return logical


def commit(s3, kms, bucket, key, point):
    validate(point)
    run = point["run"]
    path = "points/" + run
    data = vault.encode(point)
    require(len(data) <= vault.MAX_INDEX, "Excessive index")
    envelope = vault.Sealer(kms, key, bucket, run, "manifest").seal(path, data, compress=True)
    vault.put(s3, bucket, path, envelope)
    return len(envelope)


def load(s3, bucket, opener, run, **options):
    path = "points/" + run
    data = vault.read(s3, bucket, path, vault.MAX_INDEX + vault.OVERHEAD, **options)
    point = json.loads(opener.open("manifest", path, data, vault.MAX_INDEX))
    require(run == point["run"], "Point identity mismatch")
    validate(point)
    return point, len(data)


def reconstruct(folder, point, s3, bucket, opener):
    validate(point)

    def fetch(address, size):
        path = "chunks/" + address
        sealed = vault.read(s3, bucket, path, size + vault.OVERHEAD)
        data = opener.open("content", path, sealed, size)
        require(len(data) == size and vault.digest(data) == address, "Block integrity failure")
        return data

    target = folder / "database.dump"
    target.mkdir()
    # Bound read-ahead even when a slow first GET stalls output. Preserve dump order.
    with ThreadPoolExecutor(max_workers=4) as readers:
        for member, blocks in point["files"].items():
            with (target / member).open("xb") as output:
                for start in range(0, len(blocks), 4):
                    pending = [readers.submit(fetch, *block) for block in blocks[start:start + 4]]
                    for block in pending:
                        output.write(block.result())

    def recover(name):
        address, size, _, _ = point["objects"][name]
        path = folder / "objects" / name
        path.parent.mkdir(exist_ok=True, parents=True)
        with path.open("xb") as out:
            out.write(fetch(address, size))

    with ThreadPoolExecutor(max_workers=4) as workers:
        list(workers.map(recover, point["objects"]))


def membership(point):
    members = {vault.digest(name.encode()): entry[0] for name, entry in point["objects"].items()
               if not name.startswith("brand-assets/")}
    require(members, "No mirrored files")
    return vault.encode({"version": 2, "run": point["run"], "files": members}), len(members)


def publish_media(folder, point, s3, bucket, keys):
    """Publish membership separately from immutable field-sealed media."""
    existing = vault.pool(s3, bucket, "standby-objects/")

    def put(name):
        require((name.startswith("photos/") and recovery_check.PHOTO_KEY.fullmatch(name[7:]))
                or re.fullmatch("documents/pdf/[0-9a-f]{64}", name), "Unknown media")
        data = (folder / "objects" / name).read_bytes()
        opened = media_refs.open_file(data, name, keys)
        require(opened and vault.digest(opened).startswith(name.rsplit("/", 1)[1]), "Content address mismatch")
        address, size, mime, _ = point["objects"][name]
        if address in existing:
            head = s3.head_object(Bucket=bucket, Key="standby-objects/" + address, ChecksumMode="ENABLED")
            require(head["ContentLength"] == size and head.get("ChecksumSHA256") ==
                    base64.b64encode(bytes.fromhex(address)).decode(), "Incorrect standby object")
        else:
            vault.put(s3, bucket, "standby-objects/" + address, data, mime=mime)

    names = (name for name in point["objects"] if not name.startswith("brand-assets/"))
    with ThreadPoolExecutor(max_workers=4) as workers:
        list(workers.map(put, names))
    index, count = membership(point)
    path = "standby-sets/" + point["run"]
    # Only the verifier can publish these. Re-verifying a point is idempotent.
    if any(i["Key"] == path for i in vault.listing(s3, bucket, "standby-sets/")):
        require(vault.read(s3, bucket, path, vault.MAX_INDEX) == index, "Conflicting mirror membership")
    else:
        vault.put(s3, bucket, path, index)
    confirmed = {identity: [address, size, mime] for address, size, mime, identity in point["objects"].values()
                 if identity}
    vault.put(s3, bucket, CATALOG, vault.encode({"version": 2, "files": confirmed}), replace=True)
    return count, vault.digest(index)
