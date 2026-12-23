"""Billing follows a dealer group's change (#1499): a dealership joining or leaving, who pays, a deleted or restored group.
Nobody is billed twice, nothing owed is dropped, a started client can always be stopped, and a final tax invoice carries
the client's own details. Lago is faked (test_billing_core.FakeLago)."""
import httpx
import pytest
from fastapi import FastAPI

from billing import clients, credits, config, dunning, install, invoice_docs, notices
from routes import admin_dealers, dealer_groups, governance as governance_routes
from test_api_core import auth, pytestmark, run  # noqa: F401
from test_billing_core import FakeLago, _on, _pass, _seed_prices, bill, charges
from test_billing_payments import fresh, open_invoice, outbox  # noqa: F401  fresh: autouse

GROUPS = "/api/admin/dealer-groups"
CLIENTS = "/api/admin/billing/clients"


def with_groups(monkeypatch, scenario):
    """`scenario(call, db, lago)`: an admin's requests to an app with billing, the dealer group and the trash routes."""
    import governance
    import server  # noqa: F401  loaded as the process has it, before billing is switched on
    _on(monkeypatch)
    monkeypatch.setenv("BILLING_ADMIN_EMAIL", "owner@tradeapp.example")

    async def go(_api, tokens, db):
        monkeypatch.setattr(governance, "_db", db)  # another test file may have left its own here
        app = FastAPI()
        assert install(app, set())
        app.include_router(dealer_groups.router, prefix="/api")
        app.include_router(admin_dealers.router, prefix="/api")
        app.include_router(governance_routes.router)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t", headers=auth(tokens["admin"])) as api:
            async def call(method, path, body=None, want=200):
                r = await api.request(method, path, json=body)
                assert r.status_code == want, (method, path, r.status_code, r.text)
                return r.json()
            await _seed_prices(db)
            await db.dealerships.update_one({"id": "DA"}, {"$set": {"name": "A Motors", "address": "1 Main Rd, Cape Town",
                                                                      "accounts_contact": {"email": "accounts@a.example"}}})
            await db.dealerships.update_one({"id": "DB"}, {"$set": {"name": "B Motors", "vat_no": "4222222222"}})
            return await scenario(call, db, FakeLago())
    return run(monkeypatch, go)


async def client(db, cid) -> dict:
    return await db.billing_clients.find_one({"id": cid}, {"_id": 0}) or {}


def deleted_subs(lago) -> list:
    return [p for p in lago.paths("DELETE") if p.startswith("/subscriptions/")]


async def charge(db, key, payer, dealership="DA", **extra):
    await db.billing_charges.insert_one({"_id": key, "id": key, "item": "vin_report", "payer": payer, "dealership_id": dealership,
                                         "at": "2026-12-20T10:00:00+00:00", "status": "pending", **extra})


def test_joining_a_group_that_pays_ends_the_dealerships_own_billing(monkeypatch):
    async def scenario(call, db, lago):
        await call("POST", f"{CLIENTS}/dlr-DA/start")
        await call("PATCH", f"{CLIENTS}/dlr-DA", {"billing_email": "pay@a.example", "vat_no": "4123456789"})
        await _pass(lago)
        await charge(db, "report:1", "dlr-DA")
        before = await invoice_docs.client_details("dlr-DA")
        made = await call("POST", GROUPS, {"name": "The Group", "dealership_ids": ["DA", "DB"]})
        gid = made["group"]["id"]
        joined = await client(db, "dlr-DA")
        listed = [(c["id"], c["active"]) for c in (await call("GET", CLIENTS))["clients"]]
        # The group starts now; the dealership's last charge still reaches Lago before its own subscription ends.
        await call("POST", f"{CLIENTS}/grp-{gid}/start")
        await _pass(lago)
        return (made["billing"], joined, listed, gid, sorted(lago.subs), deleted_subs(lago), list(lago.events), before,
                await invoice_docs.client_details("dlr-DA"), await notices.client_recipients("dlr-DA"),
                await clients.payer_for("DA"))

    notes, joined, listed, gid, subs, ended, events, before, after, sent_to, payer = with_groups(monkeypatch, scenario)
    assert notes == ["A Motors: own billing stops, with a final invoice. Billing isn't started for The Group, so nothing "
                     "more is charged until you start it."]
    assert joined["active"] is False and joined["stopped_at"] and joined["sync_pending"] is True
    assert (f"grp-{gid}", False) in listed and not [c for c in listed if c[0] == "dlr-DA"]
    assert subs == [f"sub-grp-{gid}"] and ended == ["/subscriptions/sub-dlr-DA"] and events == ["report:1"]
    # The final invoice is addressed to the dealership as every invoice before it, and sent to the same people.
    assert before == after == {"name": "A Motors", "vat_number": "4123456789", "address": "1 Main Rd, Cape Town",
                               "billing_email": "pay@a.example"}
    assert sent_to[0] == "pay@a.example" and payer == f"grp-{gid}"


def test_joining_a_started_group_that_pays_says_so(monkeypatch):
    async def scenario(call, db, lago):
        gid = (await call("POST", GROUPS, {"name": "The Group", "dealership_ids": ["DB"]}))["group"]["id"]
        await call("POST", f"{CLIENTS}/grp-{gid}/start")
        await call("POST", f"{CLIENTS}/dlr-DA/start")
        put = await call("PATCH", f"{GROUPS}/{gid}", {"dealership_ids": ["DB", "DA"]})
        same = await call("PATCH", f"{GROUPS}/{gid}", {"name": "The Group"})
        out = await call("PATCH", f"{GROUPS}/{gid}", {"dealership_ids": ["DB"]})
        return put["billing"], same["billing"], out["billing"], await client(db, "dlr-DA")

    joined, same, left, rec = with_groups(monkeypatch, scenario)
    assert joined == ["A Motors: own billing stops, with a final invoice. The Group pays from now."] and same == []
    assert left == ["A Motors: no longer billed with the group. To go on billing, start it under Billing, Clients and "
                    "payers."]
    assert rec["active"] is False  # leaving never starts anything by itself


def test_a_payer_that_goes_on_paying_keeps_its_one_subscription(monkeypatch):
    """On its own, into a group whose dealerships each pay, and out again: one subscription throughout, never ended."""
    async def scenario(call, db, lago):
        await call("POST", f"{CLIENTS}/dlr-DA/start")
        await _pass(lago)
        gid = (await call("POST", GROUPS, {"name": "The Group", "dealership_ids": ["DB"]}))["group"]["id"]
        await call("PATCH", f"{CLIENTS}/grp-{gid}", {"payer_mode": "dealership", "overrides": {"vin_report": 500}})
        await call("POST", f"{CLIENTS}/grp-{gid}/start")
        await _pass(lago)
        joined = (await call("PATCH", f"{GROUPS}/{gid}", {"dealership_ids": ["DB", "DA"]}))["billing"]
        await charge(db, "report:2", "dlr-DA")
        await _pass(lago)
        await _pass(lago)  # whatever is left of the old client is done, and does nothing
        middle = (await client(db, "dlr-DA"), await client(db, f"grp-{gid}"), dict(lago.events), sorted(lago.subs), deleted_subs(lago))
        left = (await call("PATCH", f"{GROUPS}/{gid}", {"dealership_ids": ["DB"]}))["billing"]
        await _pass(lago)
        await _pass(lago)
        return (joined, middle, left, await client(db, "dlr-DA"), await client(db, f"grp-{gid}"), sorted(lago.subs),
                deleted_subs(lago), lago.plans[config.plan_code("dlr-DA")])

    joined, (old, group, events, subs, ended), left, own, group_after, subs_after, ended_after, plan = with_groups(monkeypatch, scenario)
    assert joined == ["A Motors: still paying directly, now at The Group's prices. The subscription goes on."]
    assert old["active"] is False and old["synced"] == [] and old["sync_pending"] is False
    assert sorted(group["synced"]) == ["dlr-DA", "dlr-DB"] and group["sync_pending"] is False
    assert list(events) == ["report:2"] and subs == ["sub-dlr-DA", "sub-dlr-DB"] and ended == []
    assert left == ["A Motors: billed directly from now, at the same prices. The subscription goes on. Stop it under Billing, "
                    "Clients and payers, if it shouldn't."]
    assert own["active"] is True and own["synced"] == ["dlr-DA"] and own["overrides"] == {"vin_report": 500} and own["sync_pending"] is False
    assert group_after["synced"] == ["dlr-DB"] and group_after["sync_pending"] is False
    assert subs_after == ["sub-dlr-DA", "sub-dlr-DB"] and ended_after == []
    assert next(c for c in plan["charges"] if c["billable_metric_code"] == "vin_report")["properties"] == {"amount": "5.00"}


def test_joining_at_a_higher_price_is_refused_until_the_admin_sorts_it_out(monkeypatch):
    async def scenario(call, db, lago):
        await call("PATCH", f"{CLIENTS}/dlr-DA", {"overrides": {"subscription": 1}})
        await call("POST", f"{CLIENTS}/dlr-DA/start")
        gid = (await call("POST", GROUPS, {"name": "The Group", "dealership_ids": ["DB"]}))["group"]["id"]
        await call("PATCH", f"{CLIENTS}/grp-{gid}", {"payer_mode": "dealership"})
        await call("POST", f"{CLIENTS}/grp-{gid}/start")
        no = await call("PATCH", f"{GROUPS}/{gid}", {"dealership_ids": ["DB", "DA"]}, want=409)
        kept = (await client(db, "dlr-DA"))["active"], (await db.dealer_groups.find_one({"id": gid}))["dealership_ids"]
        await call("POST", f"{CLIENTS}/dlr-DA/stop")
        yes = await call("PATCH", f"{GROUPS}/{gid}", {"dealership_ids": ["DB", "DA"]})
        return no["detail"], kept, yes["billing"]

    refused, kept, joined = with_groups(monkeypatch, scenario)
    assert refused == ("A Motors pays less now than at The Group's prices. Make the prices the same or stop billing it, then "
                       "change the group.")
    assert kept == (True, ["DB"])  # nothing was half done
    assert joined == ["A Motors: billed under The Group from now, because each of its dealerships pays for itself."]


LINES = {"street": " 5  Group Street ", "street2": "", "suburb": "Sandton", "city": "Johannesburg", "postal_code": "2196"}
ADDRESS = "5 Group Street, Sandton, Johannesburg, 2196"


def test_a_groups_billing_address_is_on_its_invoices_also_the_final_one(monkeypatch):
    """Typed with the group's other billing details, kept on the group in the shape a dealership's has (#834)."""
    drawn = []

    async def draw(doc, seller, to):
        drawn.append(to)
        return f"%PDF- to {to['address']}".encode()
    monkeypatch.setattr("pdf_documents.tax_invoice.render_tax_invoice_pdf", draw)
    monkeypatch.setenv("BILLING_SELLER", '{"legal_name": "S", "vat_number": "4", "registration_number": "1", "address": "A"}')

    async def scenario(call, db, lago):
        out = {"lone": (await call("PATCH", f"{CLIENTS}/dlr-DA", {"address_lines": LINES}, want=400))["detail"]}
        gid = (await call("POST", GROUPS, {"name": "The Group", "dealership_ids": ["DA", "DB"]}))["group"]["id"]
        cid = f"grp-{gid}"

        async def shown():
            return next(c["address_lines"] for c in (await call("GET", CLIENTS))["clients"] if c["id"] == cid)
        out["none"] = await shown()
        await call("PATCH", f"{CLIENTS}/{cid}", {"address_lines": LINES})
        out["shown"], out["kept"] = await shown(), await db.dealer_groups.find_one({"id": gid}, {"_id": 0, "address": 1, "name": 1})
        out["not started"] = await client(db, cid)
        await call("POST", f"{CLIENTS}/{cid}/start")
        await _pass(lago)
        out["lago"] = lago.customers[cid]["address_line1"]
        await open_invoice(db, "inv-1", payer=cid, lines=[], check="done")
        await invoice_docs.build_missing()
        # A new address goes to Lago with the next sync and on later invoices. The issued one never changes.
        await call("PATCH", f"{CLIENTS}/{cid}", {"address_lines": {**LINES, "street": "9 New Road"}})
        await _pass(lago)
        await invoice_docs.build_missing()
        out["lago after"] = lago.customers[cid]["address_line1"]
        out["issued"] = (await invoice_docs.load("inv-1", None))[0]
        await call("DELETE", f"{GROUPS}/{gid}")
        await _pass(lago)
        await open_invoice(db, "inv-2", payer=cid, lines=[], check="done")
        await invoice_docs.build_missing()
        out["final"] = (await invoice_docs.load("inv-2", None))[0]
        return out

    out = with_groups(monkeypatch, scenario)
    assert out["none"] is None and out["lone"].startswith("Change a dealership's address")
    assert out["shown"] == {**LINES, "street": "5 Group Street"} and out["kept"] == {"name": "The Group", "address": ADDRESS}
    assert out["not started"] == {}  # an address alone starts nothing and leaves no billing record
    new = ADDRESS.replace("5 Group Street", "9 New Road")
    assert out["lago"] == ADDRESS and out["lago after"] == new
    assert out["issued"] == f"%PDF- to {ADDRESS}".encode() and out["final"] == f"%PDF- to {new}".encode()
    assert [d["address"] for d in drawn] == [ADDRESS, new]  # drawn once each


def test_a_deleted_groups_invoices_holds_and_requests_still_say_its_name(monkeypatch):
    async def scenario(call, db, lago):
        gid = (await call("POST", GROUPS, {"name": "The Group", "dealership_ids": ["DA"]}))["group"]["id"]
        cid = f"grp-{gid}"
        await call("POST", f"{CLIENTS}/{cid}/start")
        await open_invoice(db, "inv-1", payer=cid)
        await open_invoice(db, "inv-2", payer="dlr-DB")
        await db.billing_holds.insert_one({"id": cid, "active": True, "reason": "unpaid", "since": "2026-12-21T08:00:00+00:00"})
        await credits.request(cid, {"id": "b1", "name": "Ten", "credits": 10, "price_cents": 45000}, "u")
        await call("DELETE", f"{GROUPS}/{gid}")
        base = "/api/admin/billing"
        late, one = await call("GET", f"{base}/overdue"), await call("GET", f"{base}/invoices/inv-1")
        rows = {"invoices": (await call("GET", f"{base}/invoices"))["invoices"], "overdue": late["invoices"],
                "requests": (await call("GET", f"{base}/credits"))["requests"], "invoice": [one["invoice"]]}
        return cid, {k: {r["payer"]: r.get("payer_name") for r in v} for k, v in rows.items()}, [h.get("payer_name") for h in late["holds"]]

    cid, names, holds = with_groups(monkeypatch, scenario)
    both = {cid: "The Group", "dlr-DB": None}  # a dealership's name comes with the client list
    assert names == {"invoices": both, "overdue": both, "requests": {cid: "The Group"}, "invoice": {cid: "The Group"}}
    assert holds == ["The Group"]


@pytest.mark.parametrize("again", [False, True], ids=["stopped", "started again"])
def test_charges_of_a_client_stopped_before_its_first_sync_are_not_lost(monkeypatch, again):
    """Lago never knew the payer, so nothing would send them: the owner invoices them by hand, or, when it was started
    again before that, they go on its next invoice. Once."""
    async def scenario(call, db, lago):
        await call("POST", f"{CLIENTS}/dlr-DA/start")
        await charge(db, "report:1", "dlr-DA")
        await call("POST", f"{CLIENTS}/dlr-DB/start")
        await charge(db, "report:2", "dlr-DB", "DB")
        await call("POST", f"{CLIENTS}/dlr-DA/stop")
        await _pass(lago)
        if again:
            await call("POST", f"{CLIENTS}/dlr-DA/start")
            await _pass(lago)
        for _ in range(2):
            async with lago.lago() as api:
                await dunning.send_late(api)
            await _pass(lago)
        return {r["id"]: r for r in await charges(db)}, await client(db, "dlr-DA"), await outbox(db, "billing:owner:late-refused")

    rows, rec, owner = with_groups(monkeypatch, scenario)
    assert rows["report:2"]["status"] == "sent" and "late" not in rows["report:2"]  # a client that goes on: as before
    assert rec["sync_pending"] is False
    if again:
        assert rows["report:1"]["status"] == "sent" and rows["report:1"]["late"]["state"] == "sent" and owner == []
    else:
        assert rows["report:1"]["status"] == "rejected" and rows["report:1"]["late"]["reason"] == "the client is no longer billed"
        assert rows["report:1"]["late"]["state"] == "refused" and len(owner) == 1
        assert "report:1" in owner[0]["payload"]["html"] and "by hand" in owner[0]["payload"]["html"]


def test_an_emptied_billing_detail_is_emptied_at_lago_too(monkeypatch):
    """Lago keeps the value of a field that is left out, so an emptied VAT number, email or address is sent as null."""
    def seen(lago, payer):
        return tuple(lago.customers[payer].get(k) for k in ("tax_identification_number", "email", "address_line1"))

    async def scenario(call, db, lago):
        await call("PATCH", f"{CLIENTS}/dlr-DA", {"billing_email": "pay@a.example", "vat_no": "4123456789"})
        await call("POST", f"{CLIENTS}/dlr-DA/start")
        await call("POST", f"{CLIENTS}/dlr-DB/start")
        await db.dealerships.update_one({"id": "DA"}, {"$set": {"accounts_contact": {"name": "Ann"}}})
        await _pass(lago)
        out = {"set": (seen(lago, "dlr-DA"), seen(lago, "dlr-DB"))}
        # On the client itself (Billing, Clients), and on the dealership's own record (Accounts).
        await call("PATCH", f"{CLIENTS}/dlr-DA", {"billing_email": "", "vat_no": ""})
        await call("PATCH", "/api/admin/dealerships/DA", {"address": ""})
        await call("PATCH", "/api/admin/dealerships/DB", {"vat_no": ""})
        await _pass(lago)
        out["emptied"] = (seen(lago, "dlr-DA"), seen(lago, "dlr-DB"))
        calls = len(lago.calls)
        await call("PATCH", "/api/admin/dealerships/DB", {"vat_no": "", "website": "b.example"})  # nothing Lago carries changed
        out["unchanged"] = (await client(db, "dlr-DB"))["sync_pending"], len(lago.calls) - calls
        return out

    out = with_groups(monkeypatch, scenario)
    assert out["set"] == (("4123456789", "pay@a.example", "1 Main Rd, Cape Town"), ("4222222222", None, None))
    assert out["emptied"] == ((None, None, None), (None, None, None))
    assert out["unchanged"] == (False, 0)


@pytest.mark.parametrize("mode", ["group", "dealership"])
def test_deleting_a_billed_group_stops_it_and_its_final_invoice_keeps_its_details(monkeypatch, mode):
    async def scenario(call, db, lago):
        gid = (await call("POST", GROUPS, {"name": "The Group", "dealership_ids": ["DA", "DB"]}))["group"]["id"]
        cid = f"grp-{gid}"
        await call("PATCH", f"{CLIENTS}/{cid}", {"payer_mode": mode, "billing_email": "pay@group.example", "vat_no": "4999999999"})
        await call("POST", f"{CLIENTS}/{cid}/start")
        await _pass(lago)
        payer = cid if mode == "group" else "dlr-DA"
        await charge(db, "report:3", payer)
        gone = await call("DELETE", f"{GROUPS}/{gid}")
        await _pass(lago)
        await _pass(lago)
        await open_invoice(db, payer=payer)
        out = {"notes": gone["billing"], "rec": await client(db, cid), "subs": [s.replace(gid, "G") for s in sorted(lago.subs)],
               "events": list(lago.events), "sent": [c["status"] for c in await charges(db)],
               "ended": [p.replace(gid, "G") for p in deleted_subs(lago)],
               "to": await invoice_docs.client_details(payer), "own": (await client(db, "dlr-DA")).get("active"),
               "listed": [c["id"].replace(gid, "G") for c in (await call("GET", CLIENTS))["clients"]],
               "names": await clients.names({payer})}
        await notices.to_client("issued", payer, await db.billing_invoices.find_one({"id": "inv-1"}), "inv-1")
        out["mail"] = await outbox(db)
        return out

    out = with_groups(monkeypatch, scenario)
    assert out["events"] == ["report:3"] and out["sent"] == ["sent"]  # nothing owed is dropped
    assert out["rec"]["active"] is False and out["rec"]["synced"] == [] and out["rec"]["sync_pending"] is False
    assert out["listed"] == ["dlr-DA", "dlr-DB"]
    to_client = [m for m in out["mail"] if "owner" not in m["id"]]
    to_owner = [m for m in out["mail"] if "deleted-group-invoice" in m["id"]]
    if mode == "group":
        assert out["notes"][-1] == "The Group: billing stops, with a final invoice."
        assert out["notes"][0].startswith("A Motors, B Motors: no longer billed with the group.")
        assert out["ended"] == ["/subscriptions/sub-grp-G"] and out["subs"] == [] and not out["own"]
        assert out["to"] == {"name": "The Group", "vat_number": "4999999999", "address": "", "billing_email": "pay@group.example",
                             "dealerships": ["A Motors", "B Motors"]}
        assert list(out["names"].values()) == ["The Group"] and to_client[0]["to"] == "pay@group.example"
        # Nobody can open a deleted group's invoice in the app: the client isn't sent there, and the owner is asked to send it.
        assert "Profile, Billing" not in to_client[0]["payload"]["html"] and len(to_owner) == 1
    else:  # each dealership was paying for itself: it goes on, on its own, with its one subscription
        assert out["notes"][0].startswith("A Motors, B Motors: billed directly from now") and out["notes"][1] == "The Group: billing stops."
        assert out["ended"] == [] and out["subs"] == ["sub-dlr-DA", "sub-dlr-DB"] and out["own"] is True
        assert out["to"]["name"] == "A Motors" and "Profile, Billing" in to_client[0]["payload"]["html"] and to_owner == []


def test_restoring_a_group_stops_billing_that_no_longer_applies(monkeypatch):
    async def scenario(call, db, lago):
        gid = (await call("POST", GROUPS, {"name": "The Group", "dealership_ids": ["DA"]}))["group"]["id"]
        await call("DELETE", f"{GROUPS}/{gid}")
        await call("POST", f"{CLIENTS}/dlr-DA/start")
        entry = await db.trash.find_one({"entity_id": gid}, {"_id": 0, "id": 1})
        back = await call("POST", f"/api/admin/trash/{entry['id']}/restore")
        return back["restored"].get("billing"), (await client(db, "dlr-DA"))["active"]

    notes, active = with_groups(monkeypatch, scenario)
    assert active is False and notes[0].startswith("A Motors: own billing stops, with a final invoice.")


def test_a_started_client_can_always_be_stopped(monkeypatch):
    """Records from before a group change reached billing (or one made while billing was off): still billed, but neither a
    group nor a lone dealership any more. They are listed, marked, and can be stopped; a group can't start over them."""
    async def scenario(call, db, lago):
        await bill(db, "dlr-DA", billing_email="pay@a.example")
        await bill(db, "grp-GONE", mode="group", deleted_group={"name": "Old Group", "dealership_ids": ["DB"]})
        await db.dealer_groups.insert_one({"id": "G1", "name": "The Group", "dealership_ids": ["DA", "DB"]})
        clients.forget()
        listed = {c["id"]: c for c in (await call("GET", CLIENTS))["clients"]}
        twice = await call("POST", f"{CLIENTS}/grp-G1/start", want=409)
        for cid in ("dlr-DA", "grp-GONE"):
            await call("POST", f"{CLIENTS}/{cid}/stop")
        after = [c["id"] for c in (await call("GET", CLIENTS))["clients"]]
        again = await call("POST", f"{CLIENTS}/grp-GONE/stop", want=404)
        await call("POST", f"{CLIENTS}/grp-G1/start")
        return listed, twice["detail"], after, again["detail"], (await client(db, "dlr-DA"))["active"]

    listed, twice, after, again, active = with_groups(monkeypatch, scenario)
    assert {k: (v["name"], v["left_over"]) for k, v in listed.items()} == {
        "dlr-DA": ("A Motors", True), "grp-GONE": ("Old Group", True), "grp-G1": ("The Group", False)}
    assert twice == "A Motors is still billed on its own. Stop billing it first."
    assert after == ["grp-G1"] and again == "Client not found" and active is False


def test_a_stop_during_a_sync_is_not_lost(monkeypatch):
    from billing import provision
    real = provision.provision_payer

    async def scenario(call, db, lago):
        await call("POST", f"{CLIENTS}/dlr-DA/start")

        async def stopped_meanwhile(*a, **kw):
            got = await real(*a, **kw)
            await call("POST", f"{CLIENTS}/dlr-DA/stop")
            return got
        monkeypatch.setattr(provision, "provision_payer", stopped_meanwhile)
        await _pass(lago)
        monkeypatch.setattr(provision, "provision_payer", real)
        during = await client(db, "dlr-DA")
        await _pass(lago)
        return during, await client(db, "dlr-DA"), sorted(lago.subs)

    during, after, subs = with_groups(monkeypatch, scenario)
    assert during["active"] is False and during["synced"] == ["dlr-DA"] and during["sync_pending"] is True
    assert after["synced"] == [] and after["sync_pending"] is False and subs == []


def test_a_group_changes_as_before_while_billing_is_off(monkeypatch):
    async def scenario(call, db, lago):
        await call("POST", f"{CLIENTS}/dlr-DA/start")
        monkeypatch.setenv("BILLING_ENABLED", "false")
        made = await call("POST", GROUPS, {"name": "The Group", "dealership_ids": ["DA"]})
        gone = await call("DELETE", f"{GROUPS}/{made['group']['id']}")
        return made["billing"], gone, (await client(db, "dlr-DA"))["active"]

    made, gone, active = with_groups(monkeypatch, scenario)
    assert made == [] and gone == {"status": "deleted", "billing": []} and active is True


CREDITS = "/api/admin/billing/credits"


async def give(call, payer, n):
    await call("POST", f"{CREDITS}/{payer}/adjust", {"credits": n, "reason": "Opening balance", "key": f"open-{payer}"})


async def left(call) -> dict:
    """The balances the Credits tab says can't be used any more: payer -> (its name, balance, who it can move to)."""
    rows = (await call("GET", CREDITS))["balances"]
    return {r["payer"]: (r["name"], r["balance"], [t["payer"] for t in r["move_to"]]) for r in rows if r.get("move_to")}


def test_credits_left_with_the_old_payer_are_named_and_moved_only_by_an_admin(monkeypatch):
    async def scenario(call, db, lago):
        await give(call, "dlr-DA", 40)
        out = {"alone": await left(call)}
        made = await call("POST", GROUPS, {"name": "The Group", "dealership_ids": ["DA", "DB"]})
        gid = "grp-" + made["group"]["id"]
        out["told"], out["joined"] = made["billing"], await left(call)
        move = {"to": gid, "credits": 30, "key": "move-0001"}
        path = f"{CREDITS}/dlr-DA/move"
        out["elsewhere"] = (await call("POST", path, {**move, "to": "dlr-DB"}, 409))["detail"]  # not who pays now
        out["too many"] = (await call("POST", path, {**move, "credits": 41}, 400))["detail"]
        out["moved"] = await call("POST", path, move)
        out["again"] = await call("POST", path, move)  # a second press moves nothing
        await call("POST", path, {**move, "credits": 5}, 409)
        out["balances"] = {r["payer"]: r["balance"] for r in (await call("GET", CREDITS))["balances"]}
        out["ledger"] = sorted((r["payer"], r["kind"], r["delta"], r["balance"], r.get("moved_to") or r.get("moved_from"))
                               for r in await db.billing_credit_ledger.find({}, {"_id": 0}).to_list(None) if r["id"].startswith("move:"))
        # Who pays changes for the group: said there and then, and shown until they are moved.
        out["each"] = (await call("PATCH", f"{CLIENTS}/{gid}", {"payer_mode": "dealership"}))["notes"]
        out["after"] = await left(call)
        out["back"] = (await call("PATCH", f"{CLIENTS}/{gid}", {"payer_mode": "group"}))["notes"]
        out["email only"] = (await call("PATCH", f"{CLIENTS}/{gid}", {"billing_email": "g@x.example"}))["notes"]
        out["deleted"] = (await call("DELETE", f"{GROUPS}/{gid[4:]}"))["billing"]
        out["gone"] = await left(call)
        out["split"] = (await call("POST", f"{CREDITS}/{gid}/move", {"to": "dlr-DB", "credits": 30, "key": "move-0002"}))["balance"]
        return gid, out

    gid, out = with_groups(monkeypatch, scenario)
    assert out["alone"] == {}
    assert out["told"][-1] == ("A Motors: 40 credits can't be used now, because it no longer pays. To move them to The Group, "
                               "open Billing, Credits.")
    assert out["joined"] == {"dlr-DA": ("A Motors", 40, [gid])}  # nothing moved by itself
    assert out["too many"] == "That is more than the credits it has." and "who pays now" in out["elsewhere"]
    assert out["moved"] == {"payer": "dlr-DA", "balance": 10, "to": gid, "to_balance": 30}
    assert out["again"] == out["moved"] and out["balances"] == {"dlr-DA": 10, gid: 30}
    assert out["ledger"] == [("dlr-DA", "adjust", -30, 10, gid), (gid, "adjust", 30, 30, "dlr-DA")]
    assert out["each"] == ["The Group: 30 credits can't be used now, because it no longer pays. To move them to A Motors or "
                           "B Motors, open Billing, Credits."]
    assert out["after"] == {gid: ("The Group", 30, ["dlr-DA", "dlr-DB"])}
    assert out["back"] == ["A Motors: 10 credits can't be used now, because it no longer pays. To move them to The Group, "
                           "open Billing, Credits."]
    assert out["email only"] == []
    assert any(n.startswith("The Group: 30 credits") for n in out["deleted"])
    assert out["gone"] == {gid: ("The Group", 30, ["dlr-DA", "dlr-DB"])} and out["split"] == 0
