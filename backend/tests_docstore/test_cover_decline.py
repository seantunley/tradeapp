"""#442: the car's owner declines one cover while the deal is open; its dealer is told and may give another price,
which the owner is told of. A declined cover can't be sold to and isn't the highest; once the deal is concluded, no
cover is declined or re-priced."""
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)


def test_the_owner_declines_a_cover_and_its_dealer_can_price_again(monkeypatch):
    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": True}})
        a, b = auth(tokens["a"]), auth(tokens["b"])
        placed = (await api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": 100000})).json()["cover"]
        url = f"/api/submissions/sub-b/covers/{placed['id']}/decline"

        def sell(cover):
            return api.patch("/api/submissions/sub-b/deal", headers=b, json={
                "done": True, "sold": True, "sale_price_zar": cover["price_zar"],
                "buyer": {"kind": "cover", "cover_id": cover["id"], "expected_price_zar": cover["price_zar"],
                          "expected_version": cover["updated_at"]}})

        r = {"not the owner": (await api.post(url, headers=a, json={})).status_code,
             "changed since seen": (await api.post(url, headers=b, json={"expected_version": "older"})).status_code}
        declined = await api.post(url, headers=b, json={"expected_version": placed["updated_at"]})
        r["declined"] = (declined.status_code, declined.json()["cover"]["status"])
        r["declined again"] = (await api.post(url, headers=b, json={})).status_code
        r["told"] = [(row["to"], row["payload"]["title"], row["payload"]["action_url"])
                     for row in await db.notify_outbox.find({"channel": "push"}).to_list(None)]
        r["highest"] = (await api.get("/api/submissions/sub-b", headers=b)).json()["submission"].get("highest_cover_zar")
        r["sold to declined"] = (await sell(placed)).status_code
        again = (await api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": 120000})).json()["cover"]
        r["priced again"] = (again["status"], again["price_zar"], [bool(h.get("declined_at")) for h in again["history"]])
        r["highest after"] = (await api.get("/api/submissions/sub-b", headers=b)).json()["submission"].get(
            "highest_cover_zar")
        r["sold"] = (await sell(again)).status_code
        r["declined after the deal"] = (await api.post(url, headers=b, json={})).status_code
        r["priced after the deal"] = (await api.post("/api/submissions/sub-b/covers", headers=a,
                                                      json={"price_zar": 130000})).status_code
        return r

    r = run(monkeypatch, scenario)
    assert r["not the owner"] == 403 and r["changed since seen"] == 409
    assert r["declined"] == (200, "declined") and r["declined again"] == 409
    assert r["told"] == [(["ua"], "Your cover was declined", "/cover/sub-b")]
    assert r["highest"] is None and r["sold to declined"] == 409
    assert r["priced again"] == ("active", 120000, [True])   # reopened; the declined price kept in its history
    assert r["highest after"] == 120000 and r["sold"] == 200
    assert r["declined after the deal"] == 409 and r["priced after the deal"] == 409
