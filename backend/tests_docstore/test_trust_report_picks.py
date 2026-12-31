"""#1479: the Trust Report's pick list (routes/submission_pdfs, core/trust_sections). The dealer picks the reports for
their own car's Trust Report; one the car can't have says why; one it already has is reused, never bought again; any
other goes through its own order flow and claim, so a supplier is paid once; finance history rides on the ownership
order (one call, its own charge); the tyres and recall analysis is one job per car. No prices, no supplier names."""
import asyncio
import json

import pytest

from billing import capture, config, suspension  # noqa: F401  loaded now, so use_test_db points their `db` at each test's
from test_api_core import RECENT, URL, auth, run

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
VIN = "WBA8E9G50GNT12345"
BMW = {"id": "sub-x", "reference": "TA-1479", "dealership_id": "DA", "dealer_id": "ua", "make_name": "BMW",
       "model_name": "3 Series", "year": 2018, "mileage": 90000, "vin": VIN, "created_at": RECENT,
       "trust_report_sections": []}


def _suppliers(monkeypatch, calls):
    """Every paid call this flow can make, counted; none reaches a real supplier."""
    from routes import cartrust, kredo_vin_history
    from services import bimmervin_client, outvin_client

    async def ownership(current, sub, vin, before_send=None, client_guid=None):
        calls.append("ownership")
        if before_send:
            await before_send()
        return {"client_guid": f"guid-{len(calls)}"}

    class Kredo:
        async def vin_history(self, vin):
            calls.append("accident")
            await asyncio.sleep(0.2)
            return {"claim-history": {"request": {"vin": vin}, "result": {"claim": [
                {"@id": "c1", "claim": {"accident-date": "2025-11-04"}, "vehicle": {"car-manufacturer": "BMW"}}]}}}

    async def spec(vin):
        calls.append("spec")
        return {"status": "ok", "vin": vin, "options": [{"code": "S01", "description": "Sunroof"}]}
    monkeypatch.setattr(cartrust, "_kredo_order", ownership)
    monkeypatch.setattr(kredo_vin_history, "get_kredo_client", lambda: Kredo())
    monkeypatch.setattr(bimmervin_client, "fetch_bimmer_spec", spec)
    monkeypatch.setattr(outvin_client, "configured", lambda: False)


def _states(body):
    return {s["code"]: s["state"] for s in body["sections"]}


def test_the_pick_list_says_what_each_report_is_for_this_car(monkeypatch, sent):
    async def scenario(api, tokens, db):
        await db.submissions.insert_many([
            dict(BMW), {**BMW, "id": "sub-novin", "vin": "TBC"},
            # From before #1479: no stored sections; it keeps every report it has.
            {**{k: v for k, v in BMW.items() if k != "trust_report_sections"}, "id": "sub-old", "make_name": "Suzuki",
             "tyre_estimate": _analysis({**BMW, "make_name": "Suzuki"})["tyre_estimate"],
             "reports": {"kredo_cartrust": {"status": "completed", "ownership_status": "populated"}}}])
        await db.report_orders.insert_one({"id": "o1", "submission_id": "sub-old", "type": "kredo_vin_history",
                                           "status": "delivered", "ordered_at": RECENT})
        monkeypatch.setattr("services.outvin_client.configured", lambda: False)
        a = auth(tokens["a"])
        got = {s: (await api.get(f"/api/submissions/{s}/trust-report/sections", headers=a)).json()
               for s in ("sub-x", "sub-novin", "sub-old")}
        other = await api.get("/api/submissions/sub-x/trust-report/sections", headers=auth(tokens["b"]))
        sent.clear()
        await api.get("/api/submissions/sub-novin/trust-report/sections", headers=a)
        assert len(sent) == 2, sent  # sign-in, then the car with its orders and job (#1444)
        return got, other.status_code

    got, other = run(monkeypatch, scenario)
    assert _states(got["sub-x"]) == {"accident": "available", "tyres": "available", "ownership": "available",
                                     "spec": "available", "finance": "available", "service": "unavailable"}
    reasons = {s["code"]: s.get("reason") for s in got["sub-x"]["sections"]}
    assert reasons["service"] == "Service history isn't available for this make."
    assert _states(got["sub-novin"]) == {**dict.fromkeys(("accident", "ownership", "spec", "finance", "service"),
                                                         "unavailable"), "tyres": "available"}
    assert all("17-character VIN" in s["reason"] for s in got["sub-novin"]["sections"] if s["code"] != "tyres")
    assert _states(got["sub-old"]) == {"accident": "included", "tyres": "included", "ownership": "included",
                                       "finance": "included", "spec": "unavailable", "service": "unavailable"}
    assert [s["label"] for s in got["sub-x"]["sections"]] == [
        "Accident", "Tyres and recall analysis", "Ownership", "Spec data", "Finance history", "Service history"]
    text = json.dumps(got).lower()
    for word in ("price", "cost", "zar", " r1", "kredo", "cartrust", "bimmer", "outvin", "mbtools", " ai ", "model"):
        assert word not in text, word  # no prices (billing only), no supplier, no AI wording
    assert other == 403


def test_run_all_orders_each_report_once_through_its_own_flow(monkeypatch):
    calls: list = []
    _suppliers(monkeypatch, calls)

    async def scenario(api, tokens, db):
        await db.submissions.insert_one(dict(BMW))
        a, every = auth(tokens["a"]), {"sections": ["accident", "tyres", "ownership", "spec", "finance", "service"]}
        first = (await api.post("/api/submissions/sub-x/trust-report/sections", headers=a, json=every)).json()
        made = list(calls)
        again = (await api.post("/api/submissions/sub-x/trust-report/sections", headers=a, json=every)).json()
        pdf = await api.get("/api/submissions/sub-x/valuation.pdf", headers=a)
        car = await db.submissions.find_one({"id": "sub-x"}, {"_id": 0})
        orders = await db.report_orders.find({"submission_id": "sub-x"}, {"_id": 0, "type": 1, "status": 1}).to_list(9)
        jobs = await db.report_ai_jobs.find({}, {"_id": 0, "id": 1, "status": 1, "ordered_by_id": 1}).to_list(9)
        return first, made, again, list(calls), pdf.status_code, car, orders, jobs

    first, made, again, calls_after, pdf, car, orders, jobs = run(monkeypatch, scenario)
    assert sorted(made) == ["accident", "ownership", "spec"]  # one call each: ownership and finance share one
    assert calls_after == made                                # the second request paid nothing
    assert _states(first) == {"accident": "included", "spec": "included", "ownership": "arriving",
                              "finance": "arriving", "tyres": "arriving", "service": "unavailable"}
    assert first["arriving"] is True and first["errors"] == {"service": "Service history isn't available for this make."}
    assert again["errors"] == first["errors"] and _states(again) == _states(first)
    kct = car["reports"]["kredo_cartrust"]
    assert kct["status"] == "pending" and kct["sections"] == ["ownership", "finance"]
    assert sorted(car["trust_report_sections"]) == ["accident", "spec"]
    assert sorted((o["type"], o["status"]) for o in orders) == [("bmw_options", "delivered"),
                                                                 ("kredo_vin_history", "delivered")]
    assert jobs == [{"id": "sub-x:picked", "status": "pending", "ordered_by_id": "ua"}]
    assert pdf == 409  # the Trust Report waits for the picked reports to arrive


def test_a_report_the_car_already_has_is_reused_and_charged_once(monkeypatch):
    """Finance history from a delivered ownership report: no supplier call, charged once (finance_history), kept on
    the car. Picked while an ownership order is on its way: added to that order, charged by its callback."""
    calls: list = []
    charged: list = []
    _suppliers(monkeypatch, calls)

    async def record(key, item, dealership_id, actor):
        charged.append((key, item, dealership_id, (actor or {}).get("id")))
        return True
    monkeypatch.setattr(config, "enabled", lambda: True)
    monkeypatch.setattr(capture, "record", record)

    async def scenario(api, tokens, db):
        kct = {"status": "completed", "ownership_status": "populated", "sections": ["ownership"],
               "ack": {"client_guid": "g1"}, "ownership_summary": {"count": 1, "timeline": [
                   {"name": "SA BANK", "kind": "current", "role": "title_holder"}]}}
        nobody = {**kct, "ownership_summary": {"count": 1, "timeline": [{"name": "J SMITH", "role": "owner"}]}}
        await db.submissions.insert_many([
            {**BMW, "reports": {"kredo_cartrust": kct}},
            {**BMW, "id": "sub-z", "reports": {"kredo_cartrust": nobody}},
            {**BMW, "id": "sub-y", "reports": {"kredo_cartrust": {**kct, "status": "pending"}}}])
        a, finance = auth(tokens["a"]), {"sections": ["finance"]}
        done = (await api.post("/api/submissions/sub-x/trust-report/sections", headers=a, json=finance)).json()
        await api.post("/api/submissions/sub-x/trust-report/sections", headers=a, json=finance)
        # No bank or finance house on record: included, and not charged (owner, 23 Dec 2026).
        empty = (await api.post("/api/submissions/sub-z/trust-report/sections", headers=a, json=finance)).json()
        assert _states(empty)["finance"] == "included" and empty["errors"] == {}
        riding = (await api.post("/api/submissions/sub-y/trust-report/sections", headers=a, json=finance)).json()
        cars = {c["id"]: c async for c in db.submissions.find({"id": {"$in": ["sub-x", "sub-y"]}}, {"_id": 0})}
        return done, riding, cars

    done, riding, cars = run(monkeypatch, scenario)
    assert calls == []
    assert charged == [("finance:sub-x", "finance_history", "DA", "ua")]
    assert _states(done)["finance"] == "included" and done["errors"] == {}
    assert cars["sub-x"]["reports"]["kredo_cartrust"]["sections"] == ["ownership", "finance"]
    assert _states(riding)["finance"] == "arriving"
    assert cars["sub-y"]["reports"]["kredo_cartrust"]["sections"] == ["ownership", "finance"]
    assert cars["sub-y"]["trust_report_sections"] == []


def test_finance_history_alone_never_opens_the_ownership_report(monkeypatch):
    """Bought for finance history: the car's page has no ownership report to read or download, and no owner's name
    leaves the server. Ordering the ownership report then opens the one held: no supplier call, one charge."""
    calls: list = []
    charged: list = []
    _suppliers(monkeypatch, calls)

    async def record(key, item, dealership_id, actor):
        charged.append((key, item))
        return True
    monkeypatch.setattr(config, "enabled", lambda: True)
    monkeypatch.setattr(capture, "record", record)

    async def scenario(api, tokens, db):
        from core.cover_view import ownership_report_view
        from services.cartrust_ownership import OWNERSHIP_DERIVATION_VERSION
        kct = {"status": "completed", "ownership_status": "populated", "sections": ["finance"], "ordered_at": RECENT,
               "ack": {"client_guid": "g1"}, "ownership_derivation": {"v": OWNERSHIP_DERIVATION_VERSION, "source": "s"},
               "ownership_summary": {"count": 1, "last_change": "2024-09-18", "timeline": [
                   {"name": "SA BANK", "kind": "current", "role": "title_holder", "date_iso": "2024-09-18"},
                   {"name": "J SENTINEL", "kind": "current", "role": "owner", "date_iso": "2024-09-18"}]}}
        await db.submissions.insert_one({**BMW, "reports": {"kredo_cartrust": kct}})
        a = auth(tokens["a"])
        status = (await api.get("/api/kredo/cartrust/status/sub-x", headers=a)).json()
        pdf = (await api.get("/api/kredo/cartrust/pdf/sub-x", headers=a)).status_code
        car = (await api.get("/api/submissions/sub-x", headers=a)).text
        order = {"submission_id": "sub-x"}
        await api.post("/api/kredo/cartrust/order", headers=a, json=order)
        await api.post("/api/kredo/cartrust/order", headers=a, json=order)
        opened = (await api.get("/api/kredo/cartrust/status/sub-x", headers=a)).json()
        return ownership_report_view(kct), status, pdf, car, opened

    view, status, pdf, car, opened = run(monkeypatch, scenario)
    assert [e["name"] for e in view["ownership_summary"]["timeline"]] == ["SA BANK"]
    assert not view["ownership_summary"].get("count")
    assert status["status"] == "not_ordered" and status["report"] is None and pdf == 404
    assert "SENTINEL" not in car
    assert calls == [] and charged == [("report:g1", "ownership_report")]
    assert opened["status"] == "completed" and "J SENTINEL" in json.dumps(opened)


def test_the_ownership_report_alone_never_shows_the_title_holders_until_finance_is_added(monkeypatch):
    """Bought as the ownership report: the car's page, its status and the downloaded report show the owners, and
    neither the title holder nor the financial interest, while the pick list still offers Finance history. Adding it
    opens both from the data held: one charge, no supplier call. An order from before #1479, and an admin, see all."""
    from test_ownership_report import STORED, _stamp, pdf_text
    calls: list = []
    charged: list = []
    _suppliers(monkeypatch, calls)

    async def record(key, item, dealership_id, actor):
        charged.append((key, item))
        return True
    monkeypatch.setattr(config, "enabled", lambda: True)
    monkeypatch.setattr(capture, "record", record)

    async def scenario(api, tokens, db):
        kct = {**STORED, "ordered_at": RECENT, "ownership_summary": {"count": 1, "last_change": "2024-09-18", "timeline": [
            {"name": "TITLEBANK", "kind": "current", "role": "title_holder", "date_iso": "2024-09-18"},
            {"name": "J OWNER", "kind": "current", "role": "owner", "date_iso": "2024-09-18"}]}}
        _stamp(kct)
        await db.submissions.insert_many([
            {**BMW, "reports": {"kredo_cartrust": {**kct, "sections": ["ownership"]}}},
            {**BMW, "id": "sub-old", "reports": {"kredo_cartrust": kct}}])

        async def seen(sub_id, who):
            h = auth(tokens[who])
            pdf = await api.get(f"/api/kredo/cartrust/pdf/{sub_id}", headers=h)
            assert pdf.status_code == 200, pdf.text
            # An admin's JSON is the stored record; only what a dealer is answered is under test there.
            answers = [(await api.get(p, headers=h)).text for p in (f"/api/kredo/cartrust/status/{sub_id}",
                                                                   f"/api/submissions/{sub_id}")]
            return [*answers, pdf_text(pdf.content)]
        a = auth(tokens["a"])
        path = "/api/submissions/sub-x/trust-report/sections"
        offered = _states((await api.get(path, headers=a)).json())["finance"]
        before = await seen("sub-x", "a")
        whole = [await seen("sub-x", "admin"), await seen("sub-old", "a")]
        for _ in range(2):
            await api.post(path, headers=a, json={"sections": ["finance"]})
        return offered, before, whole, await seen("sub-x", "a")

    offered, before, whole, after = run(monkeypatch, scenario)
    assert offered == "available"
    for text in before[:2]:
        assert "J OWNER" in text and "TITLEBANK" not in text and "title_holder" not in text
    assert "EXAMPLE HOLDINGS" in before[2] and "Current owner" in before[2] and "Mileage History" in before[2]
    for finance in ("EXAMPLE FINANCE", "title holder", "Financial Interest", "SAMPLE BANK", "OTHER BANK"):
        assert finance not in before[2], finance
    for status, detail, pdf in (*whole, after):
        assert "TITLEBANK" in status and "TITLEBANK" in detail
        assert "EXAMPLE FINANCE" in pdf and "Financial Interest" in pdf and "SAMPLE BANK" in pdf
    assert calls == [] and charged == [("finance:sub-x", "finance_history")]


def test_a_report_switched_off_is_left_out_of_that_pdf_and_named(monkeypatch):
    """#1649: the dealer can leave a report the car has out of one Trust Report, in every edition. The PDF names it,
    never what it found; nothing is ordered, stored on the car or taken from another copy."""
    from test_ownership_report import STORED, _stamp, pdf_text
    monkeypatch.setenv("STORED_DOCUMENTS_ENABLED", "1")
    calls: list = []
    _suppliers(monkeypatch, calls)
    line = "Reports left out by the dealer: "

    async def scenario(api, tokens, db):
        kct = {**STORED, "sections": ["ownership", "finance"],
               "ordered_at": RECENT, "ownership_summary": {"count": 1, "timeline": [
                   {"name": "TITLEBANK", "kind": "current", "role": "title_holder", "date_iso": "2024-09-18"},
                   {"name": "J OWNER", "kind": "current", "role": "owner", "date_iso": "2024-09-18"}]}}
        _stamp(kct)
        await db.submissions.insert_one({**BMW, **_analysis(BMW), "trust_report_sections": ["tyres"],
                                         "deal": {"dealer_offer_zar": 244000}, "reports": {"kredo_cartrust": kct}})
        a, base = auth(tokens["a"]), "/api/submissions/sub-x/"
        await api.post(base + "trust-report/sections", headers=a, json={"sections": ["accident"]})
        before = await db.submissions.find_one({"id": "sub-x"}, {"_id": 0})

        async def text(path):
            r = await api.get(base + path, headers=a)
            assert r.status_code == 200, (path, r.text)
            return pdf_text(r.content)
        whole = await text("valuation.pdf")
        without = {codes: await text("valuation.pdf?" + "&".join(f"leave_out={c}" for c in codes.split()))
                   for codes in ("accident", "tyres", "ownership", "finance", "ownership finance", "service", "tyres accident")}
        editions = [await text(f) for f in ("valuation-with-offer.pdf?leave_out=accident",
                                           "valuation-dealer-file.pdf?include_offer=false&leave_out=accident")]
        refused = [(await api.get(base + "valuation.pdf?leave_out=" + bad, headers=a)).status_code for bad in ("photos", "")]
        refused.append((await api.get(base + "valuation.pdf?leave_out=accident", headers=auth(tokens["b"]))).status_code)
        return whole, without, editions, refused, await text("valuation.pdf"), \
            before == await db.submissions.find_one({"id": "sub-x"}, {"_id": 0})

    whole, without, editions, refused, again, unchanged = run(monkeypatch, scenario)
    marks = {"accident": "ORDERED REPORTS", "tyres": "TYRE REPLACEMENT ESTIMATE", "ownership": "J OWNER", "finance": "TITLEBANK"}
    for text in (whole, again, without["service"]):  # the car has no service history: nothing was left out
        assert line not in text and all(m in text for m in marks.values()), text[:600]
    for codes, names in {"accident": "Accident", "tyres": "Tyres and recall analysis", "ownership": "Ownership",
                         "finance": "Finance history", "ownership finance": "Ownership, Finance history",
                         "tyres accident": "Accident, Tyres and recall analysis"}.items():
        assert line + names + "." in without[codes], codes
        for code, mark in marks.items():
            assert (mark in without[codes]) == (code not in codes.split()), (codes, code)
    for text in editions:
        assert line + "Accident." in text and marks["accident"] not in text and "J OWNER" in text
    assert refused == [422, 422, 403]
    assert unchanged and calls == ["accident"]


def test_only_a_report_the_full_copy_prints_is_named_and_a_kept_copy_is_used_again(monkeypatch):
    """#1637 review: a tyres analysis that went out of date is not "left out by the dealer", and the PDF is the full
    copy. Going back to an earlier choice serves its kept copy; a change to the car builds a new one."""
    from routes import submission_pdfs
    monkeypatch.setenv("STORED_DOCUMENTS_ENABLED", "1")
    _suppliers(monkeypatch, [])
    built: list = []

    async def build(sub, reports, **kwargs):
        built.append((kwargs["left_out"], "tyres" in kwargs["sections"]))
        return f"%PDF-{len(built)}".encode()
    monkeypatch.setattr(submission_pdfs, "_build_valuation_pdf", build)

    async def scenario(api, tokens, db):
        await db.submissions.insert_one({**BMW, **_analysis(BMW), "trust_report_sections": ["tyres"]})
        a, base = auth(tokens["a"]), "/api/submissions/sub-x/"
        await api.post(base + "trust-report/sections", headers=a, json={"sections": ["accident"]})

        async def get(*codes):
            r = await api.get(base + "valuation.pdf", headers=a, params={"leave_out": list(codes)})
            assert r.status_code == 200, r.text
            return r.content
        choices = [await get(*codes) for codes in ((), ("accident",), (), ("accident",), ("tyres",))]
        await db.submissions.update_one({"id": "sub-x"}, {"$set": {"mileage": 81000, "tyre_condition": "Worn"}})
        return choices, [await get(*codes) for codes in ((), ("tyres",), ("accident", "tyres"), ("accident",))]

    choices, changed = run(monkeypatch, scenario)
    assert choices == [b"%PDF-1", b"%PDF-2", b"%PDF-1", b"%PDF-2", b"%PDF-3"]
    assert changed == [b"%PDF-4", b"%PDF-4", b"%PDF-5", b"%PDF-5"]
    assert built == [([], True), (["Accident"], True), (["Tyres and recall analysis"], False),
                     ([], True), (["Accident"], True)]


def test_a_title_holder_found_later_is_charged_then(monkeypatch):
    """Finance history delivered before its data could be read: charged by the derivation that finds the title
    holder, as the dealer who ordered it."""
    charged: list = []
    _suppliers(monkeypatch, [])

    async def record(key, item, dealership_id, actor):
        charged.append((key, item, dealership_id, (actor or {}).get("id")))
        return True

    async def derived(key, load, known_source=None):
        return "populated", {"count": 1, "timeline": [
            {"name": "J SMITH", "kind": "current", "role": "owner", "date_iso": "2024-09-18"},
            {"name": "SA BANK", "kind": "current", "role": "title_holder", "date_iso": "2024-09-18"}]}, "s1"
    monkeypatch.setattr(config, "enabled", lambda: True)
    monkeypatch.setattr(capture, "record", record)

    async def scenario(api, tokens, db):
        from routes import cartrust_reports
        monkeypatch.setattr(cartrust_reports, "derive_bounded", derived)
        await db.submissions.insert_one({**BMW, "reports": {"kredo_cartrust": {
            "status": "completed", "sections": ["ownership", "finance"], "ordered_at": RECENT, "completed_at": RECENT,
            "ordered_by_id": "ua", "ordered_by_role": "dealer", "ack": {"client_guid": "g1"}}}})
        for _ in range(2):
            await api.get("/api/kredo/cartrust/status/sub-x", headers=auth(tokens["a"]))

    run(monkeypatch, scenario)
    assert charged == [("finance:sub-x", "finance_history", "DA", "ua")]


def test_two_accident_orders_at_once_pay_once(monkeypatch):
    """The pick list and the car's page asking together: one supplier call; the other is told or given the answer."""
    calls: list = []
    _suppliers(monkeypatch, calls)

    async def scenario(api, tokens, db):
        await db.submissions.insert_one(dict(BMW))
        a, page = auth(tokens["a"]), {"vin": VIN, "submission_id": "sub-x"}
        both = await asyncio.gather(
            api.post("/api/submissions/sub-x/trust-report/sections", headers=a, json={"sections": ["accident"]}),
            api.post("/api/kredo/vin-history", headers=a, json=page))
        after = await api.post("/api/kredo/vin-history", headers=a, json=page)
        return [r.status_code for r in both], after.json(), await db.report_orders.count_documents({})

    codes, after, orders = run(monkeypatch, scenario)
    assert calls == ["accident"] and orders == 1
    assert codes[0] == 200 and codes[1] in (200, 409)
    assert after["source"] == "cache" and after["result"]["claim_count"] == 1


def test_an_ownership_order_never_answered_does_not_hold_the_pdf_for_good(monkeypatch):
    """The report may be made, and after the server's 24 hours the row can be picked again (M5, #1499; it stayed on its
    way for good). One still being placed takes no pick: the dealer is told, rather than the pick being lost when the
    order is stored."""
    calls: list = []
    _suppliers(monkeypatch, calls)

    async def scenario(api, tokens, db):
        from core.util import now_utc
        old = {"status": "pending", "sections": ["ownership"], "ordered_at": "2026-01-02T08:00:00+00:00"}
        checked = {**old, "reconcile": {"at": now_utc()}}  # staff check this one with the supplier first
        placing = {"status": "ordering", "sections": ["ownership"], "ordered_at": now_utc()}
        await db.submissions.insert_many([
            {**BMW, "reports": {"kredo_cartrust": old}},
            {**BMW, "id": "sub-w", "reports": {"kredo_cartrust": checked}},
            {**BMW, "id": "sub-y", "reports": {"kredo_cartrust": placing}}])
        a = auth(tokens["a"])
        late = (await api.get("/api/submissions/sub-x/trust-report/sections", headers=a)).json()
        assert _states((await api.get("/api/submissions/sub-w/trust-report/sections", headers=a)).json())["ownership"] == "arriving"
        rows = [(await api.get(f"/api/kredo/cartrust/status/{i}", headers=a)).json().get("can_reorder") for i in ("sub-x", "sub-w", "sub-y")]
        assert rows == [True, None, None]
        told = (await api.post("/api/submissions/sub-y/trust-report/sections", headers=a, json={"sections": ["finance"]})).json()
        car = await db.submissions.find_one({"id": "sub-y"}, {"_id": 0})
        assert calls == []
        again = (await api.post("/api/submissions/sub-x/trust-report/sections", headers=a, json={"sections": ["finance"]})).json()
        new = (await db.submissions.find_one({"id": "sub-x"}))["reports"]["kredo_cartrust"]
        assert again["errors"] == {} and calls == ["ownership"] and sorted(new["sections"]) == ["finance", "ownership"]
        assert new["ordered_at"] > old["ordered_at"]
        return late, told, car

    late, told, car = run(monkeypatch, scenario)
    assert _states(late)["ownership"] == "available" and late["arriving"] is False
    assert told["errors"] == {"finance": "This report is already being ordered for this car."}
    assert told["arriving"] is True
    assert car["reports"]["kredo_cartrust"]["sections"] == ["ownership"]


def _analysis(car, *stale, version=None):
    """Both results as they are stored, made for `car` as it is, or (`stale`) for other inputs."""
    from core.cover_view import AI_PROMPT_VERSION
    from routes import submission_ai
    return {k: {"generated_at": RECENT, "prompt_version": version or AI_PROMPT_VERSION, body: {"notes": "x"},
                "input_fp": "0" * 24 if k in stale else submission_ai._result_fp(k, car)}
            for k, body in (("tyre_estimate", "estimate"), ("vehicle_insights", "insights"))}


@pytest.mark.parametrize("stale", [(), ("tyre_estimate",), ("vehicle_insights",), ("tyre_estimate", "vehicle_insights")])
@pytest.mark.parametrize("earlier_job", [False, True])
def test_the_analysis_is_reused_and_charged_only_while_it_is_for_the_car_as_it_is(monkeypatch, stale, earlier_job):
    """#1488 review: results made before the car's details were corrected are what the PDF leaves out, so they are
    never reused or charged; they are made again, even when an earlier job finished, and charged on delivery."""
    from routes import report_ai, submission_ai
    charged, made = [], []

    async def record(key, item, dealership_id, actor):
        charged.append(key)
        return True
    monkeypatch.setattr(config, "enabled", lambda: True)
    monkeypatch.setattr(capture, "record", record)

    def maker(key):
        async def make(sub_id, me, guard=None, fence=None):
            car = await submission_ai.db.submissions.find_one({"id": sub_id}, {"_id": 0})
            if await guard(car) is None:
                return car[key]
            made.append(key)
            await submission_ai.db.submissions.update_one({"id": sub_id}, {"$set": {key: _analysis(car)[key]}})
        return make
    for key in report_ai.KEYS:
        monkeypatch.setattr(submission_ai, f"_{key}", maker(key))

    async def scenario(api, tokens, db):
        from docstore import prepare
        await prepare(db, [report_ai.JOB])
        await db.submissions.insert_one({**BMW, **_analysis(BMW, *stale)})
        if earlier_job:
            await db.report_ai_jobs.insert_one({"_id": "sub-x:picked", "id": "sub-x:picked", "submission_id": "sub-x",
                                                "client_guid": None, "status": "done", "attempts": 1})
        a, tyres, url = auth(tokens["a"]), {"sections": ["tyres"]}, "/api/submissions/sub-x/trust-report/sections"
        first = (await api.post(url, headers=a, json=tyres)).json()
        at_once = list(charged)
        await report_ai.drain()
        after = (await api.get(url, headers=a)).json()
        # Corrected after it was bought: gone from the report, so it can be picked again, made again, not charged again.
        await db.submissions.update_one({"id": "sub-x"}, {"$set": {"derivative_name": "330i"}})
        corrected = (await api.get(url, headers=a)).json()
        await api.post(url, headers=a, json=tyres)
        await report_ai.drain()
        last = (await api.get(url, headers=a)).json()
        return [_states(x)["tyres"] for x in (first, after, corrected, last)], at_once

    states, at_once = run(monkeypatch, scenario)
    assert states == ["arriving" if stale else "included", "included", "available", "included"]
    assert at_once == ([] if stale else ["tyres:sub-x"]) and charged == ["tyres:sub-x"]
    assert made == [*stale, "tyre_estimate", "vehicle_insights"]


@pytest.mark.parametrize("change", ["corrected", "one result gone", "car removed", None])
def test_a_reused_analysis_is_checked_again_under_the_lock_that_charges_it(monkeypatch, change):
    """#1488 review: a change committed after the pick's own checks, just before the charge's transaction."""
    import docstore
    charged = []

    async def record(key, item, dealership_id, actor):
        charged.append(key)
        return True
    monkeypatch.setattr(config, "enabled", lambda: True)
    monkeypatch.setattr(capture, "record", record)

    async def scenario(api, tokens, db):
        await db.submissions.insert_one({**BMW, **_analysis(BMW)})
        prepare = docstore.prepare

        async def then_changed(conn, tables, *a, **k):
            await prepare(conn, tables, *a, **k)
            if tuple(tables)[0] != "submissions":
                return
            if change == "corrected":
                await db.submissions.update_one({"id": "sub-x"}, {"$set": {"derivative_name": "330i"}})
            elif change == "one result gone":
                await db.submissions.update_one({"id": "sub-x"}, {"$unset": {"vehicle_insights": ""}})
            elif change == "car removed":
                await db.submissions.delete_one({"id": "sub-x"})
        monkeypatch.setattr(docstore, "prepare", then_changed)
        res = await api.post("/api/submissions/sub-x/trust-report/sections", headers=auth(tokens["a"]),
                             json={"sections": ["tyres"]})
        car = await db.submissions.find_one({"id": "sub-x"}, {"_id": 0})
        return res, (car or {}).get("trust_report_sections")

    res, kept = run(monkeypatch, scenario)
    if change is None:
        assert charged == ["tyres:sub-x"] and kept == ["tyres"] and res.json()["errors"] == {}
        return
    assert charged == [] and not kept
    if change == "car removed":
        assert res.status_code == 404
    else:
        assert _states(res.json())["tyres"] != "arriving" and "pick this report again" in res.json()["errors"]["tyres"]


def test_an_analysis_that_went_stale_while_it_was_made_is_made_again_before_it_is_charged(monkeypatch):
    from routes import report_ai, submission_ai
    charged = []

    async def record(key, item, dealership_id, actor):
        charged.append(key)
        return True
    monkeypatch.setattr(config, "enabled", lambda: True)
    monkeypatch.setattr(capture, "record", record)

    async def scenario(api, tokens, db):
        from docstore import prepare
        await prepare(db, [report_ai.JOB])
        await db.submissions.insert_one(dict(BMW))
        me = await db.users.find_one({"id": "ua"}, {"_id": 0, "id": 1, "role": 1})
        await report_ai.request("sub-x", me)

        async def make(_row):  # the mileage is corrected once both are made
            await db.submissions.update_one({"id": "sub-x"}, {"$set": {**_analysis(BMW), "mileage": 12}})
        monkeypatch.setattr(report_ai, "_make", make)
        finished = await report_ai.drain()
        car = await db.submissions.find_one({"id": "sub-x"}, {"_id": 0})
        return finished, await db.report_ai_jobs.find_one({}, {"_id": 0}), car["trust_report_sections"]

    finished, job, sections = run(monkeypatch, scenario)
    assert finished == 0 and job["status"] == "pending" and "changed" in job["last_error"]
    assert sections == [] and charged == []


def test_a_car_from_before_the_pick_list_is_never_charged_for_its_analysis(monkeypatch):
    """It counts as bought (owner, 23 Dec 2026), so a correction has it made again without a charge."""
    from routes import report_ai
    charged = []

    async def record(key, item, dealership_id, actor):
        charged.append(key)
        return True
    monkeypatch.setattr(config, "enabled", lambda: True)
    monkeypatch.setattr(capture, "record", record)

    async def scenario(api, tokens, db):
        from docstore import prepare
        await prepare(db, [report_ai.JOB])
        old = {k: v for k, v in BMW.items() if k != "trust_report_sections"}
        await db.submissions.insert_one({**old, **_analysis(BMW, "tyre_estimate")})
        a, url = auth(tokens["a"]), "/api/submissions/sub-x/trust-report/sections"
        await api.post(url, headers=a, json={"sections": ["tyres"]})

        async def make(_row):
            await db.submissions.update_one({"id": "sub-x"}, {"$set": _analysis(BMW)})
        monkeypatch.setattr(report_ai, "_make", make)
        finished = await report_ai.drain()
        return finished, _states((await api.get(url, headers=a)).json())["tyres"]

    assert run(monkeypatch, scenario) == (1, "included") and charged == []


def test_the_pick_list_reads_every_field_the_analysis_is_checked_against():
    from core.trust_sections import PROJECTION
    from routes.submission_ai import _PROMPT_INPUTS
    assert {*_PROMPT_INPUTS["tyre_estimate"], *_PROMPT_INPUTS["vehicle_insights"]} <= set(PROJECTION)


def test_the_paid_analysis_is_never_made_free_beside_the_pick_list(monkeypatch):
    """The older routes, which charge nothing: refused to a dealer while billing is on, before anything is made."""
    from routes import submission_ai
    made: list = []

    async def make(sub_id, current, *_a):
        made.append(current["id"])
        return {}
    monkeypatch.setattr(config, "enabled", lambda: True)
    monkeypatch.setattr(submission_ai, "_tyre_estimate", make)
    monkeypatch.setattr(submission_ai, "_vehicle_insights", make)

    async def scenario(api, tokens, db):
        await db.submissions.insert_one(dict(BMW))
        return [(await api.post(f"/api/submissions/sub-x/{path}", headers=auth(tokens[who]))).status_code
                for who in ("a", "admin") for path in ("tyre-estimate", "vehicle-insights")]

    assert run(monkeypatch, scenario) == [403, 403, 200, 200] and len(made) == 2


def test_only_the_cars_own_dealer_may_order(monkeypatch):
    calls: list = []
    _suppliers(monkeypatch, calls)

    async def scenario(api, tokens, db):
        await db.submissions.insert_one(dict(BMW))
        body = {"sections": ["accident", "ownership"]}
        codes = [(await api.post("/api/submissions/sub-x/trust-report/sections", headers=auth(tokens[who]),
                                 json=body)).status_code for who in ("admin", "b")]
        return codes, await db.report_orders.count_documents({})

    codes, orders = run(monkeypatch, scenario)
    assert codes == [403, 403] and orders == 0 and calls == []


def test_a_picked_ownership_order_the_supplier_never_answered_is_told_as_it_is(monkeypatch):
    """#1499: sent and never answered isn't "couldn't be ordered" (the dealer would try again) nor "on its way"."""
    from fastapi import HTTPException
    from routes import cartrust
    from services.kredo_client import KredoAPIError
    calls: list = []

    async def lost(current, sub, vin, before_send=None, client_guid=None):
        await before_send()
        calls.append(client_guid)
        raise HTTPException(502, "x") from KredoAPIError("timed out")

    async def scenario(api, tokens, db):
        monkeypatch.setattr(cartrust, "_kredo_order", lost)
        await db.submissions.insert_one(dict(BMW))
        url, a = "/api/submissions/sub-x/trust-report/sections", auth(tokens["a"])
        first = (await api.post(url, headers=a, json={"sections": ["ownership"]})).json()
        again = (await api.post(url, headers=a, json={"sections": ["ownership"]})).json()
        return first, again

    first, again = run(monkeypatch, scenario)
    assert first["errors"] == {"ownership": cartrust.NOT_CONFIRMED}
    row = next(s for s in first["sections"] if s["code"] == "ownership")
    assert row["state"] == "arriving" and "not confirmed" in row["reason"]
    assert again["errors"] == {} and len(calls) == 1  # never sent again on its own
