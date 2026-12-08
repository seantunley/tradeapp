"""#463: a done deal locks the buy-in it was recorded with, so the profit on the sale can't be changed after the fact.
A buy-in not yet entered can still be added once (owner, 7 December 2026); clearing the outcome ("Change outcome")
unlocks it. Clearing a recorded buy-in is a change too, and two edits at once never both land."""
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)


def test_a_done_deal_locks_its_buy_in(monkeypatch):
    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": True}})
        patch = lambda body: api.patch("/api/submissions/sub-b/deal", headers=auth(tokens["b"]), json=body)  # noqa: E731
        buy_in = lambda n: patch({"purchase_price_zar": n})  # noqa: E731
        stored = lambda: db.submissions.find_one({"id": "sub-b"})  # noqa: E731
        r = {"open": (await buy_in(100000)).status_code}
        await patch({"done": True, "buyer": {"kind": "stock"}})
        r["done, changed"] = (await buy_in(90000)).status_code
        r["done, same"] = (await buy_in(100000)).status_code
        r["kept"] = (await stored())["deal"]["purchase_price_zar"]
        await patch({"done": None})
        r["reopened"] = (await buy_in(95000)).status_code
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"deal.purchase_price_zar": None}})
        await patch({"done": True, "buyer": {"kind": "stock"}})
        r["done, first entry"] = (await buy_in(97000)).status_code
        r["done, cleared"] = ((await buy_in(None)).status_code, (await stored())["deal"]["purchase_price_zar"])

        # Two first entries at once on a done deal: one is kept, the other refused, never both or a mix.
        import asyncio
        await patch({"done": None})
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"deal.purchase_price_zar": None}})
        await patch({"done": True, "buyer": {"kind": "stock"}})
        both = await asyncio.gather(buy_in(80000), buy_in(81000))
        r["race"] = (sorted(x.status_code for x in both), (await stored())["deal"]["purchase_price_zar"],
                     [x.json().get("deal", {}).get("purchase_price_zar") for x in both if x.status_code == 200])
        return r

    r = run(monkeypatch, scenario)
    assert r["open"] == 200 and r["done, changed"] == 409 and r["done, same"] == 200 and r["kept"] == 100000
    assert r["reopened"] == 200 and r["done, first entry"] == 200
    assert r["done, cleared"] == (409, 97000)  # clearing a recorded buy-in is a change too: locked
    codes, kept, winner = r["race"]
    assert codes == [200, 409] and [kept] == winner  # the one saved is the one that answered 200
