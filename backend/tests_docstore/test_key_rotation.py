"""Synthetic offline checks for overlap, authenticated context, legacy bundles and key separation."""
import ast
import asyncio
import base64
import copy
import os
import re
import unittest
from collections import Counter
from pathlib import Path
from unittest.mock import patch

from cryptography.fernet import Fernet

from core import config, field_crypto as fc, key_rotation, keyrings


# Every module that seals with the record key, and the tables it seals in (none: files, which `scan_files` counts). A new
# one goes here with its tables: a key removed too early makes what the check misses unreadable for good (S10, #1499).
SEALERS = {
    "core/field_crypto.py": ("users", "dealerships"),
    "core/helpdesk.py": ("helpdesk_tickets", "helpdesk_events", "helpdesk_images"),
    "core/onboarding.py": ("access_requests",),
    "core/outside_sales.py": ("outside_contacts", "outside_sales"),
    "core/running_costs/store.py": ("operations_settings",),
    "notifications/settings.py": ("notification_settings",),
    "routes/admin_dealers.py": ("users",),
    "services/cartrust_store.py": ("submissions", "vin_report_orders", "cartrust_unmatched_callbacks"),
    "services/cartrust_files.py": ("submissions", "vin_report_orders"),  # and files (REPORT_FILES)
    "core/r2.py": (),
    "core/key_rotation.py": (),
}
SEALED_NAMES = {
    "sa_id_number_enc", "id_number_enc", "bank_account_no_enc", "content_enc",             # people, dealerships, tickets
    "draft_payload_enc", "contact_email_enc", "onboarding_details_enc", "message_enc", "reply_enc",  # applications
    "contact_enc", "buyer_enc",                                                          # external buyers
    "api_key_enc", "token_enc", "login_token_enc", "revoke_backlog_enc",                  # AI settings (their own key)
    "field_enc",                                                                         # a word in a comment
}


def _server_sources():
    root = Path(key_rotation.__file__).resolve().parents[1]
    for path in root.rglob("*.py"):
        name = path.relative_to(root).as_posix()
        if not name.startswith(("tests_docstore/", ".venv/")):
            yield name, path.read_text(encoding="utf-8")


class CoverageTests(unittest.TestCase):
    def test_every_store_sealed_with_the_record_key_is_in_the_check(self):
        sealers, names = set(), set()
        for name, text in _server_sources():
            names |= set(re.findall(r"\b[a-z][a-z0-9_]*_enc\b", text))
            if "field_crypto" not in text:
                continue
            calls = {node.func.attr if isinstance(node.func, ast.Attribute) else getattr(node.func, "id", "")
                     for node in ast.walk(ast.parse(text)) if isinstance(node, ast.Call)
                     and (name == "core/field_crypto.py" or not isinstance(node.func, ast.Attribute)
                          or getattr(node.func.value, "id", "") in ("field_crypto", "fields", "fc"))}
            if calls & {"seal", "seal_record", "seal_bytes", "_seal"}:
                sealers.add(name)
        self.assertEqual(sealers - set(SEALERS), set(), "seals with the record key, but core.key_rotation doesn't "
                         "look there. Add its store to TARGETS (and _whole), then list it in SEALERS.")
        self.assertEqual({table for tables in SEALERS.values() for table in tables} - set(key_rotation.TARGETS), set())
        self.assertEqual(names - SEALED_NAMES, set(), "a new sealed field: check that core.key_rotation's TARGETS "
                         "covers it, then list it in SEALED_NAMES.")

    def test_the_answer_never_clears_a_key_that_something_may_still_need(self):
        backups = [key_rotation.ALWAYS_UNCHECKED]
        code, text = key_rotation.verdict(Counter(field_key_1=5, files_key_1=9), backups)
        self.assertEqual(code, 0)
        self.assertIn("backups", text)
        for name in ("field_key_2", "files_key_2", "mfa_key_3", "credentials_key_10"):
            code, text = key_rotation.verdict(Counter({"field_key_1": 5, name: 1}), backups)
            self.assertEqual((code, "Keep every key" in text), (1, True), name)
        for name in ("invalid", "conflict", "files_unknown_key"):
            self.assertEqual(key_rotation.verdict(Counter({name: 1}), backups)[0], 2, name)
        code, text = key_rotation.verdict(Counter(field_key_1=5), [*backups, "Files in private storage: no access."])
        self.assertEqual((code, "not everything was checked" in text), (1, True))


class RotationTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, {"RECORD_ENCRYPTION_V2": "on"}))
        self.enterContext(patch.object(fc, "KEYS", [os.urandom(32)]))

    def test_first_deployment_and_rollback_do_not_change_existing_formats(self):
        factor = keyrings.FactorKeys(Fernet.generate_key().decode(), "")
        enrolled = factor.seal(b"a" * 20)
        dealer = {"id": "shop"}
        account = fc.seal_record("current", "dealerships", dealer, "bank_account_no")
        del os.environ["RECORD_ENCRYPTION_V2"]
        self.assertFalse(keyrings.write_v2())
        self.assertTrue(fc.seal_record("initial", "dealerships", dealer, "bank_account_no").startswith("fe1:"))
        self.assertTrue(factor.seal(b"b" * 20).startswith("1:"))
        self.assertTrue(factor.seal(b"c" * 20, enrolled).startswith("2:"))
        dealer["bank_account_no_enc"] = account
        fc.KEYS.insert(0, os.urandom(32))
        key_rotation.upgrade("dealerships", dealer, Counter())
        self.assertEqual(dealer["bank_account_no_enc"], account)
        self.assertTrue(fc.seal_record("replacement", "dealerships", dealer, "bank_account_no").startswith("fe2:"))
        with self.assertRaisesRegex(RuntimeError, "Enable version two"):
            asyncio.run(key_rotation.scan(None, apply=True))  # refused before opening the database
        with patch.dict(os.environ, {"RECORD_ENCRYPTION_V2": "typo"}), self.assertRaises(RuntimeError):
            keyrings.write_v2()

    def test_record_binding_and_failure_privacy(self):
        doc = {"id": "one:two", "dealership_id": "three"}
        text = "fictional-value"
        sealed = fc.seal_record(text, "users", doc, "sa_id_number")
        self.assertTrue(sealed.startswith("fe2:"))
        self.assertEqual(fc.reveal_record(sealed, "users", doc, "sa_id_number"), text)
        with self.assertLogs("server", "ERROR") as logs:
            for table, row, path in (
                ("users", dict(doc, id="another"), "sa_id_number"),
                ("users", dict(doc, dealership_id="another"), "sa_id_number"),
                ("users", {"id": "one", "dealership_id": "two:three"}, "sa_id_number"),
                ("users", doc, "dealer_info.id_number"),
                ("another", doc, "sa_id_number"),
            ):
                with self.assertRaises(keyrings.Unreadable):
                    fc.reveal_record(sealed, table, row, path)
            for bad in (sealed.replace("fe2:", "fe1:"), sealed + "!", sealed[:20], None, 200):
                with self.assertRaises(keyrings.Unreadable):
                    fc.reveal_record(bad, "users", doc, "sa_id_number")
        self.assertNotIn(text, str(logs.output))
        self.assertNotIn(sealed, str(logs.output))

    def test_factor_overlap_legacy_and_rollback(self):
        old, new = (Fernet.generate_key().decode() for _ in range(2))
        secret = os.urandom(20)
        initial = keyrings.FactorKeys(old, "")
        with patch.dict(os.environ, {"RECORD_ENCRYPTION_V2": "off"}):
            legacy = initial.seal(secret)
        self.assertTrue(legacy.startswith("1:"))
        both = keyrings.FactorKeys(f"{new}, {old}", "")
        self.assertEqual(both.read(legacy), (secret, initial.current))
        active = both.seal(secret)
        self.assertTrue(active.startswith("2:" + both.current + ":"))
        self.assertEqual(keyrings.FactorKeys(f"{old},{new}", "").read(active)[0], secret)
        self.assertEqual(keyrings.FactorKeys(new, "").read(active)[0], secret)
        for bad in (active.replace(both.current, initial.current), "1:invalid", "", 4):
            with self.assertRaises(keyrings.Unreadable):
                both.read(bad)
        with self.assertRaises(keyrings.Unreadable):
            initial.read(active)

    def test_legacy_trash_keeps_its_owner_and_becomes_a_fixed_point(self):
        before = fc.seal("synthetic", "sa_id_number")
        doc = {"id": "customer", "dealership_id": "shop", "sa_id_number_enc": before,
               "dealer_info": {"id_number": "sample", "first_name": "A"}}
        dealer = {"id": "shop", "bank_account_no": "fictional-1234"}
        record = {"bundle": [{"collection": "users", "documents": [doc]},
                             {"collection": "dealerships", "documents": [dealer]}]}
        fc.KEYS.insert(0, os.urandom(32))
        counts = Counter()
        key_rotation.upgrade("trash", record, counts)
        self.assertEqual((counts["field_key_2"], counts["plaintext"]), (1, 2))
        self.assertNotIn("fictional", str(record))
        self.assertNotIn("id_number", doc["dealer_info"])
        self.assertEqual(dealer["bank_account_no_last4"], "1234")
        fc.KEYS.pop()
        self.assertEqual(fc.reveal_record(doc["sa_id_number_enc"], "users", doc, "sa_id_number"), "synthetic")
        stable = copy.deepcopy(record)
        key_rotation.upgrade("trash", record, Counter())
        self.assertEqual(record, stable)
        doc["dealership_id"] = "another"
        with self.assertRaises(keyrings.Unreadable), self.assertLogs("server", "ERROR"):
            key_rotation.upgrade("trash", record, Counter())

    def test_report_payload_rotation_keeps_sensitive_content_out_of_cleartext(self):
        from services import cartrust_store as reports
        payload = {"status": "completed", "nested": {"PreviousOwner1_ID": "canary"}}
        old = {"payload": reports.seal_payload(payload)}
        legacy = {"payload": payload}
        fc.KEYS.insert(0, os.urandom(32))
        for doc in (old, legacy):
            key_rotation.upgrade("cartrust_unmatched_callbacks", doc, Counter())
            self.assertNotIn("canary", str(doc))
        fc.KEYS.pop()
        for doc in (old, legacy):
            content = reports.payload_content(doc["payload"])
            self.assertEqual(content["nested"]["PreviousOwner1_ID"], "canary")

    def test_production_independence_is_checked_without_printing_secrets(self):
        active, old, field, factor = (Fernet.generate_key().decode() for _ in range(4))
        for name, value in (("IS_PRODUCTION", True), ("JWT_SECRET", active), ("JWT_PREVIOUS_SECRETS", [old]),
                            ("FIELD_ENCRYPTION_KEYS", [field]), ("MFA_ENCRYPTION_KEY", factor)):
            self.enterContext(patch.object(config, name, value))
        self.enterContext(patch.dict(os.environ, {"AI_TOKEN_ENCRYPTION_KEY": "", "PUBLIC_PDF_SECRET": "",
                                                 "TRADEAPP_ORIGIN_SECRET": "", "SECRET_KEY": ""}))
        keyrings.validate_keys()
        derived = keyrings._derive(old.encode(), b"tradeapp totp secret v1")
        for overlap in (field, field.replace("_", "/").replace("-", "+"), base64.b64encode(derived).decode()):
            with patch.object(config, "MFA_ENCRYPTION_KEY", factor + "," + overlap):
                with self.assertRaises(RuntimeError) as caught:
                    keyrings.validate_keys()
                self.assertNotIn(overlap, str(caught.exception))
        for name in ("PUBLIC_PDF_SECRET", "SECRET_KEY", "TRADEAPP_ORIGIN_SECRET", "AI_TOKEN_ENCRYPTION_KEY"):
            with patch.dict(os.environ, {name: old}), self.assertRaises(RuntimeError):
                keyrings.validate_keys()
