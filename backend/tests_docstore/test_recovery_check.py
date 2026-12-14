"""Offline restore evidence from synthetic rows and files. No service credentials or connections."""
import base64
import hashlib
import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

from core import field_crypto, media_refs as refs, recovery_check as check


def encoded(data):
    return base64.b64encode(data).decode()


class RecoveryTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.key = os.urandom(32)
        self.enterContext(patch.object(field_crypto, "KEYS", [self.key]))
        self.enterContext(patch.dict(os.environ, {"FIELD_ENCRYPTION_KEY": encoded(self.key)}))
        self.docs = {name: [] for name in check.COLLECTIONS}
        self.docs["dealerships"] = [{"id": "one"}, {"id": "other"}]
        self.docs["users"] = [{"id": "private-canary", "dealership_id": "one"}]
        self.docs["submissions"] = [{"id": "car", "dealership_id": "one", "dealer_id": "private-canary"}]
        self.raw = b"synthetic image"
        self.photo = refs.blob_key("original", self.raw)
        self.entry = {"original": {"key": self.photo}}
        self.docs[refs.MEDIA] = [{"id": "car", "photos": {"slots": {"front": self.entry}}}]
        self.docs["photo_blobs"] = [{"id": self.photo, "data": encoded(self.raw), "size": len(self.raw)}]
        self.pdf = b"%PDF synthetic"
        self.sha = hashlib.sha256(self.pdf).hexdigest()
        self.docs["stored_documents"] = [{"id": "doc", "submission_id": "car", "dealership_id": "one",
                                           "sha256": self.sha, "size_bytes": len(self.pdf),
                                           "stored": {"pdf_b64": encoded(self.pdf)}}]

    def _object(self, name, raw, *, sealed_as=None):
        path = self.root / "objects" / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(field_crypto.seal_bytes(raw, sealed_as or name))
        return path

    def _run(self, media="postgres", **counts):
        inventory = self.root / "counts.json"
        inventory.write_text(json.dumps({**{k: len(v) for k, v in self.docs.items()}, **counts}))
        for name, docs in self.docs.items():
            if name == "photo_blobs":
                (self.root / (name + ".jsonl")).write_text("".join(json.dumps(row) + "\n" for row in docs))
            else:
                (self.root / (name + ".json")).write_text(json.dumps(docs))
        output = io.StringIO()
        before = {p: p.read_bytes() for p in self.root.rglob("*") if p.is_file()}
        with redirect_stdout(output), patch("socket.socket", side_effect=AssertionError("unexpected network call")):
            status = check.main([str(self.root), "--media", media, "--counts", str(inventory)])
        self.assertEqual(before, {p: p.read_bytes() for p in self.root.rglob("*") if p.is_file()})
        for sensitive in ("private-canary", self.photo, self.sha, str(self.root), encoded(self.key)):
            self.assertNotIn(sensitive, output.getvalue())
        return status, json.loads(output.getvalue())

    def test_local_database_samples_and_untrusted_draft_text(self):
        self.docs["submission_drafts"] = [{"id": "draft", "media": self.entry, "text": {"thumb_key": "untrusted"}}]
        self.docs[refs.USER_MEDIA] = [{"id": "private-canary", "profile_pic": self.entry}]
        status, result = self._run()
        self.assertEqual(status, 0)
        self.assertEqual(result["checked"]["media_verified"], 1)
        self.assertEqual(result["checked"]["pdfs_verified"], 1)

    def test_object_names_inner_attachments_old_keys_and_trash(self):
        self.docs["stored_documents"][0]["stored"] = {"r2": "pdf/" + self.sha}
        self._object("documents/pdf/" + self.sha, self.pdf)
        photo = self._object("photos/" + self.photo, self.raw)
        blob = field_crypto.seal_bytes(self.pdf, field_crypto.CARTRUST_CERT)
        key = refs.blob_key("cartrust/certificate", blob)
        self._object("photos/" + key, blob)
        self.docs["trash"] = [{"id": "bin", "bundle": [{"collection": "vin_report_orders", "documents": [
            {"id": "past", "report_type": "kredo_cartrust", "result_data": {"certificate_key": key}}]}]}]
        with patch.dict(os.environ, {"FIELD_ENCRYPTION_KEY": encoded(os.urandom(32)) + "," + encoded(self.key)}):
            status, result = self._run("objects")
        self.assertEqual(status, 0)
        self.assertEqual(result["checked"]["objects_authenticated"], 3)
        self.assertEqual(result["checked"]["report_files_authenticated"], 1)
        photo.write_bytes(field_crypto.seal_bytes(self.raw, "photos/other"))
        self.assertEqual(self._run("objects")[1]["problems"]["unreadable_media"], 1)
        photo.unlink()
        self.assertEqual(self._run("objects")[0], 1)  # no fallback to an intact database copy
        with patch.dict(os.environ, {"FIELD_ENCRYPTION_KEY": ""}):
            self.assertIn("invalid_stored_documents", self._run("objects")[1]["problems"])

    def test_group_loader_can_submit_for_home_and_other_dealership(self):
        self.docs["users"][0]["dealership_ids"] = ["other"]
        self.docs["submissions"].append({"id": "car2", "dealership_id": "other", "dealer_id": "private-canary"})
        status, result = self._run()
        self.assertEqual(status, 0)
        self.assertEqual(result["checked"]["loader_in_current_scope"], 2)
        self.assertEqual(result["observations"], {})

    def test_legacy_submission_has_no_tenant_to_compare(self):
        del self.docs["submissions"][0]["dealership_id"]
        status, result = self._run()
        self.assertEqual(status, 0)
        self.assertEqual(result["observations"], {"submission_without_tenant": 1, "document_parent_without_tenant": 1})
        self.docs["stored_documents"][0]["dealership_id"] = "unknown"
        self.assertEqual(self._run()[1]["problems"], {"document_owner": 1})

    def test_missing_or_moved_loader_is_informational(self):
        self.docs["users"][0]["dealership_id"] = "other"
        status, result = self._run()
        self.assertEqual(status, 0)
        self.assertEqual(result["observations"], {"loader_outside_current_scope": 1})
        self.docs["users"].clear()
        status, result = self._run()
        self.assertEqual(status, 0)
        self.assertEqual(result["observations"], {"loader_missing": 1})

    def test_missing_tenant_and_orphan_document_still_fail(self):
        self.docs["submissions"][0]["dealership_id"] = "unknown"
        self.docs["stored_documents"][0]["submission_id"] = "missing"
        status, result = self._run()
        self.assertEqual(status, 1)
        self.assertEqual(result["problems"], {"orphan_tenant": 1, "document_owner": 1})

    def test_order_files_match_live_sweep_without_a_type_discriminator(self):
        report = {"id": "order", "result_data": {"pdf_key": "", "certificate_key": None}}
        self.docs["vin_report_orders"] = [report]
        self.assertEqual(self._run()[0], 0)
        report["result_data"]["pdf_key"] = refs.blob_key("cartrust/pdf", b"missing")
        self.assertEqual(self._run()[1]["problems"], {"missing_media": 1})
        report["report_type"] = "legacy"
        self.docs["vin_report_orders"] = []
        self.docs["trash"] = [{"id": "bin", "bundle": [{"collection": "vin_report_orders", "documents": [report]}]}]
        self.assertEqual(self._run()[1]["problems"], {"missing_media": 1})

    def test_cross_tenant_duplicate_missing_and_damaged_data(self):
        self.docs["submissions"][0]["dealership_id"] = "other"
        self.docs["users"].append(self.docs["users"][0])
        self.docs["photo_blobs"][0]["data"] = encoded(self.raw[::-1])
        self.docs["stored_documents"][0]["stored"]["pdf_b64"] = encoded(self.pdf + b"x")
        status, result = self._run(users=1)
        self.assertEqual(status, 1)
        self.assertEqual(result["observations"], {"loader_outside_current_scope": 1})
        for reason in ("count_mismatch", "invalid_users", "document_owner",
                       "invalid_stored_documents", "invalid_photo_blobs", "missing_media"):
            self.assertEqual(result["problems"][reason], 1)

    def test_bad_path_missing_pending_upload_and_unverified_input(self):
        self.docs[refs.UPLOADS] = [{"id": "pending", "thumb_key": refs.blob_key("thumb", b"missing")}]
        self.docs["advertising_slots"] = [{"id": "slot", "image_ref": {"display": {"key": "../private-canary"}}}]
        status, result = self._run()
        self.assertEqual(status, 1)
        self.assertEqual(result["problems"], {"missing_media": 1, "invalid_advertising_slots": 1})
        self.assertEqual(self._run(users=-1)[0], 2)
        self.docs = {name: [] for name in check.COLLECTIONS}
        self.assertEqual(self._run()[1]["problems"], {"no_media_evidence": 1})

    def test_references_reject_symlinks_malformed_manifests_and_wrong_inner_file_type(self):
        path = self._object("photos/" + self.photo, self.raw)
        moved = path.rename(self.root / "private-canary")
        path.symlink_to(moved)
        self.assertEqual(self._run("objects")[1]["problems"]["unreadable_media"], 1)
        self.entry["original"] = {}
        self.assertIn("invalid_submission_media", self._run()[1]["problems"])
        blob = field_crypto.seal_bytes(self.pdf, field_crypto.CARTRUST_CERT)
        key = refs.blob_key("cartrust/pdf", blob)
        self.docs["submissions"][0]["reports"] = {"kredo_cartrust": {"pdf_key": key}}
        self._object("photos/" + key, blob)
        self.assertEqual(self._run("objects")[1]["problems"]["unreadable_media"], 1)
