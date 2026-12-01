"""Tenancy: no dealer can reach another dealer's data. Every API route is discovered from the app itself, so a new
endpoint is covered without anyone remembering to add it. Dealer A (plain, and a cover agent at A) calls every
route with dealership B's record ids, and every list route; nothing of B's may come back, and nothing of B's may
change. Exceptions are listed with the business reason."""
import json
import os
import re

import httpx
from test_api_core import URL, auth, pytestmark  # noqa: F401  (pytestmark: skip without a database)

MARK = "ZEBRA"  # in every one of B's records, so a leak shows up as this word in a response

B_IDS = {  # the path prefix decides which of B's records an id parameter points at
    "/api/stock/": "stock-b", "/api/suppliers/": "sup-b", "/api/drafts/": "draft-b", "/api/vin-reports/": "vro-b",
    "/api/billing/my-invoice/": "inv-b", "/api/push/events/": "push-b",
}
SUB_B = "sub-zb"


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
        return {"dealership_id": "DB", "user_id": "ub", "dealer_id": "ub", "report_type": "kredo_cartrust",
                "index": "0", "invoice_id": "inv-b", "order_id": "vro-b", "vin": "WVWZZZ1KZAW000002"}.get(name, "x")
    return re.sub(r"{(\w+)(?::\w+)?}", one, path)


async def seed_b(db):
    b = {"dealership_id": "DB", "dealer_id": "ub"}
    await db.submissions.insert_one({"id": SUB_B, "reference": "TA-99", **b, "status": "priced", "vin": "WVWZZZ1KZAW000002",
                                     "year": 2020, "make_name": "VW", "model_name": "Polo", "created_at": "2026-11-01T00:00:00+00:00",
                                     # the owner's private data: never shown to another dealer, cover agents included
                                     "price": 777777, "price_notes": MARK, "dealer_offer": {"note": MARK},
                                     "deal": {"note": MARK}, "dealer_email": f"{MARK}@b.example", "dealer_phone": MARK,
                                     "stock_number": MARK, "priced_at": "2026-11-30T00:00:00+00:00",
                                     # shown to cover agents by design (vehicle facts) or pending a client decision
                                     # (who submitted): no marker
                                     "company_name": "Beta Motors", "dealer_first_name": "Bea",
                                     "market_analysis": {"note": "ok", "requested_by_email": MARK,
                                                         # private details inside free text under innocuous keys
                                                         "summary": "Owner: call 082 123 4567 or bea@beta.example, "
                                                                    "ID 8001015009087. Clean Polo, full history."},
                                     "photos": {"front": "https://img.example/front.jpg", "front_quarter": "javascript:x",
                                                "selfie_of_owner": "https://img.example/me.jpg"},
                                     "market_values": {"status": "error", "error": f"{MARK} upstream says no"},
                                     "reconditioning_items": [{"label": "tyres", "amount_zar": 4000,
                                                               "supplier": {"contact_phone": MARK}}],
                                     # private data nested inside vehicle data, and a field nobody has classified yet
                                     "reports": {"kredo_cartrust": {"status": "completed", "vin": "WVWZZZ1KZAW000002",
                                                                    "ordered_by_email": f"{MARK}@b.example",
                                                                    "ordered_by_id": "ub", "cost_zar": 777777}},
                                     "future_private_field": MARK})
    await db.report_orders.insert_one({"id": "ro-b", "submission_id": SUB_B, "type": "bmw_options", "status": "delivered",
                                       "ordered_by": "ub", "ordered_by_name": MARK, "dealer_id": "ub", "cost_zar": 777777,
                                       "result_data": {"options": ["Sunroof"], "owner_email": MARK}})
    await db.stock_items.insert_one({"id": "stock-b", **b, "submission_id": SUB_B, "make_name": MARK, "sold": False})
    await db.suppliers.insert_one({"id": "sup-b", "dealership_id": "DB", "name": f"{MARK} Panel Beaters"})
    await db.drafts.insert_one({"id": "draft-b", **b, "data": {"note": MARK}})
    await db.vin_report_orders.insert_one({"id": "vro-b", "user_id": "ub", "dealership_id": "DB", "vin": "WVWZZZ1KZAW000002",
                                           "status": "complete", "reference": f"VR-{MARK}"})
    await db.dealer_invoices.insert_one({"id": "inv-b", "dealership_id": "DB", "reference": f"INV-{MARK}", "status": "issued",
                                         "total_zar": 50})
    await db.cover_offers.insert_one({"id": "cov-b", "submission_id": SUB_B, "agent_user_id": "ub", "dealership_id": "DB",
                                      "amount_zar": 1000, "note": MARK})
    await db.dealerships.update_one({"id": "DB"}, {"$set": {"name": f"{MARK} Motors"}})
    await db.users.update_one({"id": "ub"}, {"$set": {"dealer_info": {"first_name": MARK}}})


def snapshot_b(db):
    async def snap():
        out = {}
        for coll in ("submissions", "stock_items", "suppliers", "drafts", "vin_report_orders", "dealer_invoices",
                     "cover_offers", "dealerships"):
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
                                   "is_cover_agent": True, "active": True,
                                   "agreement_accepted_at": "2026-12-01T00:00:00+00:00"})
        tokens["agent"] = server.sign_token("agent", "agent@example.com", "dealer")
        return await scenario(api, tokens, db)
    return run(monkeypatch, wrapped)


# A cover agent may read another dealership's submission only through these, which hide TradeAPP's price and the
# owner's private data, and may place or decline a cover on it. The submitter's name and dealership, and the paid
# vehicle data, stay visible to cover agents (client decisions, 1 December 2026).
AGENT_MAY = {("GET", "/api/submissions/{sub_id}"), ("GET", "/api/submissions/{sub_id}/covers"),
             ("GET", "/api/cover/submissions/{sub_id}"), ("POST", "/api/cover/submissions/{sub_id}/decline"),
             ("DELETE", "/api/cover/submissions/{sub_id}/decline"), ("POST", "/api/submissions/{sub_id}/covers"),
             # the owner's vehicle reports, viewable to price the cover (client decision, 1 December 2026)
             ("GET", "/api/submissions/{sub_id}/reports"), ("GET", "/api/submissions/{sub_id}/reports/{report_type}.pdf")}

# Endpoints whose first checks (charge accepted, report type, body fields) would otherwise stop a generic request
# before the ownership check: called with real bodies, each must refuse dealer A and A's cover agent.
OWNER_ONLY = [
    ("POST", f"/api/submissions/{SUB_B}/reports", {"type": "bmw_options", "accepted_charge": True}),
    ("POST", "/api/kredo/tu-values", {"submission_id": SUB_B}),
    ("POST", "/api/kredo/vin-history", {"submission_id": SUB_B, "vin": "WVWZZZ1KZAW000002"}),
    ("GET", f"/api/submissions/{SUB_B}/reconditioning.pdf", None),
    ("GET", f"/api/submissions/{SUB_B}/valuation.pdf", None),
    ("GET", f"/api/submissions/{SUB_B}/profit-analysis.pdf", None),
    ("POST", f"/api/submissions/{SUB_B}/market-values/refresh", None),
    ("POST", f"/api/submissions/{SUB_B}/market-analysis", None),
    ("POST", f"/api/submissions/{SUB_B}/reconditioning/0/supplier", {"supplier_id": None}),
]


def test_no_dealer_reaches_another_dealers_data(monkeypatch):
    async def scenario(api, tokens, db):
        before = await snapshot_b(db)
        body, results = bodies(), []
        for method, path in all_routes():
            if not path.startswith("/api/") or path.startswith("/api/admin") or "/partner/" in path:
                continue
            for who in ("a", "agent"):
                r = await api.request(method, fill(path), headers=auth(tokens[who]),
                                      json=body.get((method, path), {}) if method != "GET" else None)
                results.append((method, path, who, r.status_code, MARK in r.text or "777777" in r.text))
        for method, url, payload in OWNER_ONLY:
            for who in ("a", "agent"):
                r = await api.request(method, url, headers=auth(tokens[who]), json=payload)
                results.append((method, url, f"{who} (owner-only)", r.status_code, MARK in r.text or "777777" in r.text))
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



def test_cover_agents_get_the_allowlisted_vehicle_view(monkeypatch):
    """The allowlist keeps the vehicle facts a cover agent prices from, and nothing private, at any depth."""
    async def scenario(api, tokens, db):
        detail = (await api.get(f"/api/submissions/{SUB_B}", headers=auth(tokens["agent"]))).json()["submission"]
        cover = (await api.get(f"/api/cover/submissions/{SUB_B}", headers=auth(tokens["agent"]))).json()
        return detail, cover

    detail, cover = run_as_dealer_a(monkeypatch, scenario)
    for view in (detail, cover):
        text = json.dumps(view)
        assert MARK not in text and "777777" not in text and "ordered_by" not in text
    assert detail["vin"] == "WVWZZZ1KZAW000002" and detail["company_name"] == "Beta Motors"   # client decisions
    assert detail["reconditioning_items"] == [{"label": "tyres", "amount_zar": 4000}]
    assert detail["reports"]["kredo_cartrust"] == {"status": "completed", "vin": "WVWZZZ1KZAW000002"}
    assert cover["report_orders"][0]["result_data"] == {"options": ["Sunroof"]}
    assert "future_private_field" not in detail                  # unclassified fields stay private by default
    summary = detail["market_analysis"]["summary"]
    assert "082" not in summary and "@" not in summary and "8001015009087" not in summary
    assert "Clean Polo, full history." in summary                 # the vehicle facts in the text remain
    assert detail["photos"] == {"front": "https://img.example/front.jpg"}   # known slots, image addresses only
    assert detail["market_values"] == {"status": "error"}         # no raw upstream error text
