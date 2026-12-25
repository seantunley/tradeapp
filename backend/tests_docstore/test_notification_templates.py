"""#1130 part D: admins edit notification wording inside the fixed layout. Drafts, the wording rules, preview, a test
to yourself, publish (used by the next message sent), versions and restore, revisions and step-up."""
import uuid

import pytest

from notifications import catalogue
from test_cover_emails import _on
from test_notification_emails import BANNED, _switch_email_on
from test_notifications_stage1 import BASE, _drain, _install, db_only
from test_threat import strong, with_governance
from test_api_core import auth

T = f"{BASE}/templates/cover_offer_received/email"
GOOD = {"subject": "Fresh cover on {car}", "heading": "You have a new cover",
        "text": "Hi {name},\n\n{who} offered {amount} for {car}.", "button": "See the car"}


def test_every_editable_template_passes_its_own_rules_and_has_a_full_sample():
    for event, meta in catalogue.META.items():
        for channel in catalogue.EVENTS[event]["channels"]:
            parts = {p: catalogue.EVENTS[event][channel].get(p, "") for p in catalogue.parts_for(event, channel)}
            assert catalogue.lint(event, channel, parts) == [], event
            assert set(catalogue.EVENTS[event]["variables"]) <= set(meta["sample"]), event
    assert "admin_test" not in catalogue.META and "template_test" not in catalogue.META


@pytest.mark.parametrize("part, text, says", [
    ("subject", "New cover on {vin}", "uses {vin}"),
    ("subject", "New cover on {car.__class__}", "uses {car.__class__}"),
    ("text", "Hello {name:>999999}", "uses {name}"),
    ("text", "Hello {name!r}", "uses {name}"),
    ("text", "Hello {name", "brace without its pair"),
    ("text", "Hello }", "brace without its pair"),
    ("text", "Our AI found a buyer", 'says "AI"'),
    ("text", "Data from cartrust", 'says "cartrust"'),
    ("text", "Your TU value", 'says "TU"'),
    ("subject", "Two\nlines", "must be one line"),
    ("subject", "x" * 151, "longer than 150"),
    ("heading", "   ", "Heading is empty"),
])
def test_wording_rules_refuse_what_could_break_or_mislead(part, text, says):
    problems = catalogue.lint("cover_offer_received", "email", {**GOOD, part: text})
    assert any(says in p for p in problems), problems
    assert catalogue.lint("cover_offer_received", "email", GOOD) == []
    # TradeAPP, TransUnion and NaTIS are fine; a button on an email without one is not.
    assert catalogue.lint("cover_offer_received", "email", {**GOOD, "text": "TradeApp, TransUnion and NaTIS"}) == []
    declined = {"subject": "About it", "heading": "About it", "text": "Hello {name}", "button": "Go"}
    assert catalogue.lint("application_declined", "email", declined) == ["This email has no button."]


def test_render_refuses_a_format_spec_even_if_stored():
    with pytest.raises(catalogue.TemplateError):
        catalogue.render("cover_offer_received", "email", {"name": "A"}, {**GOOD, "text": "{name:>99999999}"})


@db_only
def test_draft_preview_test_publish_restore(monkeypatch):
    mail, cap = _on(monkeypatch)

    async def scenario(api, tokens, db):
        out = {}
        await _install(api)
        await _switch_email_on(db)
        listed = (await api.get(f"{BASE}/templates", headers=strong())).json()["templates"]
        out["listed"] = [(t["event"], t["group"]) for t in listed]
        out["dealer"] = (await api.get(f"{BASE}/templates", headers=auth(tokens["a"]))).status_code
        out["weak"] = (await api.put(f"{T}/draft", headers=strong(age=3600),
                                     json={"revision": 0, "parts": GOOD})).status_code
        out["bad"] = await api.put(f"{T}/draft", headers=strong(), json={"revision": 0, "parts": {**GOOD, "text": "{vin}"}})
        out["unknown"] = (await api.get(f"{BASE}/templates/admin_test/email", headers=strong())).status_code
        saved = (await api.put(f"{T}/draft", headers=strong(), json={"revision": 0, "parts": GOOD})).json()
        out["saved"] = saved
        out["stale"] = (await api.put(f"{T}/draft", headers=strong(), json={"revision": 0, "parts": GOOD})).status_code
        out["preview"] = (await api.post(f"{T}/preview", headers=strong(), json={"parts": GOOD})).json()
        out["preview_bad"] = (await api.post(f"{T}/preview", headers=strong(),
                                             json={"parts": {**GOOD, "subject": "AI cover"}})).json()
        # Before publishing, a real cover email still uses the code's wording.
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await api.post("/api/submissions/sub-b/covers", headers=auth(tokens["a"]), json={"price_zar": 100000})
        test = await api.post(f"{T}/test", headers=strong(), json={"request_id": str(uuid.uuid4()), "parts": GOOD})
        out["test"] = test.status_code
        await _drain()
        published = (await api.post(f"{T}/publish", headers=strong(), json={"revision": saved["revision"]})).json()
        out["published"] = published
        out["again"] = (await api.post(f"{T}/publish", headers=strong(),
                                       json={"revision": published["revision"]})).status_code  # no draft
        # After publishing, the next cover email uses the new wording.
        await db.cover_offers.delete_many({})
        await api.post("/api/submissions/sub-b/covers", headers=auth(tokens["a"]), json={"price_zar": 90000})
        await _drain()
        restored = (await api.post(f"{T}/restore", headers=strong(),
                                   json={"revision": published["revision"], "version": 0})).json()
        out["restored"] = restored
        out["v2"] = (await api.post(f"{T}/publish", headers=strong(), json={"revision": restored["revision"]})).json()
        out["audit"] = [e["event"] for e in await db.audit_events.find(
            {"event": {"$regex": "^notifications.template"}}, {"_id": 0, "event": 1}).to_list(None)]
        return out

    out = with_governance(monkeypatch, scenario)
    assert ("dealer_welcome", "Accounts") in out["listed"] and ("feed_ending", "Cars") in out["listed"]
    assert out["dealer"] == 403 and out["weak"] == 403 and out["unknown"] == 404
    assert out["bad"].status_code == 422 and "uses {vin}" in out["bad"].json()["detail"]["detail"]
    assert out["saved"]["revision"] == 1 and out["saved"]["draft"]["parts"] == GOOD and out["saved"]["published"] is None
    assert out["stale"] == 409
    preview = out["preview"]["rendered"]
    assert preview["subject"] == "Fresh cover on 2020 VW Polo" and "See the car</a>" in preview["html"]
    assert "Thabo · Sandton Motors offered R185,000" in preview["text"]
    assert out["preview_bad"]["rendered"] is None and 'says "AI"' in out["preview_bad"]["problems"][0]
    assert out["test"] == 200
    subjects = [m.subject for m in cap.messages]
    assert subjects[0] == "New cover on 2020 VW Polo"  # the code's wording before publishing
    assert subjects[1] == "[Test] Fresh cover on 2020 VW Polo" and cap.messages[1].to == "admin@example.com"
    assert subjects[2] == "Fresh cover on 2020 VW Polo" and "offered R90,000" in cap.messages[2].text
    assert out["published"]["published"]["version"] == 1 and out["published"]["draft"] is None
    assert out["again"] == 422
    assert out["restored"]["draft"]["parts"]["subject"] == "New cover on {car}"
    assert out["v2"]["published"]["version"] == 2 and [v["version"] for v in out["v2"]["versions"]] == [1]
    assert out["audit"].count("notifications.template_published") == 2
    for m in cap.messages:
        assert not [w for w in BANNED if w in m.text]


def test_set_up_link_wording_stays_and_buttons_take_no_values():
    """PR 1139 review: the welcome email's button and its link's lifetime are not wording to vary. The lifetime is
    added after any message, from the link's real expiry; a button label is never filled in, so it can't ask to be."""
    assert "button" not in catalogue.parts_for("dealer_welcome", "email")
    assert "button" in catalogue.parts_for("cover_offer_received", "email")
    out = catalogue.render("dealer_welcome", "email", {"name": "Thabo", "dealership": "Sandton Motors",
                                                       "link": "https://app.example/setup"},
                           {"subject": "Hi", "heading": "Hi", "text": "Just click.", "button": "Free money"})
    assert "Just click.\n\nThis link works once and lasts 3 days." in out["text"] and "Forgot password" in out["html"]
    assert "Choose your password</a>" in out["html"] and "Free money" not in out["html"]
    assert catalogue.WELCOME_LINK_S == 3 * 24 * 3600  # the notice says 3 days because the link lasts 3 days
    welcome = {"subject": "Hi", "heading": "Hi", "text": "Hello {name}", "button": "Free money"}
    assert catalogue.lint("dealer_welcome", "email", welcome) == ["Button of this email can't be changed."]
    problems = catalogue.lint("cover_offer_received", "email", {**GOOD, "button": "See {car}"})
    assert problems == ["Button can't use values such as {car}. Write the label as it should read."]


@db_only
@pytest.mark.parametrize("first", ["template", "provider", "together"])
def test_both_kinds_of_test_share_five_an_hour(monkeypatch, first):
    """PR 1139 review: template tests and provider tests come out of one budget of five an hour, in either order
    and when they arrive together."""
    _on(monkeypatch)

    async def scenario(api, tokens, db):
        await _install(api)
        await _switch_email_on(db)

        async def template():
            return (await api.post(f"{T}/test", headers=strong(),
                                   json={"request_id": str(uuid.uuid4()), "parts": GOOD})).status_code

        async def provider():
            return (await api.post(f"{BASE}/providers/smtp/test", headers=strong(),
                                   json={"request_id": str(uuid.uuid4())})).status_code
        if first == "together":  # six at once, mixed: the shared lock lets exactly five through
            import asyncio
            return sorted(await asyncio.gather(*[(template if i % 2 else provider)() for i in range(6)]))
        a, b = (template, provider) if first == "template" else (provider, template)
        return [await a() for _ in range(3)] + [await b() for _ in range(3)]

    assert with_governance(monkeypatch, scenario) == [200, 200, 200, 200, 200, 429]
