"""#1613: a saved search can be corrected after it is saved, and its list tells the truth about its channels."""
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

URL = "/api/cover/saved-searches"


def test_the_list_says_whether_whatsapp_can_reach_this_dealer(monkeypatch):
    """Not set up, or no usable number: an alert is skipped, so the list says why, without naming a setting."""
    async def scenario(api, tokens, db):
        from core import saved_searches
        async def off():
            return (await api.get(URL, headers=auth(tokens["a"]))).json()["whatsapp_off"]

        async def phone(value):
            await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True, "dealer_info": {"phone": value}}})
        await phone("082 555 0101")
        monkeypatch.delenv("WHATSAPP_TOKEN", raising=False)
        monkeypatch.delenv("WHATSAPP_PHONE_NUMBER_ID", raising=False)
        out = {"not set up": await off(), "skipped": await saved_searches._whatsapp({"dealer_info": {"phone": "0825550101"}}, "s", "c")}
        monkeypatch.setenv("WHATSAPP_TOKEN", "x")
        monkeypatch.setenv("WHATSAPP_PHONE_NUMBER_ID", "y")
        out["ready"] = await off()
        await phone("12345")
        out["no number"] = await off()
        return out

    out = run(monkeypatch, scenario)
    assert out["ready"] is None and out["skipped"] is True
    assert out["not set up"] == "WhatsApp alerts aren't available yet."
    assert out["no number"].startswith("WhatsApp needs a mobile number on your account.")


def test_the_name_and_channels_can_be_corrected(monkeypatch):
    async def scenario(api, tokens, db):
        await db.users.update_many({"id": {"$in": ["ua", "ub"]}}, {"$set": {"is_cover_agent": True}})
        a, b = auth(tokens["a"]), auth(tokens["b"])
        sid = (await api.post(URL, headers=a, json={"name": "Polo", "filters": {"q": "polo"}, "channels": []})).json()["saved_search"]["id"]
        await db.saved_searches.insert_one({"id": "old", "user_id": "ua", "name": "Before channels", "filters": {}, "alerts": True,
                                            "created_at": "2026-01-01T00:00:00+00:00"})
        change = lambda body, h=a: api.patch(f"{URL}/{sid}", headers=h, json=body)  # noqa: E731
        old = lambda body: api.patch(f"{URL}/old", headers=a, json=body)  # noqa: E731
        # Every answer reads as the list does: an older search goes by Push, and one with no channels chosen keeps none.
        answers = {"older": [(await old(body)).json()["saved_search"].get("channels") for body in ({"alerts": False}, {"name": "Before channels"})],
                   "none": (await change({"alerts": False})).json()["saved_search"]["channels"]}
        return {**answers, "changed": (await change({"name": "  Polos  ", "channels": ["Email", "Push", "Email"]})).json()["saved_search"],
                "blank": (await change({"name": "   "})).status_code,
                "someone else": (await change({"name": "Mine"}, b)).status_code,
                "listed": {s["id"]: (s["name"], s["channels"]) for s in (await api.get(URL, headers=a)).json()["saved_searches"]},
                "sid": sid}

    out = run(monkeypatch, scenario)
    assert out["older"] == [["Push"], ["Push"]] and out["none"] == []
    assert (out["changed"]["name"], out["changed"]["channels"], out["changed"]["filters"]["q"]) == ("Polos", ["Email", "Push"], "polo")
    assert out["blank"] == 422 and out["someone else"] == 404
    assert out["listed"] == {"old": ("Before channels", ["Push"]), out["sid"]: ("Polos", ["Email", "Push"])}
