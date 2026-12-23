"""#122: the market estimate can't browse, so its prompt never says it saw adverts. The owner's Option A: exact adverts
for the car's trim (fuel and gearbox stated; an unstated generation, drive or body counted apart, #519) within 3 years
of its year on AutoTrader and WeBuyCars go into the dossier as figures
with their site and time, from a recent search or read now through the dealer's own live-listings rules; Cars.co.za is
never read. What the model writes is held to the evidence the server read, which is stored with the estimate; an
estimate from an older prompt is never reused or shown."""
import json
import os
import time
from collections import OrderedDict
from datetime import datetime, timezone

import pytest

from services import live_listings as ll
from services.live_listings_net import SiteUnavailable
from test_ai_hardening import fake_api
from test_ai_provider import fake  # noqa: F401
from test_api_core import URL, auth, run

SUB = {"id": "sub-h", "dealership_id": "DA", "dealer_id": "ua", "make_name": "VOLKSWAGEN", "model_name": "POLO (AW)",
       "derivative_name": "1.0 TSI COMFORTLINE GEN 6 4X2 HATCH", "year": 2020, "mileage": 60000, "fuel_type": "Petrol",
       "transmission": "Manual", "variant_manufacture_range": {"min": 2014, "max": 2021},
       "tu_values_trade": 180000, "tu_values_retail": 215000}
NO_TU = {k: v for k, v in SUB.items() if not k.startswith("tu_")}
CRITERIA = ll.Criteria(2014, 2021, "Petrol", "Manual")
OWN = ll.Criteria(2020, 2020, "Petrol", "Manual")  # the car's own year, read first (#1483)
READ_AT = 1764936000.0  # 2025-12-05 14:00 SAST
# An advert of exactly this car: its trim, generation, drive and body stated (fuel and gearbox in its own fields).
POLO = "1.0 TSI Comfortline Gen 6 4x2 Hatch"


def _env():  # core.config needs these when a test runs alone
    for k in ("JWT_SECRET", "ADMIN_PASSWORD"):
        os.environ.setdefault(k, "test-only")
    os.environ.setdefault("DB_NAME", "unused")


def _advert(variant, year, price, km, n, site="autotrader", fuel="Petrol", gearbox="Manual"):
    host = {"autotrader": "www.autotrader.co.za", "webuycars": "www.webuycars.co.za"}[site]
    return {"variant": variant, "year": year, "price": price, "mileage_km": km, "colour": "White",
            "url": f"https://{host}/car-for-sale/volkswagen/polo/x/{n}", "fuel": fuel, "transmission": gearbox}


def _adverts(site):
    return [_advert(POLO, 2020, 190000, 50000, 1, site),
            _advert(POLO, 2020, 210000, 70000, 2, site),
            _advert(POLO, 2017, 150000, 90000, 3, site),   # 3 years older: within the window
            _advert(POLO, 2016, 120000, 110000, 6, site),  # 4 years older: left out
            _advert("1.0 TSI Highline", 2020, 260000, 30000, 4, site),      # another trim: left out
            _advert("1.4 Comfortline", 2020, 230000, 40000, 5, site),       # another engine: left out
            _advert(POLO, 2020, 99000, 20000, 7, site, fuel=None, gearbox=None)]  # unverified: out


@pytest.fixture
def sites(monkeypatch):
    """Fresh caches; each site's read faked and counted (Cars.co.za must never be read)."""
    monkeypatch.setenv("LIVE_LISTINGS_ENABLED", "1")
    for name in ("_cache", "_failed", "_inflight", "_waiters"):
        monkeypatch.setattr(ll, name, OrderedDict() if name == "_cache" else {})
    reads = {"autotrader": 0, "webuycars": 0, "carscoza": 0}
    state = {"fail": False, "read": []}

    def reader(source):
        async def read(make, model, c):
            reads[source] += 1
            if source == "carscoza":
                raise AssertionError("Cars.co.za must never be read")
            if state["fail"]:
                raise SiteUnavailable(f"{source} answered 403")
            assert (make, model) == ("Volkswagen", "Polo") and c in (OWN, CRITERIA)
            state["read"].append(c)
            rows = state.get("adverts", _adverts)(source)
            return [x for x in rows if c.year_from <= x["year"] <= c.year_to], 7  # as the site answers the years asked
        return read
    monkeypatch.setattr(ll, "_FETCH", {s: reader(s) for s in reads})
    return reads, state


def _context(live, sub=SUB):
    _env()
    from services.market_analysis_context import _market_analysis_context
    return _market_analysis_context(sub, live)


def _live(site="AutoTrader", count=3, price=(150000, 190000, 210000)):
    lo, mid, hi = price
    return {"source": site.lower(), "site": site, "fetched_at": READ_AT,
            "summary": {"count": count, "priced": count, "price": {"min": lo, "median": mid, "max": hi, "avg": mid},
                        "mileage_km": {"min": 50000, "avg": 70000, "max": 90000}}}


def test_with_no_cache_each_site_is_read_once_and_only_verified_adverts_of_this_trim_count(sites):
    import asyncio
    reads, state = sites
    first = asyncio.run(ll.estimate_comparables(SUB, user_id="u-fresh"))
    again = asyncio.run(ll.estimate_comparables(SUB, user_id="u-fresh"))  # the search is cached now
    # One read a site, of the car's own year (#1483): it has exact adverts, so the ±3 years aren't read.
    assert reads == {"autotrader": 1, "webuycars": 1, "carscoza": 0} and state["read"] == [OWN, OWN]
    # The two 2020s count; another trim, another engine and the one not stating fuel and gearbox don't.
    assert [(r["site"], r["summary"]["count"]) for r in first] == [("AutoTrader", 2), ("WeBuyCars", 2)]
    assert first[0]["summary"]["price"]["min"] == 190000 and again == first  # the unverified R99 000 isn't priced
    prompt = _context(first)
    assert "Live listings read from AutoTrader at" in prompt
    assert ("2 adverts (stating this car's trim, fuel and gearbox, and no generation, drive or body that differs; "
            "within 3 years of its year)") in prompt
    assert "unconfirmed" not in prompt  # every one of them states the generation, drive and body
    assert "min R190 000, median R200 000, max R210 000" in prompt
    assert "TransUnion values" in prompt and "trade R180 000, retail R215 000" in prompt


def test_an_own_year_without_an_exact_advert_reads_the_three_years_either_side_once(sites):
    """#1483: the car's year first; only when it has no exact advert are the adverts within 3 years used (#371)."""
    import asyncio
    reads, state = sites
    state["adverts"] = lambda site: [_advert("1.0 TSI Highline", 2020, 260000, 30000, 1, site),  # its year: another trim
                                     _advert(POLO, 2018, 170000, 80000, 2, site),               # 2 years older: used
                                     _advert(POLO, 2016, 120000, 110000, 3, site)]              # 4 years older: out
    live = asyncio.run(ll.estimate_comparables(SUB, user_id="u-widen"))
    assert reads == {"autotrader": 2, "webuycars": 2, "carscoza": 0} and state["read"] == [OWN, OWN, CRITERIA, CRITERIA]
    assert [(r["site"], r["summary"]["count"], r["summary"]["price"]["min"]) for r in live] == [
        ("AutoTrader", 1, 170000), ("WeBuyCars", 1, 170000)]


def test_cars_co_za_is_never_read():
    assert "carscoza" not in ll.ESTIMATE_SOURCES and "carscoza" in ll.LINK_ONLY


def test_a_recent_search_from_the_app_names_the_site_and_is_reused(sites):
    import asyncio
    reads, _ = sites
    # The app's search reads the car's own year first (#1483), so that is the one the estimate finds.
    kept = [{**x, "verified": ll.criteria_verified(x, OWN)} for x in _adverts("autotrader") if x["year"] == 2020]
    ll._cache[("autotrader", "volkswagen", "polo", OWN)] = (time.monotonic(),
                                                            {"listings": kept, "fetched_at": READ_AT, "total_on_site": 5})
    assert ll.site_names(SUB, "autotrader", OWN) == ("volkswagen", "polo")
    assert ll.site_names(SUB, "webuycars", CRITERIA) == ("Volkswagen", "Polo")  # none cached: our own names
    # ... without the catalogue's production years (the #371 development check: "Ranger 2007 - 2022" found nothing).
    ranger = {**SUB, "make_name": "FORD", "model_name": "RANGER 2007 - 2022"}
    assert ll.site_names(ranger, "webuycars", CRITERIA) == ("Ford", "Ranger")
    # ... and a model naming two is the one the derivative names (#867), as the app reads it.
    cruiser = {**SUB, "make_name": "Toyota", "model_name": "LAND CRUISER / LEXUS",
               "derivative_name": "LAND CRUISER 200 V8 4.5D VX-R A/T"}
    assert ll.site_names(cruiser, "webuycars", CRITERIA) == ("Toyota", "Land Cruiser")
    live = asyncio.run(ll.estimate_comparables(SUB, user_id="u-cached"))
    assert reads["autotrader"] == 0 and live[0]["fetched_at"] == READ_AT
    assert "Live listings read from AutoTrader at 2025-12-05 14:00 SAST" in _context(live)


def test_same_trim_adverts_with_unconfirmed_details_are_used_but_said_to_be_unconfirmed(sites):
    """#519 (owner, 7 December 2026, #518): an advert of this trim, fuel and gearbox that doesn't state the generation,
    drive or body is an exact match. The estimate uses it, but counts it apart in the dossier, the stored evidence and
    the server's summary, never as confirmed."""
    import asyncio
    _, state = sites
    state["adverts"] = lambda site: [_advert(POLO, 2020, 200000, 50000, 9, site)] + [
        _advert("1.0 TSI Comfortline", 2020, 190000 + n, 50000, n, site) for n in range(3)]
    live = asyncio.run(ll.estimate_comparables(SUB, user_id="u-wider"))
    assert [(r["summary"]["count"], r["summary"]["unconfirmed"]) for r in live] == [(4, 3), (4, 3)]
    assert "3 of them don't state the generation, drive or body, so those are unconfirmed" in _context(live)
    out, ev = _enforced(SUB, live)
    assert [a["unconfirmed"] for a in ev["adverts"]] == [3, 3]
    assert ("4 adverts for this trim within 3 years (3 not stating the generation, drive or body)"
            in out["listings_summary"])
    # Fuel or gearbox unstated is still never an exact match (the wider set): nothing priced from it.
    state["adverts"] = lambda site: [_advert("1.0 TSI Comfortline", 2020, 190000 + n, 50000, n, site, fuel=None)
                                     for n in range(3)]
    ll._cache.clear()
    assert asyncio.run(ll.estimate_comparables(SUB, user_id="u-wider-2")) == []


def test_the_catalogue_drive_keeps_a_4x4_advert_out_of_a_4x2_estimate(sites):
    """#519 review: the estimate passes the catalogue's drive for the car (resolved from the submission, never the
    request), so an advert stating the other drive is not this car, even when the derivative doesn't say."""
    import asyncio
    _, state = sites
    no_drive_words = {**SUB, "derivative_name": "1.0 TSI COMFORTLINE GEN 6 HATCH"}
    state["adverts"] = lambda site: [_advert("1.0 TSI Comfortline Gen 6 4x4 Hatch", 2020, 190000, 50000, 1, site)]
    assert [r["summary"]["count"] for r in asyncio.run(ll.estimate_comparables(no_drive_words, user_id="u-d1"))] \
        == [1, 1]  # drive unknown: the stated 4x4 doesn't differ from anything
    assert asyncio.run(ll.estimate_comparables(no_drive_words, user_id="u-d2", drive_code="F")) == []  # 4x2
    # The drive the adverts were matched with is stored with the evidence: the estimate is as of it (#371 review).
    _env()
    from services.market_analysis_context import market_evidence
    assert market_evidence(no_drive_words, [], drive="4x2")["drive"] == "4x2"


def test_a_failed_read_leaves_the_estimate_without_adverts(sites):
    import asyncio
    reads, state = sites
    state["fail"] = True
    assert asyncio.run(ll.estimate_comparables(SUB, user_id="u-fail")) == []
    assert reads == {"autotrader": 1, "webuycars": 1, "carscoza": 0}
    prompt = _context([])
    assert "no observed adverts" in prompt and "Live listings read from" not in prompt
    assert "autotrader.co.za" not in prompt.lower()  # no search link the model could claim to have opened


# What a model might make up: adverts it never saw, a search it never ran, a source dealers never see, TransUnion.
FABRICATED = {
    "retail_price_estimate_zar": 200000, "trade_price_estimate_zar": 170000, "confidence": "high",
    "estimated_market_range_zar": {"low": 90000, "high": 400000, "typical": 200000},
    "year_positioning": "Our search of AutoTrader found 45 of these listed. A 2020 car holds its value well.",
    "mileage_positioning": "60 000 km is about average for its age.",
    "listings_summary": "45 Polos are listed on AutoTrader between R150 000 and R260 000.",
    "key_factors": ["45 similar cars for sale on AutoTrader", "Kredo retail supports this", "TransUnion retail R215 000",
                    "Full service history"],
    "disclaimer": "Retail benchmarked against the AutoTrader.co.za search results.",
}


def _enforced(sub, live):
    _env()
    from services.market_analysis_context import enforce_evidence, market_evidence
    ev = market_evidence(sub, live)
    return enforce_evidence(json.loads(json.dumps(FABRICATED)), ev), ev


def test_a_fabricated_claim_is_never_stated_as_fact_and_no_evidence_means_low_confidence():
    """No TransUnion values and no adverts: every advert, search, source and TransUnion claim the model made is gone,
    the adverts' summary and disclaimer say so in the server's words, and confidence is low whatever the model said."""
    out, ev = _enforced(NO_TU, [])
    assert ev == {"transunion": None, "adverts": [], "sources": {}, "drive": None}
    assert out["confidence"] == "low"
    assert out["year_positioning"] == "A 2020 car holds its value well."
    assert out["mileage_positioning"] == "60 000 km is about average for its age."
    assert out["key_factors"] == ["Full service history"]
    assert out["listings_summary"] == "No live adverts for this trim were available, so no asking prices were used."
    assert out["disclaimer"] == "Estimate from the vehicle's details, not based on advertised prices."
    text = json.dumps(out)
    for claim in ("45", "AutoTrader", "search", "Kredo", "TransUnion", "listed", "for sale"):
        assert claim not in text, claim


def test_the_adverts_figures_come_from_the_server_as_asking_prices_with_their_age():
    out, ev = _enforced(SUB, [_live("AutoTrader"), _live("WeBuyCars", 2, (160000, 170000, 180000))])
    assert ev["transunion"] == {"trade": 180000, "retail": 215000, "fetched_at": None}
    assert ev["adverts"][0] == {"site": "AutoTrader", "fetched_at": READ_AT, "count": 3, "unconfirmed": 0, "priced": 3,
                                "price": {"min": 150000, "median": 190000, "max": 210000},
                                "mileage_km": {"min": 50000, "avg": 70000, "max": 90000}}
    assert out["confidence"] == "high"  # there is price evidence: the model's own confidence stands
    # The model's range stays its estimate; the asking prices observed are kept apart, as read (#371 review).
    assert out["estimated_market_range_zar"] == {"low": 90000, "high": 400000, "typical": 200000}
    assert out["observed_asking_zar"] == {"low": 150000, "high": 210000}
    assert out["listings_summary"] == (
        "AutoTrader, read 2025-12-05 14:00 SAST: 3 adverts for this trim within 3 years, asking R150 000 to R210 000 "
        "(median R190 000, 3 with a price); WeBuyCars, read 2025-12-05 14:00 SAST: 2 adverts for this trim within 3 "
        "years, asking R160 000 to R180 000 (median R170 000, 2 with a price). Asking prices are not sale prices, "
        "and a car can be advertised on more than one site.")
    assert out["disclaimer"] == ("Estimate from the vehicle's details and TransUnion values, weighed against "
                                 "advertised asking prices on AutoTrader and WeBuyCars.")
    assert "TransUnion retail R215 000" in out["key_factors"]  # TransUnion was there: it may be said
    for word in ("AI", "GPT", "model", "generated"):
        assert word not in out["disclaimer"] + out["listings_summary"], word


def test_transunion_alone_is_price_evidence_but_is_never_claimed_when_absent():
    with_tu, _ = _enforced(SUB, [])
    assert with_tu["confidence"] == "high"
    assert with_tu["disclaimer"] == "Estimate from the vehicle's details and TransUnion values, not based on " \
                                    "advertised prices."
    adverts_only, _ = _enforced(NO_TU, [_live()])
    assert adverts_only["confidence"] == "high" and "TransUnion" not in json.dumps(adverts_only)


def test_only_valid_figures_count_as_evidence_and_the_estimate_stays_an_estimate():
    """#371 review: TransUnion values and advert prices count only when they are finite numbers above zero (an
    asking-price summary only when min <= median <= max); the model's range and retail stay an estimate, kept only
    when valid and in order, and the asking prices observed are kept apart from it."""
    _env()
    from services.market_analysis_context import enforce_evidence, market_evidence
    bad_tu = {**NO_TU, "tu_values_trade": float("inf"), "tu_values_retail": -5}
    bad_live = [_live(price=(150000, float("nan"), 210000)), _live("WeBuyCars", 3, (200000, 150000, 210000))]
    ev = market_evidence(bad_tu, bad_live)
    assert ev["transunion"] is None and [a["price"] for a in ev["adverts"]] == [None, None]
    assert [a["priced"] for a in ev["adverts"]] == [0, 0]
    out = enforce_evidence({**json.loads(json.dumps(FABRICATED)), "retail_price_estimate_zar": "lots",
                            "estimated_market_range_zar": {"low": 300000, "typical": 200000, "high": 400000}}, ev)
    assert out["confidence"] == "low"  # no valid figure to rest on
    assert "estimated_market_range_zar" not in out and "retail_price_estimate_zar" not in out
    assert "observed_asking_zar" not in out


def test_thin_evidence_is_low_confidence():
    """No TransUnion values and fewer than three priced adverts: low confidence, whatever the model said."""
    out, _ = _enforced(NO_TU, [_live(count=2)])
    assert out["confidence"] == "low"
    out, _ = _enforced(NO_TU, [_live(count=2), _live("WeBuyCars", 1, (160000, 160000, 160000))])
    assert out["confidence"] == "high"  # three priced adverts across the sites


def test_adverts_that_are_all_unconfirmed_cap_confidence_at_medium():
    """Owner, 8 Dec 2026 ("Yes, cap at medium"): when every advert used leaves the generation, drive or body
    unconfirmed, confidence is at most medium, whatever the model said; one confirmed advert lifts the cap."""
    def unconfirmed(live, n):
        return {**live, "summary": {**live["summary"], "unconfirmed": n}}
    capped, _ = _enforced(SUB, [unconfirmed(_live(), 3), unconfirmed(_live("WeBuyCars", 2), 2)])
    assert capped["confidence"] == "medium"  # the model said high (FABRICATED)
    one_confirmed, _ = _enforced(SUB, [unconfirmed(_live(), 2)])
    assert one_confirmed["confidence"] == "high"
    tu_only, _ = _enforced(SUB, [])
    assert tu_only["confidence"] == "high"  # no adverts used: the cap doesn't apply
    thin, _ = _enforced(NO_TU, [unconfirmed(_live(count=2), 2)])
    assert thin["confidence"] == "low"  # low stays low


def test_each_sites_status_is_said_when_no_adverts_were_used(sites):
    """#371 review: a site that couldn't be read, one switched off, and one with no advert stating this exact car
    are told apart, in the server's words."""
    import asyncio
    _, state = sites
    state["fail"] = True
    failed: dict = {}
    assert asyncio.run(ll.estimate_comparables(SUB, user_id="u-status-1", sources=failed)) == []
    assert failed == {"AutoTrader": "couldn't be read", "WeBuyCars": "couldn't be read"}
    state["fail"] = False
    ll._failed.clear()  # the failed-search pause would otherwise hold both sites back (it is "couldn't be read" too)
    state["adverts"] = lambda site: [_advert("1.0 TSI Highline", 2020, 190000 + n, 50000, n, site) for n in range(3)]
    unconfirmed: dict = {}
    asyncio.run(ll.estimate_comparables(SUB, user_id="u-status-2", sources=unconfirmed))
    assert unconfirmed == {"AutoTrader": "no adverts stating this car's exact trim",
                           "WeBuyCars": "no adverts stating this car's exact trim"}
    _env()
    from services.market_analysis_context import enforce_evidence, market_evidence
    out = enforce_evidence(json.loads(json.dumps(FABRICATED)), market_evidence(NO_TU, [], failed))
    assert out["listings_summary"] == ("No live adverts for this trim were available, so no asking prices were used. "
                                       "(AutoTrader: couldn't be read; WeBuyCars: couldn't be read.)")


def test_the_cover_view_itself_never_shows_an_older_market_estimate():
    """#371 review: whatever the caller did first, a market estimate from before vehicle-only-8 (main's vehicle-only-7
    still told the model it had searched AutoTrader), or unstamped, reaches a cover agent only as out of date: no
    figures, no text."""
    _env()
    from core.cover_view import AI_PROMPT_VERSION, MARKET_ESTIMATE_PROMPTS, VERIFIED_PROMPTS, for_cover_agent
    assert AI_PROMPT_VERSION == "vehicle-only-9" and MARKET_ESTIMATE_PROMPTS == {"vehicle-only-8", "vehicle-only-9"}
    assert {f"vehicle-only-{n}" for n in range(1, 9)} <= VERIFIED_PROMPTS  # every earlier stamp stays verified
    for stamp in ("vehicle-only-6", "vehicle-only-7"):
        old = {"generated_at": "2026-12-01T00:00:00+00:00", "model": "gpt-5.2", "prompt_version": stamp,
               "analysis": {**FABRICATED, "confidence": "high"}}
        assert for_cover_agent({"market_analysis": old})["market_analysis"] == {"outdated": True}, stamp
    assert for_cover_agent({"market_analysis": {"outdated": True}})["market_analysis"] == {"outdated": True}
    new = for_cover_agent({"market_analysis": {**old, "prompt_version": "vehicle-only-8"}})["market_analysis"]
    assert new["analysis"]["retail_price_estimate_zar"] == 200000


def test_an_estimate_from_an_older_prompt_is_never_reused():
    _env()
    from routes.submission_ai import _recent_ai_result
    from core.cover_view import AI_PROMPT_VERSION
    now = datetime.now(timezone.utc).isoformat()
    dealer = {"role": "dealer"}
    current = {"input_fp": "f", "generated_at": now, "prompt_version": AI_PROMPT_VERSION}
    assert _recent_ai_result(current, dealer, "f")["cached"] is True
    for old in ("vehicle-only-6", "vehicle-only-7", None):
        assert _recent_ai_result({**current, "prompt_version": old}, dealer, "f") is None, old


def test_an_estimate_over_30_days_old_is_shown_marked_aged():
    """Owner, 8 Dec 2026: over 30 days old, a current estimate is still shown (figures and text) but marked `aged`, so
    the app and the PDF say it may be out of date and the dealer can tap Refresh; it is never re-run on its own."""
    _env()
    from datetime import timedelta
    from routes.submission_ai import mark_aged
    now = datetime(2026, 12, 8, 12, 0, tzinfo=timezone.utc)
    est = {"prompt_version": "vehicle-only-8", "analysis": {"retail_price_estimate_zar": 200000}}

    def view(**kw):
        return mark_aged({"market_analysis": {**est, **kw}}, now)["market_analysis"]
    assert "aged" not in view(generated_at=(now - timedelta(days=29)).isoformat())
    assert "aged" not in view(generated_at=(now - timedelta(days=30)).isoformat())  # exactly 30 days: not yet
    old = view(generated_at=(now - timedelta(days=31)).isoformat())
    assert old["aged"] is True and old["analysis"] == est["analysis"]  # still shown in full
    assert old["age_days"] == 31  # the screens show the server's count, never their own clock (#371 review)
    for bad in ({"generated_at": "not a date"}, {"generated_at": None}, {}, {"generated_at": "2026-11-01T00:00:00"}):
        got = view(**bad)  # unreadable, missing or without a time zone: can't be shown as recent
        assert got["aged"] is True and got["age_days"] is None, bad
    assert mark_aged({"market_analysis": {"outdated": True}}, now)["market_analysis"] == {"outdated": True}
    assert mark_aged({}, now) == {}


@pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
def test_the_car_page_and_pdf_view_mark_an_old_estimate_and_run_nothing(monkeypatch, fake):
    from datetime import timedelta
    from routes import submission_ai

    async def scenario(api, tokens, db):
        await db.submissions.insert_one({**SUB, "market_values": {"status": "ok", "retail": 210000}})
        stored = await db.submissions.find_one({"id": "sub-h"}, {"_id": 0, "photos": 0})
        fp = submission_ai._result_fp("market_analysis", stored, await submission_ai._reports(stored))
        made = (datetime.now(timezone.utc) - timedelta(days=31)).isoformat()
        await db.submissions.update_one({"id": "sub-h"}, {"$set": {"market_analysis": {
            "prompt_version": "vehicle-only-8", "input_fp": fp, "generated_at": made,
            "analysis": {"retail_price_estimate_zar": 200000}}, "market_analysis_at": made}})
        used = []
        fake_api(monkeypatch, used)
        shown = (await api.get("/api/submissions/sub-h", headers=auth(tokens["a"]))).json()["submission"]
        printed = await submission_ai.current_ai_results(dict(await db.submissions.find_one({"id": "sub-h"},
                                                                                             {"_id": 0})))
        return shown, printed, used

    shown, printed, used = run(monkeypatch, scenario)
    for v in (shown, printed):
        assert v["market_analysis"]["aged"] is True and v["market_analysis"]["analysis"]["retail_price_estimate_zar"]
    assert used == []  # nothing re-run on its own


def test_the_pdf_says_an_old_estimate_is_over_30_days_old():
    _env()
    from types import SimpleNamespace
    from pdf_valuation.market import add_insights
    story: list = []
    ma = {"aged": True, "generated_at": "2026-11-01T00:00:00+00:00", "analysis": {"confidence": "medium"}}
    add_insights(SimpleNamespace(sub={"market_analysis": ma}, story=story, shows=lambda _code: True))
    text = " ".join(getattr(p, "text", "") for p in story)
    assert "This estimate is over 30 days old: refresh it in the app for a current one." in text
    assert "AI" not in text


class _Logged(dict):
    """A submission that records every field read from it."""
    def __init__(self, *a):
        super().__init__(*a)
        self.read = set()

    def get(self, k, default=None):
        self.read.add(k)
        return super().get(k, default)

    def __getitem__(self, k):
        self.read.add(k)
        return super().__getitem__(k)


def test_the_estimate_reads_only_its_listed_fields_and_stays_current_when_others_change():
    """Owner, 8 December 2026 (fast, efficient, cost-effective): the market estimate reads only the fields it needs.
    Its dossier, adverts and evidence read nothing outside _PROMPT_INPUTS["market_analysis"] (the report orders are
    attached by the endpoint), the endpoint's read is projected to them, and an unrelated change (a deal outcome,
    seller details) doesn't make a paid estimate stale, while a change to a listed field does."""
    _env()
    from routes.submission_ai import _MARKET_READ, _PROMPT_INPUTS, _result_fp
    from services.market_analysis_context import _market_analysis_context, market_evidence
    fields = set(_PROMPT_INPUTS["market_analysis"])
    full = {**SUB, "year_registered": 2021, "colour": "White", "mechanical_condition": 8, "service_history": "Full",
            "paint_evidence": True, "accident_damage": True, "accident_damage_types": ["minor"], "mm_code": "60012345",
            "reconditioning_items": [{"category": "Tyres", "amount_zar": 4000}], "reconditioning_total_zar": 4000,
            "tu_values_fetched_at": "2026-12-01", "market_values": {"status": "ok", "retail_price_zar": 210000},
            "reports": {"kredo_cartrust": {"callback_payload": {"cartrust_json": {"claim_count": 1}}}},
            "bimmer_spec": {"options": ["Sunroof"]}, "mb_spec": {"status": "ok", "options": []},
            "outvin_spec": {"status": "ok", "model": "Polo"}, "landrover_osh": {"services": [{"service_date": "x"}]},
            "seller_name": "Thandi", "seller_id_number": "8001015009087", "deal_outcome": "sold"}
    logged = _Logged(full)
    _market_analysis_context(logged, [_live()])
    ll.criteria_for(logged)
    ll.site_names(logged, "autotrader", CRITERIA)
    market_evidence(logged, [])
    assert logged.read - {"report_orders_snapshot"} <= fields, logged.read - fields
    projected = {k: v for k, v in full.items() if k in _MARKET_READ}
    assert "seller_name" not in projected and "photos" not in _MARKET_READ
    assert _market_analysis_context(projected, [_live()]) == _market_analysis_context(full, [_live()])
    reports = {"report_orders": [], "oem": None}
    fp = _result_fp("market_analysis", full, reports)
    assert _result_fp("market_analysis", projected, reports) == fp
    assert _result_fp("market_analysis", {**full, "deal_outcome": "lost", "seller_name": "Bea"}, reports) == fp
    assert _result_fp("market_analysis", {**full, "mileage": 61000}, reports) != fp
    assert _result_fp("market_analysis", full, {"report_orders": [{"id": "r1"}], "oem": None}) != fp


BROWSING = ("opened", "scan the entire", "scanned", "search url", "autotrader.co.za", "result set")


@pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
@pytest.mark.parametrize("fail", [False, True])
def test_the_endpoint_never_claims_to_browse_and_stores_its_evidence(monkeypatch, fake, sites, fail):
    reads, state = sites
    state["fail"] = fail
    sent = []

    async def scenario(api, tokens, db):
        await db.submissions.insert_one(dict(SUB))
        fake_api(monkeypatch, [])
        import openai
        base = openai.AsyncOpenAI

        class Capture(base):
            async def create(self, model, messages, **kw):
                sent.append(messages)
                return await super().create(model, messages, **kw)
        monkeypatch.setattr(openai, "AsyncOpenAI", Capture)
        res = await api.post("/api/submissions/sub-h/market-analysis", headers=auth(tokens["a"]))
        return res, await db.submissions.find_one({"id": "sub-h"}, {"_id": 0})

    res, stored = run(monkeypatch, scenario)
    assert res.status_code == 200, res.text
    assert reads == {"autotrader": 1, "webuycars": 1, "carscoza": 0}
    system = json.dumps(sent[0][0]).lower()
    for claim in BROWSING:
        assert claim not in system, claim
    assert "cannot browse" in system
    body, user = res.json(), json.dumps(sent[0])
    assert stored["market_analysis"]["evidence"] == body["evidence"] and body["prompt_version"] == "vehicle-only-9"
    assert body["evidence"]["transunion"]["retail"] == 215000
    assert body["evidence"]["drive"] is None  # no catalogue row for this car: the drive the adverts used, stored
    if not fail:
        assert "Live listings read from AutoTrader at" in user and "Live listings read from WeBuyCars at" in user
        # The car's own year, read first (#1483): its two 2020 adverts on each site.
        assert [(a["site"], a["count"]) for a in body["evidence"]["adverts"]] == [("AutoTrader", 2), ("WeBuyCars", 2)]
        assert body["analysis"]["disclaimer"] == ("Estimate from the vehicle's details and TransUnion values, weighed "
                                                  "against advertised asking prices on AutoTrader and WeBuyCars.")
    else:
        assert "no observed adverts" in user
        assert body["evidence"]["adverts"] == []
        assert body["analysis"]["disclaimer"] == ("Estimate from the vehicle's details and TransUnion values, not "
                                                  "based on advertised prices.")


@pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
@pytest.mark.parametrize("stamp", ["vehicle-only-6", "vehicle-only-7"])
def test_an_old_stored_estimate_is_shown_only_as_out_of_date_and_refresh_makes_a_new_one(monkeypatch, fake, stamp):
    """A vehicle-only-6 or main's vehicle-only-7 estimate (both told the model it had searched AutoTrader) with
    matching inputs, made a minute ago: no screen, cover view or PDF shows its figures or text, and the dealer's
    refresh is not answered from it."""
    from routes import submission_ai

    async def scenario(api, tokens, db):
        # Market values already fetched: opening the car would otherwise fetch them, an input change hiding it anyway.
        await db.submissions.insert_one({**NO_TU, "market_values": {"status": "ok", "retail": 210000}})
        stored = await db.submissions.find_one({"id": "sub-h"}, {"_id": 0, "photos": 0})
        fp = submission_ai._result_fp("market_analysis", stored, await submission_ai._reports(stored))  # matching
        old = {"prompt_version": stamp, "input_fp": fp, "generated_at": datetime.now(timezone.utc).isoformat(),
               "analysis": dict(FABRICATED)}
        await db.submissions.update_one({"id": "sub-h"}, {"$set": {"market_analysis": old,
                                                                    "market_analysis_at": old["generated_at"]}})
        dealer = auth(tokens["a"])
        shown = (await api.get("/api/submissions/sub-h", headers=dealer)).json()["submission"]
        printed = await submission_ai.current_ai_results(dict(await db.submissions.find_one({"id": "sub-h"},
                                                                                             {"_id": 0})))
        used = []
        fake_api(monkeypatch, used)
        made = await api.post("/api/submissions/sub-h/market-analysis", headers=dealer)
        return shown, printed, made, used

    shown, printed, made, used = run(monkeypatch, scenario)
    for view in (shown, printed):
        assert view["market_analysis"] == {"outdated": True} and "market_analysis_at" not in view
    assert made.status_code == 200 and len(used) == 1 and not made.json().get("cached")
    assert made.json()["prompt_version"] == "vehicle-only-9"
    assert made.json()["analysis"]["confidence"] == "low"  # no TransUnion values, no adverts (switched off here)


@pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
def test_a_second_estimate_keeps_the_first_for_the_admin_only(monkeypatch, fake):
    """Owner, 8 Dec 2026: an estimate is made again when its inputs change, "but the previous version stored". The
    replaced one (result, prompt version and source, input fingerprint and summary, time) is kept in its own table:
    the car's own read doesn't carry it, a dealer can't list it, an admin can."""
    async def scenario(api, tokens, db):
        # Market values already fetched: opening the car would otherwise fetch them, an input change hiding it.
        await db.submissions.insert_one({**SUB, "market_values": {"status": "ok", "retail": 210000}})
        fake_api(monkeypatch, [])
        dealer, admin = auth(tokens["a"]), auth(tokens["admin"])
        first = (await api.post("/api/submissions/sub-h/market-analysis", headers=dealer)).json()
        second = (await api.post("/api/submissions/sub-h/market-analysis", headers=admin)).json()  # admins don't reuse
        car = (await api.get("/api/submissions/sub-h", headers=dealer)).json()["submission"]
        as_dealer = await api.get("/api/admin/submissions/sub-h/market-estimates", headers=dealer)
        as_admin = (await api.get("/api/admin/submissions/sub-h/market-estimates", headers=admin)).json()
        return first, second, car, as_dealer, as_admin

    first, second, car, as_dealer, as_admin = run(monkeypatch, scenario)
    assert second["generated_at"] != first["generated_at"] and not second.get("cached")
    assert car["market_analysis"]["generated_at"] == second["generated_at"]
    assert "market_estimate_history" not in json.dumps(car) and as_dealer.status_code == 403
    [kept] = as_admin["estimates"]
    for k in ("generated_at", "prompt_version", "prompt_source", "input_fp", "inputs", "analysis", "evidence"):
        assert kept[k] == first[k], k
    assert kept["submission_id"] == "sub-h" and kept["replaced_at"] and kept["inputs"]["mileage"] == 60000


@pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
def test_the_estimate_history_goes_to_the_trash_with_the_car_and_comes_back_with_it(monkeypatch, fake):
    """#371 review: deleting the car moves its kept estimates to the trash with it; restoring brings back exactly
    them, with no copy left behind. The car's catalogue drive is stored with the new estimate's evidence."""
    async def scenario(api, tokens, db):
        await db.submissions.insert_one({**SUB, "mm_code": "60012345", "market_values": {"status": "ok", "retail": 1}})
        await db.vehicle_specs.insert_one({"mm_code": "60012345", "drive": "F"})
        fake_api(monkeypatch, [])
        admin = auth(tokens["admin"])
        await api.post("/api/submissions/sub-h/market-analysis", headers=admin)
        made = (await api.post("/api/submissions/sub-h/market-analysis", headers=admin)).json()
        before = await db.market_estimate_history.find({"submission_id": "sub-h"}, {"_id": 0}).to_list(None)
        gone = await api.delete("/api/admin/submissions/sub-h", headers=admin)
        trashed = await db.market_estimate_history.count_documents({"submission_id": "sub-h"})
        back = await api.post(f"/api/admin/trash/{gone.json()['trash_id']}/restore", headers=admin)
        after = await db.market_estimate_history.find({"submission_id": "sub-h"}, {"_id": 0}).to_list(None)
        return made, before, gone.status_code, trashed, back.status_code, after, await db.trash.count_documents({})

    made, before, gone, trashed, back, after, in_trash = run(monkeypatch, scenario)
    assert made["evidence"]["drive"] == "4x2"
    assert len(before) == 1 and gone == 200 and trashed == 0
    assert back == 200 and after == before and in_trash == 0


@pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
def test_the_estimate_history_keeps_only_the_newest_ten(monkeypatch):
    from routes import submission_ai
    ticks = iter(range(100))
    monkeypatch.setattr(submission_ai, "now_utc", lambda: f"2026-12-08T10:00:{next(ticks):02d}+00:00")

    async def scenario(api, tokens, db):
        for n in range(12):
            await submission_ai._keep_previous_estimate("sub-h", {"generated_at": f"made-{n}"})
        await submission_ai._keep_previous_estimate("sub-x", {"generated_at": "another car"})
        return (await api.get("/api/admin/submissions/sub-h/market-estimates", headers=auth(tokens["admin"]))).json()

    rows = run(monkeypatch, scenario)["estimates"]
    assert [r["generated_at"] for r in rows] == [f"made-{n}" for n in range(11, 1, -1)]  # newest first, ten of them
