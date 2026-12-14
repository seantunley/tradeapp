"""Versioned, independently retained anchors. No provider or database required."""
from datetime import datetime, timedelta, timezone
from io import BytesIO
import unittest
from unittest.mock import MagicMock

from core.audit_anchor import Store, Unconfirmed

CHAIN = "a" * 64
NEW = "b" * 64


class AnchorTests(unittest.TestCase):
    def setUp(self):
        self.client = MagicMock()
        self.store = Store(self.client, "example", "123456789012", "test")
        self.version = {"Key": f"audit/test/{5:019d}-{CHAIN}.txt", "VersionId": "one", "IsLatest": True}
        self.page = {"Versions": [self.version]}
        self.client.get_paginator.return_value.paginate.return_value = [self.page]
        self.obj = {"Body": BytesIO(f"5:{CHAIN}".encode()), "VersionId": "one", "ObjectLockMode": "COMPLIANCE",
                    "ObjectLockRetainUntilDate": datetime.now(timezone.utc) + timedelta(days=30)}
        self.client.get_object.return_value = self.obj

    def test_empty_or_deleted_history_never_seeds_itself(self):
        for pages in ([{}], [self.page, {"DeleteMarkers": [{"Key": "old"}]}], [self.page, self.page]):
            self.client.get_paginator.return_value.paginate.return_value = pages
            with self.assertRaises(Unconfirmed):
                self.store.read()
        self.client.put_object.assert_not_called()

    def test_valid_lock_read_is_immutable_and_unchanged_head_costs_no_write(self):
        anchors = self.store.read()
        self.assertEqual(anchors, {5: CHAIN})
        self.store.publish(anchors, {"n": 5, "chain": CHAIN})
        self.client.put_object.assert_not_called()
        self.assertTrue(self.obj["Body"].closed)
        self.assertEqual(self.client.get_object.call_args.kwargs["VersionId"], "one")

    def test_missing_version_expiry_bypassable_lock_and_wrong_body_fail(self):
        for change in ({"VersionId": "other"}, {"ObjectLockMode": "GOVERNANCE"},
                       {"ObjectLockRetainUntilDate": datetime.now(timezone.utc) + timedelta(hours=12)},
                       {"Body": BytesIO(f"5:{NEW}".encode())}):
            self.client.get_object.return_value = {**self.obj, "Body": BytesIO(f"5:{CHAIN}".encode()), **change}
            with self.assertRaises(Unconfirmed):
                self.store.read()

    def test_newer_head_only_conditional_write_and_independent_confirmation_required(self):
        for bad in ({"n": 4, "chain": NEW}, {"n": 5, "chain": NEW}):
            with self.assertRaises(Unconfirmed):
                self.store.publish({5: CHAIN}, bad)
        self.client.put_object.assert_not_called()
        with self.assertRaises(Unconfirmed):  # success from PUT alone cannot count
            self.store.publish({5: CHAIN}, {"n": 6, "chain": NEW})
        args = self.client.put_object.call_args.kwargs
        self.assertEqual(args["IfNoneMatch"], "*")
        self.assertEqual(args["Body"], f"6:{NEW}".encode())
        self.assertEqual(args["Key"], f"audit/test/{6:019d}-{NEW}.txt")
        self.page["Versions"].append({"Key": args["Key"], "VersionId": "two", "IsLatest": True})
        self.client.get_object.return_value = {**self.obj, "VersionId": "two", "Body": BytesIO(args["Body"])}
        self.store.publish({5: CHAIN}, {"n": 6, "chain": NEW})
