"""#631: Submit's Extras fitted and Body panels are stored on the car in a validated shape, kept in a draft, shown to
covering dealers through the allowlist, and a draft stays its dealer's own."""
import pytest

from test_api_core import URL, auth, run
from test_lifecycle import CAR

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")

SEEN = {**CAR, "unseen": False, "service_history": "Partial Service History", "extras_fitted": ["Tow bar", "Canopy", "Tow bar"], "extras_other": " Spotlights <b> ",
        "marked_panels": [{"panel": "left_front_door", "state": None, "microns": 180},
                          {"panel": "bonnet", "state": "Scratches", "microns": None},
                          {"panel": "roof", "state": None, "microns": None}]}  # neither: not marked


def test_extras_and_panels_are_stored_validated_and_shown_to_covering_dealers(monkeypatch):
    from core import cover_view

    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        await db.users.update_one({"id": "ua"}, {"$set": {"dealer_info": {"first_name": "Ann", "last_name": "A", "phone": "0820000000"},
                                                         "company_info": {"company_name": "A Motors"}}})
        sid = (await api.post("/api/submissions", headers=a, json=SEEN)).json()["id"]
        unseen = (await api.post("/api/submissions", headers=a, json={**SEEN, "unseen": True})).json()["id"]
        bad = {}
        for name, over in {
            "unknown extra": {"extras_fitted": ["Canopy", "Rocket booster"]},
            "long other": {"extras_other": "x" * 61},
            "two-line other": {"extras_other": "a\nb"},
            "unknown panel": {"marked_panels": [{"panel": "spoiler", "state": "Dents"}]},
            "unknown state": {"marked_panels": [{"panel": "roof", "state": "Melted"}]},
            "no primary": {"marked_panels": [{"panel": "roof", "additional_states": ["Dents"]}]},
            "repeated primary": {"marked_panels": [{"panel": "roof", "state": "Dents", "additional_states": ["Dents"]}]},
            "repeated extra": {"marked_panels": [{"panel": "roof", "state": "Dents", "additional_states": ["Scratches", "Scratches"]}]},
            "unknown extra": {"marked_panels": [{"panel": "roof", "state": "Dents", "additional_states": ["other"]}]},
            "panel twice": {"marked_panels": [{"panel": "roof", "state": "Dents"}, {"panel": "roof", "state": "Resprayed"}]},
            "microns text": {"marked_panels": [{"panel": "roof", "microns": "180"}]},
            "microns too high": {"marked_panels": [{"panel": "roof", "microns": 5001}]},
        }.items():
            bad[name] = (await api.post("/api/submissions", headers=a, json={**SEEN, **over})).status_code
        return (await db.submissions.find_one({"id": sid}), await db.submissions.find_one({"id": unseen}), bad)

    stored, unseen, bad = run(monkeypatch, scenario)
    assert stored["extras_fitted"] == ["Canopy", "Tow bar"]  # each once, in the list's order
    assert stored["extras_other"] == "Spotlights ‹b›"
    assert stored["marked_panels"] == [{"panel": "bonnet", "state": "Scratches", "microns": None},
                                       {"panel": "left_front_door", "state": None, "microns": 180}]
    assert unseen["extras_fitted"] == ["Canopy", "Tow bar"] and unseen["marked_panels"] == []  # panels need a look
    assert bad == {k: 422 for k in bad}
    agent = cover_view.for_cover_agent({**stored, "extras_fitted": ["Canopy", "typed offer"],
                                        "marked_panels": [*stored["marked_panels"], {"panel": "roof", "state": "R250 000"}]})
    multi = cover_view.for_cover_agent({"marked_panels": [{"panel": "roof", "state": "Dents",
                                                             "additional_states": ["Resprayed", "private text"]}]})
    assert multi["marked_panels"] == [{"panel": "roof", "state": "Dents", "additional_states": ["Resprayed"]}]
    assert agent["extras_fitted"] == ["Canopy"] and agent["extras_other"] == "Spotlights ‹b›"
    assert agent["marked_panels"] == [{"panel": "bonnet", "state": "Scratches"}, {"panel": "left_front_door", "microns": 180},
                                      {"panel": "roof"}]


def test_draft_round_trip_validation_and_tenancy(monkeypatch):
    async def scenario(api, tokens, db):
        a, b = auth(tokens["a"]), auth(tokens["b"])
        data = {"make_name": "VW", "extras_fitted": ["Sunroof", "Canopy"], "extras_other": "Bull bar lights",
                "marked_panels": [{"panel": "rear_bumper", "state": "Dents", "additional_states": ["Resprayed"], "microns": 240}]}
        saved = (await api.post("/api/drafts", headers=a, json={"data": data})).json()["draft"]
        back = (await api.get(f"/api/drafts/{saved['id']}", headers=a)).json()["draft"]["data"]
        bad = (await api.post("/api/drafts", headers=a, json={"data": {"extras_fitted": ["Jet pack"]}})).status_code
        other = (await api.get(f"/api/drafts/{saved['id']}", headers=b)).status_code
        overwrite = (await api.post("/api/drafts", headers=b, json={"id": saved["id"], "data": {}})).status_code
        return back, bad, other, overwrite

    back, bad, other, overwrite = run(monkeypatch, scenario)
    assert back["extras_fitted"] == ["Canopy", "Sunroof"] and back["extras_other"] == "Bull bar lights"
    assert back["marked_panels"] == [{"panel": "rear_bumper", "state": "Dents", "additional_states": ["Resprayed"], "microns": 240}]
    assert bad == 422 and other == 404 and overwrite == 404
