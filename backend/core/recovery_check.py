"""Read an isolated local recovery export. No database, application startup, network client or repair path.

From backend, run python -m core.recovery_check COPY --counts COUNTS --media postgres|objects
See docs/architecture/disaster-recovery.md for the input contract and evidence limits.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import re
from collections import Counter
from pathlib import Path

from core import media_refs as refs

COLLECTIONS = ("dealerships", "users", "submissions", refs.MEDIA, refs.USER_MEDIA, refs.UPLOADS,
               *refs.ROW_REFS, "vin_report_orders", "stored_documents", "trash", "photo_blobs")
REPORT_FILES = {"pdf_key": ("cartrust/pdf", "cartrust.pdf_b64"),
                "certificate_key": ("cartrust/certificate", "cartrust.certificate_b64")}
PHOTO_KEY = re.compile(r"(?:original|display|thumb|cartrust/(?:pdf|certificate))/[a-f0-9]{40}")
MAX_ROW = 128 * 1024 * 1024
MAX_FILE = 32 * 1024 * 1024


def _unique(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError()
    return result


def _rows(root: Path, collection: str):
    """One raw document per line for large exports, or the importer's JSON array for small collections."""
    lines, array = (root / (collection + suffix) for suffix in (".jsonl", ".json"))
    if lines.is_symlink() or array.is_symlink() or lines.exists() == array.exists():
        raise ValueError()
    if lines.is_file():
        with lines.open("rb") as stream:
            while raw := stream.readline(MAX_ROW + 1):
                if len(raw) > MAX_ROW:
                    raise ValueError()
                yield json.loads(raw, object_pairs_hook=_unique)
    elif array.is_file() and array.stat().st_size <= MAX_ROW:
        docs = json.loads(array.read_bytes(), object_pairs_hook=_unique)
        if not isinstance(docs, list):
            raise ValueError()
        yield from docs
    else:
        raise ValueError()


def _keyring() -> list[bytes]:
    keys = [base64.b64decode(k.strip(), altchars=b"-_", validate=True)
            for k in os.environ.get("FIELD_ENCRYPTION_KEY", "").split(",") if k.strip()]
    if any(len(k) != 32 for k in keys) or len({hashlib.sha256(k).digest()[:4] for k in keys}) != len(keys):
        raise ValueError()
    return keys


class Check:
    def __init__(self, root: Path, media: str, keys: list[bytes]):
        self.root, self.media, self.keys = root, media, keys
        self.counts, self.problems = Counter(), Counter()
        self.required, self.available = set(), set()
        self.owners = {name: {} for name in ("dealerships", "users", "submissions")}

    def _object(self, name: str) -> bytes:
        # Only canonical names reach this point. Refuse symlinks in an exported object tree.
        path = self.root
        for part in ("objects", *name.split("/")):
            path = path / part
            if path.is_symlink():
                raise ValueError()
        if not path.is_file() or path.stat().st_size > MAX_FILE:
            raise ValueError()
        result = refs.open_file(path.read_bytes(), name, self.keys)
        self.counts["objects_authenticated"] += 1
        return result

    def _photo(self, key: str, raw: bytes) -> None:
        folder = key.rsplit("/", 1)[0]
        if not raw or refs.blob_key(folder, raw) != key:
            raise ValueError()
        for expected, kind in REPORT_FILES.values():
            if folder == expected:
                if not refs.open_file(raw, kind, self.keys).startswith(b"%PDF"):
                    raise ValueError()
                self.counts["report_files_authenticated"] += 1
        self.available.add(key)

    def _pdf(self, doc: dict) -> None:
        stored, sha = doc["stored"], doc["sha256"]
        if not re.fullmatch("[a-f0-9]{64}", sha):
            raise ValueError()
        if "r2" in stored:
            if stored["r2"] != f"pdf/{sha}" or "pdf_b64" in stored:
                raise ValueError()
            pdf = self._object("documents/" + stored["r2"])
        else:
            pdf = base64.b64decode(stored["pdf_b64"], validate=True)
        if not pdf.startswith(b"%PDF") or len(pdf) != doc["size_bytes"] or hashlib.sha256(pdf).hexdigest() != sha:
            raise ValueError()
        self.counts["pdfs_verified"] += 1

    def _owner(self, collection: str, doc: dict) -> None:
        tenant = doc.get("dealership_id")
        if collection in self.owners:
            self.owners[collection][doc["id"]] = tenant
            if collection != "dealerships" and tenant and tenant not in self.owners["dealerships"]:
                self.problems["orphan_tenant"] += 1
        if collection == "submissions" and doc.get("dealer_id"):
            person = doc["dealer_id"]
            if person not in self.owners["users"] or self.owners["users"][person] != tenant:
                self.problems["submission_owner"] += 1
        if collection in (refs.MEDIA, refs.USER_MEDIA):
            table = "submissions" if collection == refs.MEDIA else "users"
            if doc["id"] not in self.owners[table]:
                self.problems["orphan_manifest"] += 1
        if collection == "stored_documents":
            parent = doc["submission_id"]
            if parent not in self.owners["submissions"] or self.owners["submissions"][parent] != tenant:
                self.problems["document_owner"] += 1

    def _row(self, collection: str, doc: dict, *, trashed: bool = False) -> None:
        if not isinstance(doc, dict):
            raise ValueError()
        if not trashed:
            self._owner(collection, doc)
        if collection == "trash":
            if trashed or not isinstance(doc["bundle"], list) or not doc["bundle"]:
                raise ValueError()
            for part in doc["bundle"]:
                if not isinstance(part["documents"], list) or not isinstance(part["collection"], str):
                    raise ValueError()
                for child in part["documents"]:
                    self._row(part["collection"], child, trashed=True)
                    self.counts["trash_documents"] += 1
        elif collection == "stored_documents":
            self._pdf(doc)
        elif collection == "photo_blobs":
            key = doc["id"]
            if not PHOTO_KEY.fullmatch(key):
                raise ValueError()
            raw = base64.b64decode(doc["data"], validate=True)
            if len(raw) != doc["size"]:
                raise ValueError()
            if self.media == "postgres":
                self._photo(key, raw)
        elif collection in (refs.MEDIA, refs.USER_MEDIA, refs.UPLOADS):
            self.required.update(refs.keys(doc, strict=True))
        elif collection in refs.ROW_REFS:
            self.required.update(refs.keys(doc.get(refs.ROW_REFS[collection]), strict=True))
        elif collection in ("submissions", "vin_report_orders"):
            report = ((doc.get("reports") or {}).get("kredo_cartrust") if collection == "submissions"
                      else doc.get("result_data") if doc.get("report_type") == "kredo_cartrust" else None)
            for slot, (folder, _) in REPORT_FILES.items():
                key = (report or {}).get(slot)
                if key is not None:
                    if not key.startswith(folder + "/"):
                        raise ValueError()
                    self.required.add(key)

    def verify(self, expected: dict) -> dict:
        if (self.root.is_symlink() or not self.root.is_dir() or self.media not in ("objects", "postgres")
                or not isinstance(expected, dict) or set(expected) != set(COLLECTIONS)
                or any(type(v) is not int or v < 0 for v in expected.values())):
            raise ValueError()
        observed = {}
        for collection in COLLECTIONS:
            seen = set()
            observed[collection] = 0
            for doc in _rows(self.root, collection):
                observed[collection] += 1
                try:
                    identity = doc["id"]
                    if not isinstance(identity, str) or not identity or identity in seen:
                        raise ValueError()
                    seen.add(identity)
                    self._row(collection, doc)
                except (ValueError, KeyError, TypeError, AttributeError, RecursionError, OSError):
                    self.problems["invalid_" + collection] += 1
            if observed[collection] != expected[collection]:
                self.problems["count_mismatch"] += 1
        self.counts["media_required"] = len(self.required)
        for key in self.required:
            if not isinstance(key, str) or not PHOTO_KEY.fullmatch(key):
                self.problems["invalid_reference"] += 1
                continue
            if self.media == "objects":
                try:
                    self._photo(key, self._object("photos/" + key))
                except (OSError, ValueError):
                    self.problems["unreadable_media"] += 1
            elif key not in self.available:
                self.problems["missing_media"] += 1
        self.counts["media_verified"] = len(self.available & self.required)
        if not self.required and not self.counts["pdfs_verified"]:
            self.problems["no_media_evidence"] += 1
        return {"result": "failed" if self.problems else "verified", "scope": "local media and selected references",
                "rows": observed, "checked": dict(self.counts), "problems": dict(self.problems)}


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("copy", type=Path)
    parser.add_argument("--counts", required=True, type=Path)
    parser.add_argument("--media", required=True, choices=("postgres", "objects"))
    args = parser.parse_args(argv)
    try:
        if args.counts.is_symlink() or not args.counts.is_file() or args.counts.stat().st_size > 65536:
            raise ValueError()
        expected = json.loads(args.counts.read_bytes(), object_pairs_hook=_unique)
        result = Check(args.copy, args.media, _keyring()).verify(expected)
    except (OSError, ValueError, TypeError, RecursionError):
        print(json.dumps({"result": "incomplete", "reason": "Check the local export, counts and key configuration."}))
        return 2
    print(json.dumps(result, sort_keys=True))
    return int(result["result"] != "verified")


if __name__ == "__main__":
    raise SystemExit(main())
