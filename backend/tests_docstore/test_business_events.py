"""Named business events (#282): the actions the business runs on are on the audit trail by name, with a plain
summary and the values worth reporting on; every name emitted in code is listed; the list feeds the admin filter."""
import ast
import logging
import pathlib

from test_api_core import URL, auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

ROOT = pathlib.Path(__file__).resolve().parent.parent


def test_every_event_emitted_in_code_is_listed():
    from core.business_events import EVENTS
    emitted = set()
    for path in [*ROOT.glob("routes/*.py"), *ROOT.glob("core/*.py")]:
        for node in ast.walk(ast.parse(path.read_text())):
            if isinstance(node, ast.Call) and ast.unparse(node.func) == "business_events.emit" and node.args:
                first = node.args[0]
                names = ([first.value] if isinstance(first, ast.Constant)
                         else [n.value for n in ast.walk(first) if isinstance(n, ast.Constant) and isinstance(n.value, str)
                               and "." in n.value and " " not in n.value])
                if isinstance(first, ast.JoinedStr):  # f"cover.{moved}": the three moves
                    names = ["cover.raised", "cover.reduced", "cover.renewed"]
                emitted.update(names)
    assert emitted - set(EVENTS) == set(), "emitted but not listed in core/business_events.EVENTS"
    assert len(emitted) >= 35
    assert set(EVENTS) - emitted == set(), "listed but never emitted"


def _with_trail(scenario):
    """The API harness serves requests without the audit trail: start it for the scenario."""
    async def wrapped(api, tokens, db):
        import docstore
        import governance
        governance._handler.early.clear()
        tasks = await governance.start(db)
        try:
            return await scenario(api, tokens, db)
        finally:
            for t in tasks:
                t.cancel()
            docstore.AUDIT_HOOK = None
            logging.getLogger().removeHandler(governance._handler)
            governance._pending.clear()
    return wrapped


def test_covers_pricing_and_user_changes_are_named(monkeypatch):
    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        a, admin = auth(tokens["a"]), auth(tokens["admin"])
        codes = []
        for price in (90000, 95000, 88000, 88000):
            codes.append((await api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": price})).status_code)
        codes.append((await api.post("/api/admin/submissions/sub-b/price", headers=admin, json={"price": 80000, "notes": ""})).status_code)
        codes.append((await api.post("/api/admin/submissions/sub-b/price", headers=admin,
                                     json={"price": 82000, "notes": "", "change_comment": "Service history confirmed"})).status_code)
        codes.append((await api.post("/api/admin/dealers/ub/active", headers=admin, json={"active": False})).status_code)
        codes.append((await api.post("/api/auth/logout", headers=a)).status_code)
        codes.append((await api.get("/api/admin/audit/events", headers=admin)).status_code)
        named = await db.audit_events.find({"op": "event", "event": {"$ne": "api.request"}}, {"_id": 0}).sort("at", 1).to_list(None)
        listed = (await api.get("/api/admin/audit/events", headers=admin)).json()
        return codes, named, listed

    codes, named, listed = run(monkeypatch, _with_trail(scenario))
    assert codes == [200] * 9, codes
    by = {e["event"]: e for e in named}
    assert [e["event"] for e in named] == ["cover.placed", "cover.raised", "cover.reduced", "cover.renewed", "submission.priced",
                                          "submission.repriced", "user.deactivated", "auth.logout"]
    placed, reduced = by["cover.placed"], by["cover.reduced"]
    assert placed["summary"] == "Cover of R90,000 placed on TA-9" and placed["collection"] == "cover_offers"
    assert (placed["actor_id"], placed["dealership_id"], placed["details"]["owner_dealership_id"]) == ("ua", "DA", "DB")
    assert reduced["summary"] == "Cover on TA-9 reduced: R95,000 to R88,000"
    assert (reduced["details"]["price_was"], reduced["details"]["price_now"]) == (95000, 88000)
    assert by["submission.repriced"]["summary"] == "TA-9 repriced: R80,000 to R82,000"
    assert by["submission.repriced"]["details"]["comment"] == "Service history confirmed" and by["submission.repriced"]["actor_id"] == "adm"
    assert by["user.deactivated"]["entity_id"] == "ub" and by["auth.logout"]["actor_id"] == "ua"
    groups = {g["group"]: [e["event"] for e in g["events"]] for g in listed["groups"]}
    assert "cover.reduced" in groups["Covers"] and "report.ordered" in groups["Reports"]
