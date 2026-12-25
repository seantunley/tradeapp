"""Tenancy: no dealer can reach another dealer's data. Every API route is discovered from the app itself, so a new
endpoint is covered without anyone remembering to add it. Dealer A (plain, and a cover agent at A) calls every
route with dealership B's record ids, and every list route; nothing of B's may come back, and nothing of B's may
change. Exceptions are listed with the business reason."""
import json
from datetime import datetime, timedelta, timezone
import os
import re

import httpx
from test_api_core import URL, auth, pytestmark  # noqa: F401  (pytestmark: skip without a database)

MARK = "ZEBRA"  # in every one of B's records, so a leak shows up as this word in a response

B_IDS = {  # the path prefix decides which of B's records an id parameter points at
    "/api/stock/": "stock-b", "/api/suppliers/": "sup-b", "/api/drafts/": "draft-b", "/api/vin-reports/": "vro-b",
    "/api/push/events/": "push-b",
}
SUB_B = "sub-zb"
# Inside the 30-day window, so the car is still open for cover (core.deals.open_for_cover) whatever the date.
RECENT = (datetime.now(timezone.utc) - timedelta(days=2)).isoformat()
CLOUD = f"https://images.example.com/tradeapp/image/upload/v1733000000/fourbuy/submissions/{SUB_B}"  # a link: never passed on (#148)
OFFER_TEXT = "our offer is R250 000, ask Bea Smith at 12 Oak Street, Sandton"   # free text that must not travel


def jpeg_with_exif(text):
    """A phone photo stored inline (legacy): a JPEG data URL whose EXIF carries `text`, as it would a GPS fix."""
    import base64
    import io
    from PIL import Image
    exif = Image.Exif()
    exif[0x013B] = text  # Artist
    buf = io.BytesIO()
    Image.new("RGB", (16, 16), "red").save(buf, "JPEG", exif=exif.tobytes())
    return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode()


AI_AT = {"generated_at": "2026-12-01T10:00:00.123456+00:00", "model": "gpt-5.2", "prompt_version": "vehicle-only-1",
         "requested_by_email": MARK}
# A current market estimate (an older one is only "out of date": test_ai_market_honest).
MARKET_ANALYSIS = {**AI_AT, "prompt_version": "vehicle-only-8", "analysis": {  # routes/submission_ai.py market_analysis
    "estimated_market_range_zar": {"low": 180000, "high": 260000, "typical": 215000},
    "retail_price_estimate_zar": 215000, "trade_price_estimate_zar": 183000, "margin_pct": 15, "confidence": "medium",
    "recon_impact_zar": 8001015009087,          # an ID number under a known numeric key
    "account_number": 62123456789,              # and under an unknown one
    "year_positioning": "2020 Polos list around R230 000. Owner: call 082 123 4567 or bea@beta.example. " + "x" * 2000,
    "key_factors": ["Full service history", {"owner": MARK}, 42],
    "owner_note": OFFER_TEXT, "raw": f"{MARK} unparsed reply", "deep": {"deeper": {"bank_account": MARK}}}}
TYRE_ESTIMATE = {**AI_AT, "estimate": {
    "tyre_spec": "185/60 R15", "set_of_four_zar": {"low": 4800, "high": 7600, "typical": 6000},
    "total_replacement_estimate_zar": 6800, "recommended_brands": ["Continental", OFFER_TEXT], "confidence": "high",
    "raw": MARK}}
VEHICLE_INSIGHTS = {**AI_AT, "insights": {
    "recalls": [{"title": "Rear seatbelt latch", "summary": "The rear seatbelt may unlatch in a sharp lane change.",
                 "severity": "medium", "year_range": "2018-2020", "source_url": f"https://x.example/?t={MARK}"}],
    "buying_checklist": ["Check the DSG gearbox for judder"], "requested_by": MARK}}
JLR_OSH = {  # services/landrover_osh.py
    "status": "ok", "vin": "WVWZZZ1KZAW000002", "source": "osh.landrover.com", "alert_count": 1,
    "vehicle": {"vin": "WVWZZZ1KZAW000002", "model_name": "Defender / L663", "model_year": "2021",
                "colour": "Gondwana Stone"},
    "last_service": {"type": "Annual Service", "distance": "45 000 km", "date": "2024-03-01", "job_number": f"J-{MARK}",
                     "repairer_name": "Land Rover Sandton", "repairer_location": f"12 Oak Street {MARK}",
                     "service_items": ["Oil and filter"]},
    "services": [{"repairer": "Land Rover Sandton", "job_number": f"J-{MARK}", "job_date": "2024-03-01",
                  "odometer": "45 000", "details": "Annual service"}],
    "alerts": ["Recall N123: brake booster"]}


def all_routes():
    import server
    from fastapi.routing import APIRoute

    def walk(routes, prefix=""):
        for r in routes:
            if type(r).__name__ == "_IncludedRouter":
                yield from walk(r.original_router.routes, prefix + (r.include_context.prefix or ""))
            elif isinstance(r, APIRoute):
                for m in r.methods:
                    yield m, prefix + r.path
    return sorted(set(walk(server.app.routes)))


def bodies():
    """A minimal valid JSON body per (method, path), built from the API schema, so a request reaches the
    endpoint's own checks instead of stopping at validation. Ids in the body point at B's records."""
    import server
    spec = server.app.openapi()
    comps = spec.get("components", {}).get("schemas", {})

    def value(schema, name=""):
        if "$ref" in schema:
            return value(comps[schema["$ref"].split("/")[-1]], name)
        for k in ("anyOf", "oneOf", "allOf"):
            if k in schema:
                opts = [o for o in schema[k] if o.get("type") != "null"] or schema[k]
                return value(opts[0], name)
        if "enum" in schema:
            return schema["enum"][0]
        if name.endswith("submission_id") or name == "sub_id":
            return SUB_B
        if name == "vin":
            return "WVWZZZ1KZAW000002"
        t = schema.get("type")
        if t == "object" or "properties" in schema:
            req = schema.get("required", [])
            return {k: value(v, k) for k, v in schema.get("properties", {}).items() if k in req}
        return {"integer": 1, "number": 1, "boolean": True, "array": [], "string": "x"}.get(t, "x")

    out = {}
    for path, ops in spec.get("paths", {}).items():
        for method, op in ops.items():
            content = (op.get("requestBody") or {}).get("content", {}).get("application/json")
            if content:
                out[(method.upper(), path)] = value(content["schema"])
    return out


def fill(path):
    def one(m):
        name = m.group(1)
        if name in ("sub_id", "submission_id") or (name == "sid" and path.startswith("/api/submissions/")):
            return SUB_B
        for prefix, rid in B_IDS.items():
            if path.startswith(prefix):
                return rid
        return {"step": "exchange", "dealership_id": "DB", "user_id": "ub", "dealer_id": "ub", "report_type": "kredo_cartrust",
                "index": "0", "invoice_id": "inv-b", "order_id": "vro-b", "vin": "WVWZZZ1KZAW000002"}.get(name, "x")
    return re.sub(r"{(\w+)(?::\w+)?}", one, path)


async def seed_b(db):
    b = {"dealership_id": "DB", "dealer_id": "ub"}
    await db.submissions.insert_one({"id": SUB_B, "reference": "TA-99", **b, "status": "priced", "vin": "WVWZZZ1KZAW000002",
                                     "year": 2020, "make_name": "VW", "model_name": "Polo", "created_at": RECENT,
                                     # the owner's private data: never shown to another dealer, cover agents included
                                     "price": 777777, "price_notes": MARK, "dealer_offer": {"note": MARK},
                                     "deal": {"note": MARK}, "dealer_email": f"{MARK}@b.example", "dealer_phone": MARK,
                                     "stock_number": MARK, "priced_at": "2026-11-30T00:00:00+00:00",
                                     # shown to cover agents by design (vehicle facts) or pending a client decision
                                     # (who submitted): no marker
                                     "company_name": "Beta Motors", "dealer_first_name": "Bea",
                                     # dealer answers typed through the API instead of the app's pickers
                                     "service_history": OFFER_TEXT, "accident_damage": True,
                                     "accident_damage_types": ["Cosmetic", OFFER_TEXT], "paint_evidence": True,
                                     "paint_quality": "Fair",
                                     # TradeAPP's AI write-ups and vendor reports, shaped as their producers write them,
                                     # with private data, ids and free text slipped in at every level
                                     "market_analysis": MARKET_ANALYSIS, "tyre_estimate": TYRE_ESTIMATE,
                                     "vehicle_insights": VEHICLE_INSIGHTS, "landrover_osh": JLR_OSH,
                                     "outvin_spec": {"status": "ok", "provider": "outvin", "vin": "WVWZZZ1KZAW000002",
                                                     "make": "Volkswagen", "model": "Polo 1.0 TSI", "power_kw": 70,
                                                     "options": [{"code": "PJ5", "kind": "OPT",
                                                                  "description": "Panoramic roof"}],
                                                     "available_requests": 777777, "raw": {"account": MARK}},
                                     "photos": {"front": f"{CLOUD}/front.jpg?_a=owner-{MARK}#{MARK}",
                                                "front_quarter": "javascript:x",
                                                "rear": "https://evil.example/tradeapp/image/upload/rear.jpg",
                                                "driver_side": "https://images.example.com.evil.example/tradeapp/image/upload/x.jpg",
                                                "passenger_side": "data:text/html;base64,PHNjcmlwdD4=",
                                                "interior": jpeg_with_exif(MARK),
                                                "selfie_of_owner": f"{CLOUD}/me.jpg"},
                                     # what core.storage.thumbnail keeps for a link (#160); list cards re-check it
                                     "thumbnail": f"{CLOUD}/front.jpg?_a=owner-{MARK}#{MARK}",
                                     "market_values": {"status": "error", "error": f"{MARK} upstream says no"},
                                     "reconditioning_items": [
                                         {"category": "Tyres", "label": "Tyres", "amount_zar": 4000,
                                          "photos": [f"{CLOUD}/recon/t.jpg?sig={MARK}",
                                                     "http://images.example.com/tradeapp/image/upload/plain.jpg"],
                                          "supplier": {"contact_phone": MARK}},
                                         {"label": OFFER_TEXT, "amount_zar": 8001015009087}],
                                     # private data nested inside vehicle data, and a field nobody has classified yet
                                     "reports": {"kredo_cartrust": {"status": "completed", "vin": "WVWZZZ1KZAW000002",
                                                                    "ordered_by_email": f"{MARK}@b.example",
                                                                    "ordered_by_id": "ub", "cost_zar": 777777}},
                                     "future_private_field": MARK})
    order = {"submission_id": SUB_B, "status": "delivered", "ordered_by": "ub", "ordered_by_name": MARK,
             "dealer_id": "ub", "cost_zar": 777777, "ordered_at": "2026-11-30T08:00:00+00:00"}
    await db.report_orders.insert_many([
        {**order, "id": "ro-b", "type": "bmw_options", "result_data": {
            "status": "ok", "source": "bimmervin.xyz", "vin": "WVWZZZ1KZAW000002", "model": "G30 JC52",
            "options": [{"code": "403", "kind": "SA", "description": "Glass roof, electric"}, "Sunroof",
                        {"code": "62123456789012345678", "kind": "SA", "owner": MARK}],
            "raw_vehicle_order": {"owner": MARK}, "owner_email": MARK}},
        {**order, "id": "ro-b2", "type": "kredo_vin_history", "result_data": {
            "vin": "WVWZZZ1KZAW000002", "claim_count": 1, "claims": [{
                "id": f"CLM-{MARK}", "accident_date": "2022-03-04", "creation_date": "2022-03-10", "country": "ZA",
                "manufacturer": "VOLKSWAGEN", "model": "POLO", "mileage_at_claim": "45000",
                "damage_locations": ["front", "front-left", OFFER_TEXT], "glass_damage": True, "claimant": MARK}]}},
        {**order, "id": "ro-b3", "type": "landrover_osh", "result_data": JLR_OSH},
        # a retired mock report: no projection, so no result data at all
        {**order, "id": "ro-b4", "type": "lightstone_verification",
         "result_data": {"summary": MARK, "sections": {"Owner": {"Name": MARK}}}},
    ])
    await db.stock_items.insert_one({"id": "stock-b", **b, "submission_id": SUB_B, "make_name": MARK, "sold": False})
    await db.suppliers.insert_one({"id": "sup-b", "dealership_id": "DB", "name": f"{MARK} Panel Beaters"})
    await db.drafts.insert_one({"id": "draft-b", **b, "data": {"note": MARK}})
    await db.vin_report_orders.insert_one({"id": "vro-b", "user_id": "ub", "dealership_id": "DB", "vin": "WVWZZZ1KZAW000002",
                                           "status": "complete", "reference": f"VR-{MARK}"})
    await db.cover_offers.insert_one({"id": "cov-b", "submission_id": SUB_B, "agent_user_id": "ub", "dealership_id": "DB",
                                      "amount_zar": 1000, "note": MARK})
    await db.dealerships.update_one({"id": "DB"}, {"$set": {"name": f"{MARK} Motors"}})
    await db.users.update_one({"id": "ub"}, {"$set": {"dealer_info": {"first_name": MARK},
                                                      "profile_pic": f"{CLOUD}/profile_pic.jpg?token={MARK}",
                                                      "cover_photo": "https://evil.example/cover.jpg"}})
    from core import photo_store, user_photos
    assert await photo_store.move_existing() == 1  # the photos move off the record as on every server (#546)
    assert await user_photos.move_existing() >= 1  # and the people's pictures off theirs (#585)
    assert not {"profile_pic", "cover_photo"} & set(await db.users.find_one({"id": "ub"}, {"_id": 0}))


def snapshot_b(db):
    async def snap():
        out = {}
        for coll in ("submissions", "stock_items", "suppliers", "drafts", "vin_report_orders", "cover_offers",
                     "dealerships"):
            out[coll] = await db[coll].find({"$or": [{"dealership_id": "DB"}, {"id": "DB"}]}, {"_id": 0}).to_list(None)
        return json.dumps(out, sort_keys=True, default=str)
    return snap()


def diff(before, after):
    import difflib
    return "\n".join(line for line in difflib.unified_diff(json.dumps(json.loads(before), indent=1).splitlines(),
                      json.dumps(json.loads(after), indent=1).splitlines(), lineterm="", n=0) if line[:1] in "+-")


def run_as_dealer_a(monkeypatch, scenario):
    """test_api_core's world (dealerships DA and DB, users a, b, admin) plus B's records and a cover agent at A.
    Vendors are never called: any outbound HTTP fails at once."""
    from test_api_core import run

    async def no_network(self, request):
        raise httpx.ConnectError("network disabled in tenancy tests")
    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", no_network)

    async def wrapped(api, tokens, db):
        import governance
        import server
        monkeypatch.setattr(governance, "_db", db)
        await seed_b(db)
        await db.users.insert_one({"id": "agent", "email": "agent@example.com", "role": "dealer", "dealership_id": "DA",
                                   "is_cover_agent": True, "active": True})
        tokens["agent"] = server.sign_token("agent", "agent@example.com", "dealer")
        return await scenario(api, tokens, db)
    return run(monkeypatch, wrapped)


# A cover agent may read another dealership's submission only through these, which hide TradeAPP's price and the
# owner's private data, and may place or decline a cover on it. The submitter's name and dealership, and the paid
# vehicle data, stay visible to cover agents (client decisions, 1 December 2026).
AGENT_MAY = {("GET", "/api/submissions/{sub_id}"), ("GET", "/api/submissions/{sub_id}/covers"),
             # The separately rendered, agent-redacted PDF uses the same coverable-car access check.
             ("GET", "/api/cover/submissions/{sub_id}/trust-report.pdf"),
             ("PUT", "/api/cover/views/{sub_id}"),
             ("GET", "/api/cover/submissions/{sub_id}"), ("POST", "/api/cover/submissions/{sub_id}/decline"),
             # only {history_arriving}, under the same coverable-car check as the detail above (#839)
             ("GET", "/api/cover/submissions/{sub_id}/history-arriving"),
             ("DELETE", "/api/cover/submissions/{sub_id}/decline"), ("POST", "/api/submissions/{sub_id}/covers"),
             # the owner's vehicle reports, viewable to price the cover (client decision, 1 December 2026)
             ("GET", "/api/submissions/{sub_id}/reports"), ("GET", "/api/submissions/{sub_id}/reports/{report_type}.pdf"),
             # the same record's photos, through the same allowlist, loaded after the car opens (#513)
             ("GET", "/api/submissions/{sub_id}/media"),
             # one of those photos, by its link (#546): only an allowlisted photo's display copy, never the disc
             ("GET", "/api/submissions/{sub_id}/photos/{digest}"),
             # the submitter's pictures by their links (#585): the real images the record's allowlist gives
             ("GET", "/api/submissions/{sub_id}/people/{user_id}/photos/{digest}"),
             # its market values, through the same allowlist, for the "Fetching" card's poll (#551)
             ("GET", "/api/submissions/{sub_id}/market-values"),
             # Save for later (#687): PUT is allowed exactly where the cover page is (routes.cover.coverable_car, the same
             # rule, one plain 404 otherwise); DELETE only removes the caller's own saved row and never reads the car
             # (test_saved_cars.py proves both, and that nothing of another agent's is touched)
             ("PUT", "/api/cover/saved-cars/{sub_id}"), ("DELETE", "/api/cover/saved-cars/{sub_id}")}

# Endpoints whose first checks (report type, body fields) would otherwise stop a generic request
# before the ownership check: called with real bodies, each must refuse dealer A and A's cover agent.
OWNER_ONLY = [
    ("POST", f"/api/submissions/{SUB_B}/reports", {"type": "bmw_options"}),
    ("POST", "/api/kredo/tu-values", {"submission_id": SUB_B}),
    ("POST", "/api/kredo/vin-history", {"submission_id": SUB_B, "vin": "WVWZZZ1KZAW000002"}),
    ("GET", f"/api/submissions/{SUB_B}/reconditioning.pdf", None),
    ("GET", f"/api/submissions/{SUB_B}/valuation.pdf", None),
    ("POST", f"/api/submissions/{SUB_B}/market-values/refresh", None),
    ("POST", f"/api/submissions/{SUB_B}/market-analysis", None),
    ("POST", f"/api/submissions/{SUB_B}/reconditioning/0/supplier", {"supplier_id": None}),
]


# Shared links (#1092) are a deliberate bearer capability: the link's secret, not a session, opens one car's valuation
# details and photos. A session alone, with no token or a made-up one, gets the same "gone" (410) as anyone; these
# probe B's world with a made-up token. test_share_links proves a live link opens only its own car's photos.
BEARER = ["/api/share?token=" + "x" * 32, "/api/share/status?token=" + "x" * 32,
          f"/api/share/photos/{'0' * 40}?token={'x' * 32}"]


def test_no_dealer_reaches_another_dealers_data(monkeypatch):
    async def scenario(api, tokens, db):
        before = await snapshot_b(db)
        body, results = bodies(), []
        body["POST", "/api/helpdesk/tickets/{tid}"] = {"version": 1, "message": "Support follow-up"}
        body["POST", "/api/helpdesk/tickets/{tid}/issue"] = {
            "version": 1, "title": "Unexpected refresh", "description": "Refresh closes the preview."}
        body["PUT", "/api/external-dealers/{contact_id}"] = {
            "name": "West Motors", "person": "Test Buyer", "email": "buyer@example.org",
            "mobile": "0821234567", "permission": True, "version": "other"}
        body["POST", "/api/submissions/{sub_id}/external-covers"] = {"amount": 1, "send": False, "contact_id": "x", "contact_version": "x"}
        body["POST", "/api/submissions/{sub_id}/external-covers/{cover_id}"] = {"action": "remove", "revision": "x"}
        for method, path in all_routes():
            if not path.startswith("/api/") or path.startswith("/api/admin") or "/partner/" in path:
                continue
            for who in ("a", "agent"):
                r = await api.request(method, fill(path), headers=auth(tokens[who]),
                                      json=body.get((method, path), {}) if method != "GET" else None)
                # SD-7: a cover agent sees whose car it is, by the dealership's present name (#1499). Nothing else.
                text = r.text.replace(f'"company_name":"{MARK} Motors"', "") if who == "agent" else r.text
                results.append((method, path, who, r.status_code, MARK in text or "777777" in text))
        for method, url, payload in OWNER_ONLY:
            for who in ("a", "agent"):
                r = await api.request(method, url, headers=auth(tokens[who]), json=payload)
                results.append((method, url, f"{who} (owner-only)", r.status_code, MARK in r.text or "777777" in r.text))
        for url in BEARER:
            for who in ("a", "agent"):
                r = await api.get(url, headers=auth(tokens[who]))
                results.append(("GET", url, f"{who} (bearer)", r.status_code, MARK in r.text or "777777" in r.text))
        return results, diff(before, await snapshot_b(db))

    results, changed = run_as_dealer_a(monkeypatch, scenario)
    # Every route was called, and every route that takes a record id got past body validation to its own checks:
    # a 422 there would mean the ownership check was never exercised, so it would prove nothing.
    assert len({(m, p) for m, p, *_ in results}) > 100
    unreached = sorted({(m, p) for m, p, who, code, _ in results if "{" in p and code == 422})
    assert unreached == [], f"record routes stopped at validation (add a body or an OWNER_ONLY probe): {unreached}"
    leaks = [r for r in results if r[4]]
    opened = [r for r in results if "{" in r[1] and r[3] < 300 and not (r[2] == "agent" and (r[0], r[1]) in AGENT_MAY)]
    owner_only = [r for r in results if "owner-only" in r[2] and r[3] not in (403, 404)]
    bearer = [r for r in results if "bearer" in r[2] and r[3] != 410]
    assert bearer == [], f"a shared-link route answered without a live link: {bearer}"
    assert leaks == [], f"another dealer's data in a response: {leaks}"
    assert opened == [], f"another dealer's record answered: {opened}"
    assert owner_only == [], f"owner-only endpoint not refused: {owner_only}"
    assert not changed, f"another dealer's records were changed: {changed}"


def test_ticker_is_anonymous_across_dealerships(monkeypatch):
    async def scenario(api, tokens, db):
        await db.submissions.insert_one({"id": "sub-a", "dealership_id": "DA", "dealer_id": "ua", "year": 2021,
                                         "make_name": "Kia", "model_name": "Rio", "company_name": "A Motors",
                                         "dealer_first_name": "Ann", "created_at": "2026-11-02T00:00:00+00:00"})
        return (await api.get("/api/dealer/recent-submissions-ticker", headers=auth(tokens["a"]))).json()["entries"]

    entries = run_as_dealer_a(monkeypatch, scenario)
    own = [e for e in entries if e["id"] == "sub-a"]
    others = [e for e in entries if e["id"] != "sub-a"]
    assert own and own[0]["dealership_name"] == "A Motors"           # your own dealership's activity keeps its names
    assert others and all(e["first_name"] == "A dealer" and not e["dealership_name"] for e in others)
    assert MARK not in json.dumps(entries) and SUB_B not in json.dumps(entries)



def test_today_ticker_uses_sast_midnight_across_dealerships(monkeypatch):
    from routes import submissions

    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            return datetime(2030, 1, 2, 0, 30, tzinfo=timezone.utc).astimezone(tz)

    path = "/api/dealer/recent-submissions-ticker?today=true"
    start = "2030-01-01T22:00:00+00:00"
    yesterday = "2030-01-01T21:59:59+00:00"

    async def scenario(api, tokens, db):
        assert (await api.get(path)).status_code == 401
        # FastAPI reads each route's types on the first request: the fake clock waits until after it (#955)
        monkeypatch.setattr(submissions, "datetime", Clock)
        car = {"dealership_id": "DB", "year": 2022, "make_name": "Ford", "model_name": "Ranger", "derivative_name": "2.0D XLT",
               "dealer_first_name": MARK, "company_name": MARK, "seeking_cover": True}
        await db.submissions.insert_many([
            {**car, "id": "private-foreign", "created_at": start},
            {**car, "id": "old", "created_at": yesterday},
            {**car, "id": "future", "created_at": "2030-01-02T22:00:00+00:00"},
            {**car, "id": "removed", "created_at": start, "retracted": True},
            {**car, "id": "legacy", "dealership_id": "DA", "submitted_at": start, "company_name": "Fourbuy",
             "dealer_first_name": "Dave"},
        ])
        for key, stamp in [("fresh", "2030-01-01T22:23:00+00:00"), ("old", yesterday)]:
            await db.public_submissions.insert_one({"id": key, "created_at": stamp,
                                                    "vehicle": {"year": 2020, "make": "Kia", "model": "Rio", "derivative": "1.4 LS"}})
            await db.cover_offers.insert_one({"id": key, "submission_id": key, "agent_user_id": "ub",
                                              "created_at": stamp, "price_zar": 345678})
        response = await api.get(path, headers=auth(tokens["a"]))
        response.raise_for_status()
        return response.json()

    feed = run_as_dealer_a(monkeypatch, scenario)
    assert feed["day"] == "2030-01-02" and feed["covers_today"] == 1
    assert len(feed["entries"]) == 3
    assert feed["change_version"] and feed["server_time"]
    assert feed["entries"][0]["action"] == "evaluation"
    assert feed["entries"][0]["created_at"] == start
    # The owner asked for the derivative on every car, other dealers' included (#1552); who has it stays private.
    assert [(e["make"], e["derivative"]) for e in feed["entries"]] == [("Kia", "1.4 LS"), ("Ford", "2.0D XLT"), ("Ford", "2.0D XLT")]
    assert {e["first_name"] for e in feed["entries"]} == {"Dave", "Someone", "A dealer"}
    assert [e["submission_id"] for e in feed["entries"] if "submission_id" in e] == ["legacy"]
    assert all(private not in json.dumps(feed) for private in [MARK, "private-foreign", "345678"])


def test_cover_agents_get_the_allowlisted_vehicle_view(monkeypatch):
    """Typed projections keep the vehicle facts a cover agent prices from and drop everything else, at any depth:
    unknown keys, ids and account numbers (under known keys too), free text, foreign or tokenised image addresses,
    and camera metadata."""
    from core import cover_view

    async def scenario(api, tokens, db):
        h = auth(tokens["agent"])
        detail = (await api.get(f"/api/submissions/{SUB_B}", headers=h)).json()["submission"]
        cover = (await api.get(f"/api/cover/submissions/{SUB_B}", headers=h)).json()
        listed = (await api.get("/api/cover/submissions", headers=h)).json()["submissions"]
        reports = (await api.get(f"/api/submissions/{SUB_B}/reports", headers=h)).json()["reports"]
        pdf = await api.get(f"/api/submissions/{SUB_B}/reports/landrover_osh.pdf", headers=h)
        media = (await api.get(f"/api/submissions/{SUB_B}/media", headers=h)).json()["media"]
        interior = await api.get(media["photos"]["interior"])  # the photo link, as an <img> loads it
        return detail, cover, listed, reports, pdf.status_code, media, interior

    detail, cover, listed, reports, pdf_status, media, interior = run_as_dealer_a(monkeypatch, scenario)
    card = next(s for s in listed if s["id"] == SUB_B)
    # Client decision SD-7: whose car it is, by the dealership's present name, not the copy on the car (#1499).
    assert detail.pop("company_name") == cover["submission"].pop("company_name") == f"{MARK} Motors"
    # The record carries no photos (#546); /media links the display copies of the allowlisted photos, no licence disc,
    # and the cover view the same photos
    assert not {"photos", "license_disk_photo", "submitter_profile_pic", "submitter_cover_photo"} & set(detail)
    assert set(media) == {"photos", "photo_details"}  # the submitter's picture is a link here: not passed on (#148)
    assert cover["submission"]["photos"] == media["photos"] and "license_disk_photo" not in cover["submission"]
    own_link = f"/api/submissions/{SUB_B}/photos/"

    def without_own_links(view):  # our photo links carry their grant after "?"; every other "?" is a leak
        if isinstance(view, dict):
            return {k: without_own_links(v) for k, v in view.items()}
        if isinstance(view, list):
            return [without_own_links(v) for v in view]
        return "own photo link" if isinstance(view, str) and view.startswith(own_link) else view

    for view in (detail, cover, card, reports, media):
        text = json.dumps(without_own_links(view))
        for secret in (MARK, "777777", "ordered_by", "8001015009087", "62123456789", "R250 000", "Oak Street",
                       "evil.example", "?", "#", "data:text", "javascript:"):
            assert secret not in text, secret
    assert pdf_status == 200                                      # the PDF is built from the same view

    assert detail["vin"] == "WVWZZZ1KZAW000002"                   # the vehicle facts
    assert "submitter_profile_pic" not in media and "submitter_cover_photo" not in media  # links: never passed on
    assert "future_private_field" not in detail                  # unclassified fields stay private by default
    assert "service_history" not in detail                       # typed text instead of one of the app's choices
    assert detail["accident_damage_types"] == ["Cosmetic"] and detail["paint_quality"] == "Fair"
    assert detail["reconditioning_items"] == [{"category": "Tyres", "label": "Tyres", "amount_zar": 4000,
                                               "photos": []}]   # typed label, ID amount, links: gone
    assert detail["reports"]["kredo_cartrust"] == {"status": "completed", "vin": "WVWZZZ1KZAW000002"}
    assert detail["market_values"] == {"status": "error"}         # no raw upstream error text

    # images: inline photos only, in the six slots (a link, whatever its host, is never passed on, #148); inline photos
    # are display copies, without metadata
    assert set(media["photos"]) == {"interior"}
    assert card["thumbnail"] is None and "photos" not in card
    import io
    from PIL import Image
    assert media["photos"]["interior"].startswith(own_link) and interior.headers["content-type"] == "image/webp"
    assert MARK.encode() not in interior.content and not dict(Image.open(io.BytesIO(interior.content)).getexif())

    # TradeAPP's AI write-ups: typed numbers and classified narrative only
    ma = detail["market_analysis"]
    assert set(ma) == {"generated_at", "model", "analysis", "inputs_unverified"}  # the label is shown to agents too
    assert set(ma["analysis"]) == {"estimated_market_range_zar", "retail_price_estimate_zar", "confidence",
                                   "year_positioning", "key_factors"}   # AI trade price and margin: hidden (SD-7)
    assert ma["analysis"]["key_factors"] == ["Full service history"]
    narrative = ma["analysis"]["year_positioning"]
    assert len(narrative) <= 600 and narrative.startswith("2020 Polos list around R230 000")
    assert "082 123 4567" not in narrative and "@" not in narrative   # defence in depth inside allowed narrative
    assert detail["tyre_estimate"]["estimate"]["recommended_brands"] == ["Continental"]
    assert detail["vehicle_insights"]["insights"]["recalls"] == [{
        "title": "Rear seatbelt latch", "summary": "The rear seatbelt may unlatch in a sharp lane change.",
        "severity": "medium", "year_range": "2018-2020"}]
    assert detail["outvin_spec"]["options"] == [{"code": "PJ5", "kind": "OPT", "description": "Panoramic roof"}]

    # vendor reports: a projection per type, no job numbers, addresses or claim references
    by_type = {r["type"]: r for r in cover["report_orders"]}
    assert by_type["bmw_options"]["result_data"]["options"] == [
        {"code": "403", "kind": "SA", "description": "Glass roof, electric"}, {"kind": "SA"}]
    claim = by_type["kredo_vin_history"]["result_data"]["claims"][0]
    assert claim["damage_locations"] == ["front", "front-left"] and "id" not in claim
    osh = by_type["landrover_osh"]["result_data"]
    assert osh["last_service"] == {"type": "Annual Service", "distance": "45 000 km", "date": "2024-03-01",
                                   "repairer_name": "Land Rover Sandton", "service_items": ["Oil and filter"]}
    assert osh["services"] == [{"repairer": "Land Rover Sandton", "job_date": "2024-03-01", "odometer": "45 000",
                                "details": "Annual service"}]
    assert "result_data" not in by_type["lightstone_verification"]
    assert {r["type"] for r in reports} == set(by_type)


def _config_env():  # core.config needs these when this test runs alone
    for k in ("JWT_SECRET", "ADMIN_PASSWORD"):
        os.environ.setdefault(k, "test-only")
    os.environ.setdefault("DB_NAME", "unused")


def test_ai_narrative_needs_a_verified_prompt_version_not_a_date():
    """Narrative reaches a cover agent only from a write-up stamped with a verified prompt version. One without a stamp
    (older, imported, or from an old worker) or with an unknown stamp shows only its typed numbers, even when dated
    after the prompt fix or in the future. The AI trade price and margin never show (SD-7, unconfirmed)."""
    _config_env()
    from core.cover_view import AI_PROMPT_VERSION, for_cover_agent
    dated_later = {"generated_at": "2027-06-01T00:00:00+00:00", "model": "gpt-5.2"}
    for stamp in ({}, {"prompt_version": "vehicle-only-0"}, {"prompt_version": None}, {"prompt_version": [AI_PROMPT_VERSION]}):
        old = for_cover_agent({"market_analysis": {**dated_later, **stamp, "analysis": MARKET_ANALYSIS["analysis"]},
                               "tyre_estimate": {**dated_later, **stamp, "estimate": TYRE_ESTIMATE["estimate"]},
                               "vehicle_insights": {**dated_later, **stamp, "insights": VEHICLE_INSIGHTS["insights"]}})
        # An unstamped or unknown market estimate is out of date: no figures and no text (#122, #371 review).
        assert old["market_analysis"] == {"outdated": True}, stamp
        assert old["tyre_estimate"]["estimate"] == {"set_of_four_zar": {"low": 4800, "high": 7600, "typical": 6000},
                                                    "total_replacement_estimate_zar": 6800, "confidence": "high"}, stamp
        assert old["vehicle_insights"]["insights"] == {}, stamp
    stamped = {"generated_at": "2026-11-01T00:00:00+00:00", "model": "gpt-5.2", "prompt_version": AI_PROMPT_VERSION}
    new = for_cover_agent({"market_analysis": {**stamped, "analysis": MARKET_ANALYSIS["analysis"]}})["market_analysis"]
    assert "year_positioning" in new["analysis"] and "key_factors" in new["analysis"]
    assert "prompt_version" not in new
    for view in (old, new):
        assert "trade_price_estimate_zar" not in json.dumps(view) and "margin_pct" not in json.dumps(view)


def test_generated_write_ups_are_stamped_with_their_prompt_version():
    """Every write-up shown to cover agents records the prompt version that produced it."""
    import ast
    from pathlib import Path
    tree = ast.parse((Path(__file__).resolve().parents[1] / "routes" / "submission_ai.py").read_text(encoding="utf-8"))
    stamped = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Dict):
            keys = {k.value for k in node.keys if isinstance(k, ast.Constant)}
            if "prompt_version" in keys:
                stamped |= keys & {"analysis", "estimate", "insights"}
    assert stamped == {"analysis", "estimate", "insights"}


def test_inline_photos_are_bounded_before_decoding(monkeypatch):
    """A small file declaring a huge image is refused from its header, never decoded; an oversized output is
    dropped."""
    _config_env()
    import base64
    import io
    from PIL import Image, ImageFile
    from core import cover_view

    def png(w, h):
        buf = io.BytesIO()
        Image.new("1", (w, h)).save(buf, "PNG")
        return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()

    bomb = png(6000, 5000)                                    # 30 megapixels in a few kilobytes
    assert len(bomb) < 100_000
    decoded = []
    monkeypatch.setattr(ImageFile.ImageFile, "load", lambda self: decoded.append(1))
    assert cover_view._image(bomb) is None and decoded == []  # refused before any pixel was decoded
    monkeypatch.undo()
    assert cover_view._image(png(100, 100)).startswith("data:image/png;base64,")
    monkeypatch.setattr(cover_view, "MAX_INLINE_BYTES", 10)
    assert cover_view._image(png(100, 100)) is None          # output over the cap: dropped


def test_market_analysis_prompt_carries_vehicle_data_only():
    """The AI write-up is shown to cover agents as narrative, so its prompt may hold vehicle data only: never the
    owner's offer, TradeAPP's price, deal data, contact details or anything a dealer typed outside the pickers."""
    from services.market_analysis_context import _market_analysis_context
    prompt = _market_analysis_context({
        "make_name": "VW", "model_name": "Polo", "derivative_name": "1.0 TSI", "year": 2020, "mileage": 60000,
        "colour": "White", "service_history": OFFER_TEXT, "accident_damage": True,
        "accident_damage_types": ["Cosmetic", OFFER_TEXT], "reconditioning_total_zar": 4000,
        "reconditioning_items": [{"label": OFFER_TEXT, "amount_zar": 4000}],
        "price": 777777, "price_notes": MARK, "dealer_offer": {"note": MARK}, "deal": {"note": MARK},
        "dealer_email": f"{MARK}@b.example", "dealer_phone": MARK, "company_name": MARK, "dealer_first_name": MARK})
    for secret in (MARK, "777777", "R250 000", "Oak Street"):
        assert secret not in prompt, secret
    assert "Polo" in prompt and "Cosmetic" in prompt and "Other R4 000" in prompt


def test_the_prompt_version_names_the_prompt_code_that_was_checked():
    """AI_PROMPT_VERSION stands for the prompt-building code as checked (vehicle data only). If that code changes,
    this fails until the prompt is checked again, given a new version in VERIFIED_PROMPTS, and AI_PROMPT_SOURCE is
    updated: a stamp can't name a prompt it wasn't produced by."""
    _config_env()
    import hashlib
    import inspect
    from core.cover_view import AI_PROMPT_SOURCE, AI_PROMPT_VERSION, VERIFIED_PROMPTS
    from routes import submission_ai
    from services.market_analysis_context import _market_analysis_context, live_listings_lines
    # The prompts read the car through _prompt_inputs and the _PROMPT_INPUTS field lists (#537; the market estimate's
    # too, #371): both are part of the checked prompt code, so a field added to a list fails this too. So is the
    # helper that writes the market dossier's advert lines (live_listings_lines).
    src = "".join(inspect.getsource(f) for f in (_market_analysis_context, submission_ai.market_analysis,
                                                   submission_ai._market_analysis,  # #1499: behind the claim too
                                                   submission_ai.tyre_estimate, submission_ai.vehicle_insights,
                                                   # #634: the prompts are built in these, behind the claim
                                                   submission_ai._tyre_estimate, submission_ai._vehicle_insights,
                                                   submission_ai._prompt_inputs, live_listings_lines))
    src += repr(sorted(submission_ai._PROMPT_INPUTS.items()))
    now = hashlib.sha256(src.replace("\r\n", "\n").encode()).hexdigest()[:16]
    assert now == AI_PROMPT_SOURCE, (
        f"The AI write-up prompt code changed ({now}). Check it still carries vehicle data only, then set a new "
        f"AI_PROMPT_VERSION (add it to VERIFIED_PROMPTS) and AI_PROMPT_SOURCE = {now!r} in core/cover_view.py.")
    assert AI_PROMPT_VERSION in VERIFIED_PROMPTS
