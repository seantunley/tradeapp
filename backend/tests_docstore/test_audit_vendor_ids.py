"""DS-01 (5 December 2026 audit): an owner's ID number in a vendor report (OwnerID, PreviousOwnerID, ...) never
reaches the audit trail, whether the report is a dict, nested, a JSON string, or JSON text that doesn't parse. The
report itself is not changed: only the audit copy is redacted, so delivering the report to its dealer is unaffected.
JSON-looking text that can't be parsed, or is too long to parse, is withheld whole (fail closed)."""
import asyncio
import copy
import json
import logging

import asyncpg

CANARY = "8001015009087"  # a synthetic South African ID number


def _report():
    return {"ownership": {"OwnerID": CANARY, "OwnerSurname": "Canary", "PreviousOwnerID": CANARY,
                          "history": [{"PreviousOwner1_ID": CANARY, "PreviousOwnerDate": "2020-01-01"}]},
            "IDNumber": CANARY, "vin": "WVWZZZ1KZAW000001"}


def test_owner_ids_never_reach_the_audit_trail():
    import governance
    report = _report()
    as_text = json.dumps(report)
    sub = {"id": "sub-1", "dealership_id": "D1", "cartrust_report": report, "callback_raw": as_text,
           "callback_cut": as_text[:-20], "nested_text": json.dumps({"payload": as_text})}
    kept = copy.deepcopy(sub)
    entries = governance.change_entries("submissions", "insert", [(None, sub)])
    entries += governance.change_entries("submissions", "update",
                                         [({"id": "sub-1", "callback_raw": "{}"}, {"id": "sub-1", "callback_raw": as_text})])
    assert len(entries) == 2
    assert CANARY not in json.dumps(entries)
    assert sub == kept                                        # the stored report is untouched: only the copy is redacted
    doc = entries[0]["document"]
    assert doc["cartrust_report"]["vin"] == "WVWZZZ1KZAW000001"   # the rest of the report is still recorded
    assert json.loads(doc["callback_raw"])["ownership"]["OwnerSurname"] == "Canary"


def test_json_text_that_does_not_parse_is_withheld_whole():
    import governance
    cut_inside_the_id = '{"vin": "WVW", "OwnerID": "' + CANARY[:9]                    # no closing quote
    escaped_key = '{"\\u004fwnerID": "' + CANARY + '", "vin": "WVW"'                  # O is "O"; cut short
    nested_broken = '{"payload": "{\\"OwnerID\\": \\"' + CANARY + '\\", \\"vin\\": \\"W'   # escaped JSON in broken JSON
    deep = "[" * 100_000 + '{"OwnerID": "' + CANARY + '"}' + "]" * 100_000              # too deep for the parser
    python_repr = str({"OwnerID": CANARY})                                              # {'OwnerID': ...}: not JSON
    unquoted = "{OwnerID: " + CANARY + "}"                                              # a key without quotes
    java_map = "  {OwnerID=" + CANARY + "}"                                             # Map.toString, leading spaces
    for text in (cut_inside_the_id, escaped_key, nested_broken, deep, python_repr, unquoted, java_map):
        out = governance.sanitize({"raw": text})["raw"]
        assert CANARY[:6] not in out and out.startswith("[unparsed JSON text withheld"), out[:80]
    valid_escaped = '{"\\u004fwnerID": "' + CANARY + '"}'                                # parses: the key rule applies
    assert json.loads(governance.sanitize(valid_escaped)) == {"OwnerID": "[REDACTED]"}


def test_arrays_that_start_with_a_number_null_or_boolean_are_checked_too():
    import governance
    for first in ("1", "-2.5", "null", "true", "false", '"x"', "[]", "{}"):
        valid = " [" + first + ', {"OwnerID": "' + CANARY + '", "vin": "WVW"}]'
        out = governance.sanitize(valid)
        assert CANARY not in out and json.loads(out)[1] == {"OwnerID": "[REDACTED]", "vin": "WVW"}, valid
        cut = valid[:-12]                                                                 # cut inside the object
        out = governance.sanitize({"raw": cut})["raw"]
        assert CANARY[:6] not in out and out.startswith("[unparsed JSON text withheld"), cut


def test_large_json_text_is_withheld_without_parsing(monkeypatch):
    import governance
    calls = []
    monkeypatch.setattr(governance.json, "loads", lambda *a, **k: calls.append(1) or {})
    big = '{"OwnerID": "' + CANARY + '", "pad": "' + "x" * governance.MAX_JSON_TEXT + '"}'
    out = governance.sanitize(big)
    assert out.startswith("[JSON text withheld") and CANARY not in out and not calls


def test_ordinary_ids_and_json_text_are_left_alone():
    import governance
    plain = {"id": "u1", "dealership_id": "D1", "dealer_id": "u2", "note": "[draft] see {ref}", "list": "[1, 2]",
             "cut": "[1, 2, 3", "empty": "", "spaces": "   "}
    assert governance.sanitize(plain) == plain                    # no quote, colon or equals sign: can't hold a key


class _RefusingTrail:
    """An audit collection behind an append-only guard (#284/#303): reads work, every UPDATE is refused."""

    def __init__(self, entries):
        self.entries, self.updates = entries, 0

    def find(self, *_a, **_k):
        entries = self.entries

        class _Cursor:
            async def to_list(self, _n):
                return [dict(e) for e in entries]
        return _Cursor()

    async def update_one(self, *_a, **_k):
        self.updates += 1
        raise asyncpg.exceptions.InsufficientPrivilegeError(
            "The audit trail is append-only: UPDATE on audit_events refused. Use core.audit_integrity.maintenance().")


def test_a_refused_rewrite_never_stops_start_up(caplog, monkeypatch):
    """The rewrite goes through audit maintenance (#303). Where that is refused (a role that may not run it, #325),
    start-up goes on: one warning, nothing rewritten, and the entries stay for a later start."""
    import contextlib
    import governance
    from core import audit_integrity

    @contextlib.asynccontextmanager
    async def refused(_db, _reason):
        raise asyncpg.exceptions.InsufficientPrivilegeError("permission denied for table audit_events")
        yield  # pragma: no cover
    monkeypatch.setattr(audit_integrity, "maintenance", refused)
    trail = _RefusingTrail([{"id": f"e{i}", "changes": {"OwnerID": [None, CANARY]}} for i in range(3)])
    with caplog.at_level(logging.WARNING, logger="governance"):
        done = asyncio.run(governance.scrub_history({governance.AUDIT_COLLECTION: trail}))
    assert done == 0 and trail.updates == 0                      # never went round maintenance
    assert "InsufficientPrivilegeError" in caplog.text and "3 older entries" in caplog.text and "maintenance" in caplog.text
    assert CANARY not in caplog.text
