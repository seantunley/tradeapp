"""The admin Submissions queue's states and a car's records (#1126): one state per car from the dealer app's model, a
count for each, and the Documents tab's metadata (never a PDF, a seal or a link's secret)."""
from datetime import datetime, timedelta, timezone

import pytest

from test_api_core import RECENT, URL, auth, run

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")


def _ago(days):
    return (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()


def test_each_queue_state_has_its_cars_and_its_count(monkeypatch):
    async def scenario(api, tokens, db):
        await db.submissions.delete_many({})
        car = {"dealership_id": "DA", "dealer_id": "ua", "status": "priced", "created_at": RECENT, "tu_values_trade": 600000,
               "company_name": "A Motors", "submitted_by_name": "Sipho Dlamini", "reference": "TA-1"}
        await db.submissions.insert_many([
            {**car, "id": "live"},
            {**car, "id": "live30", "created_at": _ago(20), "feed_days": 30},
            {**car, "id": "no-tu", "tu_values_trade": None},                      # live, and needs attention
            {**car, "id": "out", "created_at": _ago(20)},                          # out of the 14 days, no outcome
            {**car, "id": "declined", "status": "declined"},                       # no outcome, "Check valuation"
            {**car, "id": "done", "deal": {"done": True, "buyer": {"kind": "outside"}, "sale_price_zar": 1}},
            {**car, "id": "lost", "deal": {"done": False, "no_deal_reason": "price"}},
            {**car, "id": "done-no-tu", "tu_values_trade": None, "deal": {"done": True}},  # finished: no attention
            {**car, "id": "old", "created_at": "2000-01-01T00:00:00+00:00"},      # archived
            {**car, "id": "old-no-tu", "created_at": "2000-01-01T00:00:00+00:00", "tu_values_trade": None},
            {**car, "id": "withdrawn", "retracted": True},
        ])
        await db.cover_offers.insert_many([
            {"id": "c1", "submission_id": "live", "price_zar": 650000, "status": "active", "agent_user_id": "ub", "created_at": RECENT},
            {"id": "c2", "submission_id": "live", "price_zar": 640000, "status": "active", "agent_user_id": "ub", "created_at": RECENT},
            {"id": "c3", "submission_id": "live", "price_zar": 700000, "status": "declined", "agent_user_id": "ub", "created_at": RECENT},
        ])
        headers = auth(tokens["admin"])
        counts = (await api.get("/api/admin/submissions/counts", headers=headers)).json()
        page = (await api.get("/api/admin/submissions", headers=headers)).json()
        ids = {}
        for state in ("live", "no_outcome", "done", "nodeal", "archived", "attention"):
            got = await api.get(f"/api/admin/submissions?state={state}", headers=headers)
            assert got.status_code == 200
            ids[state] = sorted(row["id"] for row in got.json()["submissions"])
            assert got.json()["state_counts"] == counts["state_counts"]
        by_bucket = (await api.get("/api/admin/submissions?bucket=archived", headers=headers)).json()
        both = (await api.get("/api/admin/submissions?bucket=archived&state=live", headers=headers)).json()
        bad = await api.get("/api/admin/submissions?state=waiting", headers=headers)
        paged = (await api.get("/api/admin/submissions?state=live&limit=2", headers=headers)).json()
        return counts, page, ids, by_bucket, both, bad, paged

    counts, page, ids, by_bucket, both, bad, paged = run(monkeypatch, scenario)
    assert ids == {"live": ["live", "live30", "no-tu"], "no_outcome": ["declined", "out"], "done": ["done", "done-no-tu"], "nodeal": ["lost"],
                   "archived": ["old", "old-no-tu"], "attention": ["declined", "no-tu"]}
    assert counts["state_counts"] == {"live": 3, "no_outcome": 2, "done": 2, "nodeal": 1, "archived": 2, "attention": 2}
    # The Overview's rows: why each car needs attention, never a finished or archived car (#1126).
    assert counts["attention_reasons"] == page["attention_reasons"] == {"no_value": 1, "check": 1}
    # The old buckets are as they were: the same keys, the same meaning.
    assert set(counts["counts"]) == {"incoming", "priced", "archived", "retracted"}
    assert counts["counts"]["archived"] == 2 and counts["counts"]["retracted"] == 1
    assert counts["counts"] == page["counts"] and page["state_counts"] == counts["state_counts"]
    assert sorted(r["id"] for r in by_bucket["submissions"]) == ["old", "old-no-tu"]
    assert both["submissions"] == []
    assert bad.status_code == 422
    assert len(paged["submissions"]) == 2 and paged["has_more"]
    rows = {r["id"]: r for r in page["submissions"]}
    live = rows["live"]
    assert (live["state"], live["attention"], rows["no-tu"]["attention"], rows["withdrawn"]["state"]) == ("live", False, True, None)
    assert live["dealership_name"] == "A Motors" and live["submitter_name"] == "Sipho Dlamini" and live["reference"] == "TA-1"
    assert live["cover_count"] == 3 and live["top_cover_zar"] == 650000 and live["highest_cover_zar"] == 650000
    assert live["can_place_cover"] is True and live["feed_until"] and live["tu_values_trade"] == 600000
    assert rows["live30"]["can_place_cover"] is True and rows["out"]["can_place_cover"] is False
    assert rows["done"]["outcome"] == {"done": True, "buyer_kind": "outside", "no_deal_reason": None}
    assert rows["lost"]["outcome"] == {"done": False, "buyer_kind": None, "no_deal_reason": "price"}
    assert live["outcome"] == {"done": None, "buyer_kind": None, "no_deal_reason": None}


def test_records_are_admin_only_and_missing_cars_are_404(monkeypatch):
    async def scenario(api, tokens, db):
        url = "/api/admin/submissions/sub-b/records"
        return [(await api.get(url, headers=auth(tokens[who]))).status_code for who in ("a", "b")] + [
            (await api.get(url)).status_code,
            (await api.get("/api/admin/submissions/nope/records", headers=auth(tokens["admin"]))).status_code,
            (await api.get(url, headers=auth(tokens["admin"]))).status_code]

    assert run(monkeypatch, scenario) == [403, 403, 401, 404, 200]


def test_records_list_documents_charges_shares_and_lookups_without_pdfs_or_secrets(monkeypatch):
    async def scenario(api, tokens, db):
        vin = "WVWZZZ1KZAW000009"
        await db.submissions.insert_one({
            "id": "c1", "dealership_id": "DA", "dealer_id": "ua", "company_name": "A Motors", "vin": vin, "status": "priced",
            "created_at": RECENT, "tu_quote_id": "q1", "id_number": "8001015009087",
            "tu_values_attempt": {"at": _ago(0.1), "trade": 658200, "retail": 741500, "mm_used": "29035470"},
            "tu_values_failure": {"at": _ago(3), "count": 1},
            "reports": {"kredo_cartrust": {"ack": {"client_guid": "g1"}, "owners": ["Secret Owner"]}}})
        secret = "SEALED-PDF-BYTES"
        doc = {"submission_id": "c1", "sha256": "abc", "size_bytes": 1234, "stored": {"pdf_b64": secret}, "requested_by": {"id": "ua"}}
        await db.stored_documents.insert_many([
            {**doc, "id": "d1", "kind": "valuation", "audience": "owner", "version": 1, "created_at": _ago(2)},
            {**doc, "id": "d2", "kind": "valuation", "audience": "owner", "version": 2, "created_at": _ago(1)},
            {**doc, "id": "d3", "kind": "valuation:customer-offer", "audience": "owner", "version": 1, "created_at": _ago(0.5)},
            {**doc, "id": "d4", "kind": "valuation:dealer-file", "audience": "owner", "version": 1, "created_at": _ago(0.4)},
            {**doc, "id": "d5", "kind": "valuation", "audience": "agent:ub", "version": 1, "created_at": _ago(0.3)},
            {**doc, "id": "d6", "kind": "valuation", "audience": "agent:gone", "version": 1, "created_at": _ago(0.2)},
            {**doc, "id": "other", "submission_id": "sub-b", "kind": "valuation", "audience": "owner", "version": 9,
             "created_at": _ago(0.1)}])
        await db.report_orders.insert_one({"id": "o1", "submission_id": "c1", "type": "vin_history"})
        await db.dealer_groups.insert_one({"id": "G1", "name": "Group One", "dealership_ids": ["DA"]})
        charge = {"dealership_id": "DA", "status": "pending", "actor_id": "ua"}
        await db["billing_charges"].insert_many([
            {**charge, "_id": "trust:c1", "id": "trust:c1", "item": "trust_report", "payer": "dlr-DA", "at": _ago(2)},
            {**charge, "_id": "report:o1", "id": "report:o1", "item": "accident_report", "payer": "dlr-DA", "at": _ago(1)},
            {**charge, "_id": "report:g1", "id": "report:g1", "item": "ownership_report", "payer": "grp-G1", "at": _ago(3)},
            {**charge, "_id": "trust:sub-b", "id": "trust:sub-b", "item": "trust_report", "payer": "dlr-DB", "at": _ago(1)}])
        await db.share_links.insert_many([
            {"id": "hash-live", "submission_id": "c1", "created_at": _ago(0.2), "expires_at": (datetime.now(timezone.utc) + timedelta(hours=5)).isoformat(),
             "shared_by": {"phone": "0821234567"}},
            {"id": "hash-old", "submission_id": "c1", "created_at": _ago(2), "expires_at": _ago(1)},
            {"id": "hash-other", "submission_id": "sub-b", "created_at": _ago(0.1), "expires_at": _ago(0)}])
        log = {"vin": vin, "user_email": "sipho@example.com", "user_name": "Sipho Dlamini"}
        await db.tu_lookup_log.insert_many([
            {**log, "id": "q1", "timestamp": _ago(1), "fetched_at": _ago(1), "trade": 640000, "retail": 700000},
            {**log, "id": "q0", "timestamp": _ago(2), "fetched_at": _ago(2), "trade": None, "retail": None, "result_code": "MSG039",
             "mm_used": None},  # recorded as asked by the VIN (#1122)
            {"id": "q9", "vin": "OTHERVIN00000000", "timestamp": _ago(0.1), "trade": 1}])
        got = await api.get("/api/admin/submissions/c1/records", headers=auth(tokens["admin"]))
        await db.share_links.insert_many([{"id": f"bulk{i}", "submission_id": "sub-b", "created_at": _ago(1 + i / 1000),
                                           "expires_at": _ago(0)} for i in range(105)])
        newest = _ago(0.01)  # stored last, so an unsorted read capped first would drop it
        await db.share_links.insert_one({"id": "bulk-new", "submission_id": "sub-b", "created_at": newest, "expires_at": _ago(0)})
        capped = (await api.get("/api/admin/submissions/sub-b/records", headers=auth(tokens["admin"]))).json()
        return got, capped, newest

    got, capped, newest = run(monkeypatch, scenario)
    assert got.status_code == 200
    body = got.json()
    assert set(body) == {"documents", "charges", "shares", "tu_lookups"}

    docs = body["documents"]
    assert [(d["kind"], d["edition"], d["audience"], d["for_name"], d["version"], d["versions"]) for d in docs] == [
        ("valuation", "standard", "agent", None, 1, 1),                  # a covering dealer whose user is gone
        ("valuation", "standard", "agent", "B Motors", 1, 1),            # agent:ub -> that dealer's dealership
        ("valuation", "dealer-file", "owner", "A Motors", 1, 1),
        ("valuation", "customer-offer", "owner", "A Motors", 1, 1),
        ("valuation", "standard", "owner", "A Motors", 2, 2)]
    assert all(set(d) == {"kind", "edition", "audience", "for_name", "version", "versions", "created_at", "size_bytes"}
               and d["size_bytes"] == 1234 for d in docs)

    charges = body["charges"]
    assert [(c["item"], c["payer_name"]) for c in charges] == [
        ("Accident and claims history report", "A Motors"), ("Trust Report fee", "A Motors"),
        ("Ownership history report", "Group One")]
    assert all(set(c) == {"item", "at", "payer_name"} for c in charges)

    shares = body["shares"]
    assert [s["status"] for s in shares] == ["active", "expired"]
    assert all(set(s) == {"created_at", "expires_at", "status"} for s in shares)

    lookups = body["tu_lookups"]
    assert [(x["by"], x["mm_used"], x["result"], x["trade_zar"], x["who"]) for x in lookups] == [
        ("mm_code", "29035470", "found", 658200, None),   # the car's own last answer (carries mm_used with #1122)
        (None, None, "found", 640000, "Sipho Dlamini"),   # the quote it was valued at, from before mm_used: unknown
        ("vin", None, "no_match", None, "Sipho Dlamini"),  # recorded as by the VIN
        (None, None, "error", None, None)]                # a failure from before #1182: unknown (#1182)
    assert all(x["at"] for x in lookups)

    # Never a PDF, a seal, a link's secret, an ID number, a contact detail or another car's rows.
    text = got.text
    for leak in ("SEALED-PDF-BYTES", "pdf_b64", "stored", "hash-live", "0821234567", "8001015009087", "Secret Owner",
                 "sipho@example.com", "sha256", "OTHERVIN", "sub-b"):
        assert leak not in text, leak
    assert len(capped["shares"]) == 100 and len(capped["documents"]) == 1 and capped["charges"][0]["item"] == "Trust Report fee"
    assert capped["shares"][0]["created_at"] == newest


def test_a_car_valued_before_answers_were_kept_still_lists_its_lookup(monkeypatch):
    """The TransUnion card says when the car was looked up; the lookups list must not say there was none (#1126)."""
    async def scenario(api, tokens, db):
        await db.submissions.insert_one({"id": "older", "dealership_id": "DA", "dealer_id": "ua", "created_at": RECENT,
                                         "vin": "AHTKB3CD702600001", "tu_values_trade": 493510, "tu_values_retail": 509654,
                                         "tu_values_fetched_at": "2026-12-03T18:45:00+00:00"})
        return (await api.get("/api/admin/submissions/older/records", headers=auth(tokens["admin"]))).json()

    lookups = run(monkeypatch, scenario)["tu_lookups"]
    assert [(x["at"], x["result"], x["trade_zar"], x["by"]) for x in lookups] == [
        ("2026-12-03T18:45:00+00:00", "found", 493510, None)]  # how it was found was never recorded (#1182)


def test_the_valuations_own_row_takes_the_way_the_car_records(monkeypatch):
    """#1184: the row added for a valuation whose lookup isn't in the log says how it was found when the car records it
    (`tu_values_found_by`), and stays unknown when it doesn't or holds something else."""
    async def scenario(api, tokens, db):
        base = {"dealership_id": "DA", "dealer_id": "ua", "created_at": RECENT, "tu_values_trade": 493510,
                "tu_values_fetched_at": "2026-12-03T18:45:00+00:00"}
        await db.submissions.insert_many([
            {**base, "id": "w-code", "vin": "AHTKB3CD702600011", "tu_values_found_by": "mm_code"},
            {**base, "id": "w-vin", "vin": "AHTKB3CD702600012", "tu_values_found_by": "vin"},
            {**base, "id": "w-odd", "vin": "AHTKB3CD702600013", "tu_values_found_by": "guess"},
            {**base, "id": "w-none", "vin": "AHTKB3CD702600014"}])
        headers = auth(tokens["admin"])
        return {i: (await api.get(f"/api/admin/submissions/{i}/records", headers=headers)).json()["tu_lookups"]
                for i in ("w-code", "w-vin", "w-odd", "w-none")}

    got = run(monkeypatch, scenario)
    assert {i: [(x["by"], x["mm_used"], x["trade_zar"]) for x in rows] for i, rows in got.items()} == {
        "w-code": [("mm_code", None, 493510)], "w-vin": [("vin", None, 493510)],
        "w-odd": [(None, None, 493510)], "w-none": [(None, None, 493510)]}


def test_a_newer_answer_without_a_price_needs_attention_in_the_list_and_the_counts(monkeypatch):
    """Review of ff0dc0aa: the older R215,000 is kept by design, but a newer MSG039 means no current TransUnion value."""
    async def scenario(api, tokens, db):
        await db.submissions.delete_many({})
        valued, later = _ago(3), _ago(1)
        car = {"dealership_id": "DA", "dealer_id": "ua", "status": "priced", "created_at": RECENT, "tu_values_trade": 215000,
               "tu_values_fetched_at": valued}
        stale = {"at": later, "trade": None, "retail": None, "list_price": None, "result_code": "MSG039"}
        await db.submissions.insert_many([
            {**car, "id": "stale", "tu_values_attempt": stale},
            {**car, "id": "stale-done", "tu_values_attempt": stale, "deal": {"done": True}},   # finished: no attention
            {**car, "id": "current", "tu_values_attempt": {**stale, "at": _ago(5)}},           # the valuation is newer
            {**car, "id": "priced-again", "tu_values_attempt": {**stale, "trade": 220000}}])
        headers = auth(tokens["admin"])
        counts = (await api.get("/api/admin/submissions/counts", headers=headers)).json()["state_counts"]
        listed = (await api.get("/api/admin/submissions?state=attention", headers=headers)).json()
        paged = (await api.get("/api/admin/submissions?limit=10", headers=headers)).json()      # the page read, not the snapshot
        return counts, listed, paged

    counts, listed, paged = run(monkeypatch, scenario)
    assert [r["id"] for r in listed["submissions"]] == ["stale"] and counts["attention"] == listed["state_counts"]["attention"] == 1
    assert {r["id"]: r["attention"] for r in paged["submissions"]} == {
        "stale": True, "stale-done": False, "current": False, "priced-again": False}


def test_the_queue_and_its_csv_show_only_the_trade_value_that_stands(monkeypatch):
    """Review of efdd590e: an older R200,000 trade followed by a newer answer without a price has no current trade
    value, in every read the queue and its CSV use; the stored figure is kept as it is."""
    async def scenario(api, tokens, db):
        await db.submissions.delete_many({})
        car = {"dealership_id": "DA", "dealer_id": "ua", "status": "priced", "created_at": RECENT, "tu_values_trade": 200000,
               "tu_values_fetched_at": _ago(3)}
        await db.submissions.insert_many([
            {**car, "id": "superseded", "tu_values_attempt": {"at": _ago(1), "trade": None, "retail": None, "list_price": None}},
            {**car, "id": "stands", "tu_values_attempt": {"at": _ago(5), "trade": None, "retail": None, "list_price": None}}])
        headers = auth(tokens["admin"])
        reads = {}
        for name, url in (("snapshot", "/api/admin/submissions?state=live"), ("page", "/api/admin/submissions?state=live&limit=40"),
                          ("csv", "/api/admin/submissions?state=live&omit_images=1")):
            reads[name] = {r["id"]: (r["tu_trade_current"], r["tu_values_trade"])
                           for r in (await api.get(url, headers=headers)).json()["submissions"]}
        reasons = (await api.get("/api/admin/submissions/counts", headers=headers)).json()["attention_reasons"]
        return reads, reasons

    reads, reasons = run(monkeypatch, scenario)
    for name, rows in reads.items():
        assert rows == {"superseded": (None, 200000), "stands": (200000, 200000)}, name
    assert reasons == {"no_value": 1, "check": 0}


def test_lookups_list_a_quote_once_name_no_contact_and_tell_no_car_from_no_price(monkeypatch):
    """Review of ff0dc0aa: the accepted quote and the car's copy of its time are one lookup; a name that is an email is
    not shown; a recognised car without trade or retail is not "no car"."""
    async def scenario(api, tokens, db):
        base = {"dealership_id": "DA", "dealer_id": "ua", "created_at": RECENT}
        quoted = datetime(2026, 12, 10, 9, 0, 0, 1000, tzinfo=timezone.utc)
        await db.tu_lookup_log.insert_many([
            {"id": "qa", "vin": "AHTKB3CD702600002", "fetched_at": quoted.isoformat(), "timestamp": quoted + timedelta(milliseconds=4),
             "trade": 300000, "retail": 340000, "user_name": "dealer@example.com"},
            {"id": "qb", "vin": "AHTKB3CD702600003", "fetched_at": _ago(2), "timestamp": datetime.now(timezone.utc) - timedelta(days=2),
             "trade": None, "retail": None, "list_price": 610000, "mm_code": "29035470", "result_code": "MSG000",
             "user_name": "+27 82 123 4567"},
            {"id": "qc", "vin": "AHTKB3CD702600003", "fetched_at": _ago(3), "timestamp": datetime.now(timezone.utc) - timedelta(days=3),
             "trade": None, "retail": None, "result_code": "MSG039", "user_name": "Thandi Mokoena"}])
        # Valued with quote qa: the car carries the quote's `timestamp`, 4 ms after its `fetched_at`.
        await db.submissions.insert_many([
            {**base, "id": "quoted", "vin": "AHTKB3CD702600002", "tu_quote_id": "qa", "tu_values_trade": 300000,
             "tu_values_fetched_at": (quoted + timedelta(milliseconds=4)).isoformat()},
            {**base, "id": "unquoted", "vin": "AHTKB3CD702600003"}])
        headers = auth(tokens["admin"])
        return [(await api.get(f"/api/admin/submissions/{i}/records", headers=headers)).json()["tu_lookups"]
                for i in ("quoted", "unquoted")]

    quoted, unquoted = run(monkeypatch, scenario)
    assert [(x["result"], x["trade_zar"], x["who"]) for x in quoted] == [("found", 300000, None)]  # once; the email dropped
    assert [(x["result"], x["mm_code"], x["who"]) for x in unquoted] == [
        ("no_price", "29035470", None),             # recognised, no trade or retail yet; a phone number isn't a name
        ("no_match", None, "Thandi Mokoena")]


def test_earlier_valuations_carry_the_highest_standing_cover_in_one_bounded_read(monkeypatch):
    """#1126 review: a VIN with many earlier valuations. Each match gets its highest cover that is not declined or
    cancelled, from one read of two fields; the agents' names are not looked up for the compare card."""
    import time
    vin = "WVWZZZ1KZAW000777"

    async def scenario(api, tokens, db):
        car = {"vin": vin, "dealership_id": "DA", "dealer_id": "ua", "status": "priced", "created_at": RECENT}
        await db.submissions.insert_many([{**car, "id": "now"}] + [{**car, "id": f"m{i}"} for i in range(60)])
        await db.cover_offers.insert_many([
            {"id": f"c{i}-{j}", "submission_id": f"m{i}", "agent_user_id": "ub", "created_at": RECENT,
             "price_zar": 100000 + 1000 * j, "status": "declined" if j == 19 else "closed" if j % 2 else "active"}
            for i in range(60) for j in range(20)])
        user_reads = 0
        users_find = db.users.find

        def counting(*a, **k):
            nonlocal user_reads
            user_reads += 1
            return users_find(*a, **k)
        monkeypatch.setattr(db.users, "find", counting)
        started = time.perf_counter()
        r = await api.get("/api/admin/submissions/now/vin-history", headers=auth(tokens["admin"]))
        took = time.perf_counter() - started
        return r, user_reads, took

    r, user_reads, took = run(monkeypatch, scenario)
    print(f"vin-history, 50 matches x 20 covers: {took * 1000:.0f} ms, {len(r.content)} bytes")
    assert r.status_code == 200, r.text
    matches = r.json()["matches"]
    assert len(matches) == 50                                              # the route's own cap
    assert all(m["highest_cover_zar"] == 118000 for m in matches)          # 119 000 was declined
    assert user_reads == 0


def test_earlier_valuations_are_found_in_postgres_whatever_the_case(monkeypatch, sent):
    """The VIN is compared in Postgres and only the matches are read (#1444); a match's photos stay signed links."""
    from core import photo_store
    vin, digest = "WVWZZZ1KZAW000778", "a" * 40

    async def scenario(api, tokens, db):
        car = {"vin": vin, "dealership_id": "DA", "dealer_id": "ua", "status": "priced", "created_at": RECENT}
        await db.submissions.insert_many([
            {**car, "id": "now", "vin": f" {vin} "}, {**car, "id": "lower", "vin": vin.lower(), "created_at": _ago(9)},
            {**car, "id": "newer"}, {**car, "id": "longer", "vin": vin + "9"}, {**car, "id": "alone", "vin": "WVWZZZ1KZAW000779"}])
        entry = {"original": {"key": f"original/{digest}", "prefix": "data:image/jpeg;base64,", "type": "image/jpeg"},
                 "display": {"key": f"display/{digest}", "type": "image/webp", "w": 16, "h": 12}}
        await db[photo_store.MEDIA].insert_one({"id": "lower", "photos": {"slots": {"front": entry}}})
        out = []
        for sid in ("now", "alone"):
            for _ in range(2):  # the second finds the tables open
                sent.clear()
                got = await api.get(f"/api/admin/submissions/{sid}/vin-history", headers=auth(tokens["admin"]))
            out.append((got.json(), len(sent)))
        return *out, (await api.get("/api/admin/submissions/gone/vin-history", headers=auth(tokens["admin"]))).status_code

    (found, trips), (alone, once), missing = run(monkeypatch, scenario)
    assert [m["id"] for m in found["matches"]] == ["newer", "lower"] and found["vin"] == vin
    assert found["matches"][0]["photos"] is None
    assert f"/photos/{digest}?access_token=" in str(found["matches"][1]["photos"])
    assert alone == {"vin": "WVWZZZ1KZAW000779", "matches": [], "match_count": 0}
    assert missing == 404 and trips == 3 and once == 2, (trips, once)


def test_the_whole_queue_never_carries_photos_and_a_row_can_ask_for_its_own(monkeypatch):
    """Up to 4,000 photos came in one answer, for the phone list and every cockpit search (#1459)."""
    import docstore
    photo = "data:image/jpeg;base64,QQ=="

    async def scenario(api, tokens, db):
        await db.submissions.delete_many({})
        await db.submissions.insert_many([
            {"id": f"p{i}", "dealership_id": "DA", "dealer_id": "ua", "status": "priced", "created_at": RECENT,
             "tu_values_trade": 1, "thumbnail": photo} for i in range(3)])
        headers, reads, find = auth(tokens["admin"]), [], docstore.Collection.find

        def spy(self, flt=None, projection=None, *a, **k):
            if self.name == "submissions":
                reads.append("thumbnail" in (projection or {"thumbnail": 1}))
            return find(self, flt, projection, *a, **k)
        monkeypatch.setattr(docstore.Collection, "find", spy)
        for query in ("", "?state=live", "?bucket=priced", "?omit_images=1", "?state=live&omit_images=1"):
            reads.clear()
            rows = (await api.get("/api/admin/submissions" + query, headers=headers)).json()["submissions"]
            assert len(rows) == 3 and all(r["front_photo"] is None and r["thumbnail_pending"] for r in rows), query
            assert reads == [False], query  # one read of the queue, no photo in it
        page = (await api.get("/api/admin/submissions?state=live&limit=2", headers=headers)).json()["submissions"]
        assert [r["front_photo"] for r in page] == [photo, photo] and "thumbnail_pending" not in page[0]

        url = "/api/admin/submissions/photos?ids=p0&ids=p2&ids=gone"
        got = await api.get(url, headers=headers)
        assert sorted((r["id"], r["thumbnail"]) for r in got.json()["submissions"]) == [("p0", photo), ("p2", photo)]
        many = "/api/admin/submissions/photos?" + "&".join(["ids=x"] * 13)
        return [(await api.get(u, headers=h)).status_code for u, h in (
            (url, auth(tokens["a"])), (url, None), (many, headers), ("/api/admin/submissions/photos", headers))]

    assert run(monkeypatch, scenario) == [403, 401, 422, 422]


def test_an_imported_cars_photo_link_shows_the_same_with_a_page_and_on_its_own(monkeypatch):
    """PR 1461 review: imported cars keep an https link as their list photo. Only a link to an allowed host is sent."""
    monkeypatch.setenv("IMAGE_URL_HOSTS", "photos.example")
    photos = {"ours": "https://photos.example/a.jpg", "other": "https://other.example/a.jpg",
              "plain": "http://photos.example/a.jpg", "none": None, "data": "data:image/jpeg;base64,QQ=="}

    async def scenario(api, tokens, db):
        await db.submissions.delete_many({})
        await db.submissions.insert_many([
            {"id": name, "dealership_id": "DA", "dealer_id": "ua", "status": "priced", "created_at": RECENT,
             "tu_values_trade": 1, "thumbnail": photo} for name, photo in photos.items()])
        headers = auth(tokens["admin"])
        page = (await api.get("/api/admin/submissions?limit=10", headers=headers)).json()["submissions"]
        whole = (await api.get("/api/admin/submissions", headers=headers)).json()["submissions"]
        asked = (await api.get("/api/admin/submissions/photos?" + "&".join("ids=" + name for name in photos),
                               headers=headers)).json()["submissions"]
        return ({r["id"]: r["front_photo"] for r in page}, [r["thumbnail_pending"] for r in whole],
                {r["id"]: r["thumbnail"] for r in asked})

    page, whole, asked = run(monkeypatch, scenario)
    assert page == asked == {**photos, "other": None, "plain": None} and whole == [True] * 5


def test_admin_queue_sql(monkeypatch):
    """The counts and pages Postgres works out agree with compute_bucket and queue_state for every mix of facts (#1444)."""
    import random
    from routes import admin_submissions as queue
    rnd = random.Random(1444)
    days = (0.1, 5, 10, 13.9, 14.1, 20, 29.9, 30.1, 45, 400)
    naive = lambda d: (datetime.now(timezone.utc) - timedelta(days=d)).replace(tzinfo=None).isoformat()
    when = lambda: rnd.choice([_ago, _ago, _ago, naive])(rnd.choice(days))

    def car(i):
        # None leaves the field out; "" and an unreadable date are what old records can hold
        facts = {"status": rnd.choice(["pending", "priced", "priced", "priced", "declined", "", "draft", None]),
                 "created_at": rnd.choice([when(), when(), when(), when(), "", "not a date", None]), "submitted_at": rnd.choice([when(), None]),
                 "priced_at": rnd.choice([when(), None]), "declined_at": rnd.choice([when(), None]),
                 "cover_relisted_at": rnd.choice([when(), "2026-12-20", "", None, None, None]),
                 "feed_days": rnd.choice([1, 7, 14, 21, 30, 31, 0, "7", True, None, None]), "retracted": rnd.choice([True, False, None, None, None]),
                 "resubmit_in_progress": rnd.choice([True, "token", False, "", None, None, None]),
                 "deal": rnd.choice([{"done": True}, {"done": False}, {"done": None}, {"dealer_offer_zar": 5}, None, None]),
                 "tu_values_trade": rnd.choice([1000, 0, None]), "tu_values_fetched_at": rnd.choice([_ago(3), None]),
                 "tu_values_attempt": rnd.choice([{"at": _ago(1)}, {"at": _ago(1), "trade": 5}, {"at": _ago(5)}, {"at": _ago(1), "retail": 0, "list_price": "9"}, {}, None])}
        return {"id": f"car-{i:04d}", "dealership_id": "DA", **{k: v for k, v in facts.items() if v is not None}}

    async def scenario(api, tokens, db):
        await db.submissions.delete_many({})
        cars = [car(i) for i in range(1500)]
        await db.submissions.insert_many([dict(c) for c in cars])
        for c in cars:
            queue._classify(c)
        cars.sort(key=lambda c: c["id"])
        cars.sort(key=lambda c: ("created_at" in c, c.get("created_at") or ""), reverse=True)
        seen, _ = await queue._queue()
        for state in (None, *queue.QUEUE_STATES):
            for bucket in (None, "incoming", "priced", "archived"):
                want = [c["id"] for c in cars if queue._in_state(c, state) and bucket in (None, c["bucket"])]
                counts, ids = await queue._queue(state=state, bucket=bucket, size=2000)
                assert ids == want, (state, bucket, set(ids) ^ set(want))
                assert counts == seen and (await queue._queue(state=state, bucket=bucket, offset=3, size=5))[1] == want[3:8]
        return cars, seen

    cars, seen = run(monkeypatch, scenario)
    assert seen["counts"] == {b: sum(c["bucket"] == b for c in cars) for b in ("incoming", "priced", "archived", "retracted")}
    assert seen["state_counts"] == {s: sum(queue._in_state(c, s) for c in cars) for s in queue.QUEUE_STATES} and all(seen["state_counts"].values())
    why = [queue.attention_reasons(c) for c in cars if c["attention"]]
    assert seen["attention_reasons"] == {r: sum(r in w for w in why) for r in queue.ATTENTION_REASONS}
