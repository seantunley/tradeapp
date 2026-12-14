"""Exercise only the neutral contract with in-memory test doubles. No external client."""
import unittest
from unittest.mock import MagicMock

from core.audit_anchor import RetainedStore, Unconfirmed, publish, snapshot

CHAIN = "a" * 64
NEW = "b" * 64


class AnchorTests(unittest.TestCase):
    def setUp(self):
        self.store = MagicMock(spec=RetainedStore)
        self.store.read_retained.return_value = [(5, CHAIN)]

    def test_absent_or_ambiguous_history_cannot_bootstrap_trust(self):
        for history in ([], [(5, CHAIN), (5, NEW)], [(5, CHAIN)] * 2, [(0, CHAIN)],
                        [(True, CHAIN)], [(5, "bad")], [(1, None)]):
            self.store.read_retained.return_value = history
            with self.assertRaises(Unconfirmed):
                snapshot(self.store)
        with self.assertRaises(Unconfirmed):
            publish(self.store, {}, {"n": 5, "chain": CHAIN})
        self.store.append_once.assert_not_called()

    def test_unchanged_verified_head_needs_no_write_or_extra_read(self):
        publish(self.store, snapshot(self.store), {"n": 5, "chain": CHAIN})
        self.store.read_retained.assert_called_once_with()
        self.store.append_once.assert_not_called()

    def test_cannot_replace_or_roll_back_a_verified_head(self):
        for head in ({"n": 4, "chain": NEW}, {"n": 5, "chain": NEW}, {"n": 6, "chain": "bad"}):
            with self.assertRaises(Unconfirmed):
                publish(self.store, {5: CHAIN}, head)
        self.store.append_once.assert_not_called()

    def test_append_minimum_data_and_confirm_full_history(self):
        head = {"n": 6, "chain": NEW, "other": "private"}
        self.store.read_retained.return_value = [(5, CHAIN), (6, NEW)]
        publish(self.store, {5: CHAIN}, head)
        self.store.append_once.assert_called_once_with(6, NEW)
        for incomplete in ([], [(5, CHAIN)], [(6, NEW)], [(5, NEW), (6, NEW)]):
            self.store.read_retained.return_value = incomplete
            with self.assertRaises(Unconfirmed):
                publish(self.store, {5: CHAIN}, head)

    def test_unconfirmed_retention_does_not_count_as_verified(self):
        self.store.read_retained.side_effect = Unconfirmed("retention unavailable")
        with self.assertRaises(Unconfirmed):
            publish(self.store, {5: CHAIN}, {"n": 6, "chain": NEW})
