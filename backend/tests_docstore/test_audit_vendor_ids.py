"""DS-01 (5 December 2026 audit): an owner's ID number in a vendor report (OwnerID, PreviousOwnerID, ...) never
reaches the audit trail, whether the report is a dict, nested, a JSON string, or a JSON string cut short. The report
itself is not changed: only the audit copy is redacted, so delivering the report to its dealer is unaffected."""
import copy
import json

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


def test_ordinary_ids_and_json_text_are_left_alone():
    import governance
    plain = {"id": "u1", "dealership_id": "D1", "dealer_id": "u2", "note": "[draft] see {ref}", "list": "[1, 2]"}
    assert governance.sanitize(plain) == plain
