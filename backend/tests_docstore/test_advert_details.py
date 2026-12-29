"""AutoTrader advert details (#1529): what is read from an advert's own page, the warning labels, and the limits that keep
these reads behind searches. The sites are faked; no real advert or seller appears here."""
import asyncio
import itertools
import json
import time
from collections import OrderedDict, deque

import httpx
import pytest

from services import advert_details as ad
from services import live_listings as ll
from services import live_listings_net as net
from services import market_queue as queue
from tests_docstore.test_live_listings_limits import transport
from tests_docstore.test_market_queue import _redis

LINK = "https://www.autotrader.co.za/car-for-sale/ford/ranger/raptor/"


@pytest.fixture(autouse=True)
def fresh(monkeypatch):
    monkeypatch.setenv("LIVE_LISTINGS_ENABLED", "1")
    monkeypatch.delenv("MARKET_QUEUE_ENABLED", raising=False)
    for mod, name, value in ((ad, "_cache", OrderedDict()), (ad, "_inflight", {}), (net, "_budgets", {}),
                             (net, "_blocked_until", {}), (net, "_global", deque()), (net, "_sems", {})):
        monkeypatch.setattr(mod, name, value)


def page(number, note="One owner, full history.", **info):
    rows = {"Last Updated": "09 December 2026", "Previous Owners": "1",
            "Service History": "Full Franchise Service History", "Body Type": "Double Cab", **info}
    data = {"listingId": str(number), "description": note, "sellerPhone": "0820000000", "salesPerson": "Sentinel Person",
            "additionalInformation": [{"label": k, "text": v} for k, v in rows.items()]}
    return (f"<html><a href='/car-for-sale/ford/ranger/raptor/{number}'></a><script>createElement(await Components."
            f"Features_Listing_Listing_Views_Desktop_Listing(), {json.dumps(data)}, null);</script></html>")


def site(monkeypatch, **kw):
    return transport(monkeypatch, lambda req: httpx.Response(200, text=page(req.url.path.rsplit("/", 1)[1], **kw)))


async def ask(urls, user, dealership, poll=False):
    """As the app does: again, at once, for what is still to come."""
    out = await ad.details(urls, user, dealership, poll=poll)
    while out["status"] == "pending":
        more = await ad.details([u for u in urls if u not in out["adverts"]], user, dealership, poll=True)
        out = {"status": more["status"], "adverts": {**out["adverts"], **more["adverts"]}}
    return out


# ----------------------------------------------------------------------------- the page

def test_only_the_five_details_leave_the_page():
    out = ad.parse(page(28585668, note="<p>Clean &amp; tidy.</p>Call us<br>today\r\n\r\n\r\n\r\nBye"), "28585668")
    assert out == {"owners": 1, "service": "Full franchise", "updated": "2026-12-09",
                   "note": "Clean & tidy.\nCall us\ntoday\n\nBye", "warnings": []}


def test_missing_and_odd_values_are_left_empty():
    out = ad.parse(page(1234567, note="  ", **{"Previous Owners": "Unknown", "Service History": "",
                                                "Last Updated": "yesterday"}), "1234567")
    assert out == {"owners": None, "service": None, "updated": None, "note": None, "warnings": []}
    assert ad._service("No Service History") == "None" and ad._service("Partial Service History") == "Partial"
    assert ad.seller_note(["x"]) == (None, []) and len(ad.seller_note("a" * 9000)[0]) == ad.NOTE_MAX + 1


def test_another_advert_is_never_shown_and_a_changed_page_is_a_fault():
    assert ad.parse(page(7654321), "1234567") == {}                         # sold: the site answered with another car
    assert ad.parse("<html>Search results</html>", "1234567") == {}
    with pytest.raises(net.SiteUnavailable):
        ad.parse("<a href='/car-for-sale/ford/ranger/raptor/1234567'></a>", "1234567")
    with pytest.raises(net.SiteUnavailable):
        ad.parse(page(1234567).replace('"listingId"', '"id"'), "1234567")


@pytest.mark.parametrize("url", [
    None, "", LINK, LINK + "12", LINK + "1234567/extra", "http://www.autotrader.co.za/car-for-sale/a/b/1234567",
    "https://www.webuycars.co.za/car-for-sale/a/b/1234567", "https://img.autotrader.co.za/car-for-sale/a/b/1234567",
    "https://www.autotrader.co.za/car-for-sale/../admin/1234567", "https://www.autotrader.co.za/dealers/a/b/1234567",
    "https://www.autotrader.co.za@offsite.invalid/car-for-sale/a/b/1234567", "https://offsite.invalid/car-for-sale/a/b/1234567",
    "https://www.autotrader.co.za/car-for-sale/a%2f/b/1234567"])
def test_only_an_adverts_own_page_is_ever_requested(url, monkeypatch):
    sent = site(monkeypatch)
    assert ad.advert_path(url) is None
    assert asyncio.run(ad.details([url], "u", "d"))["adverts"] == {url: None} and not sent


# ----------------------------------------------------------------------------- the warning labels

@pytest.mark.parametrize("note, labels", [
    ("** This Vehicle is Stolen and Recovered** Cash ONLY", ["Stolen and recovered"]),
    ("STOLEN/RECOVERED unit", ["Stolen and recovered"]),
    ("Stolen & recovered, no accident damage", ["Stolen and recovered"]),
    ("Recovered stolen vehicle. Runs well", ["Stolen and recovered"]),
    ("Please note this is a rebuilt vehicle", ["Rebuilt"]),
    ("Re-built, papers in order", ["Rebuilt"]),
    ("Code 3 vehicle, licensed", ["Rebuilt"]),
    ("Accident damaged, sold as is", ["Accident damaged"]),
    ("Accident-damage on the left side", ["Accident damaged"]),
    ("Stolen and recovered. Code 3. Accident damaged", ["Stolen and recovered", "Rebuilt", "Accident damaged"]),
    # Denials
    ("No accident damage", []), ("Never been in an accident, never rebuilt", []), ("Not a code 3", []),
    ("Not stolen and recovered", []), ("Accident damage free", []), ("Accident damaged: No", []),
    ("Accident free, not rebuilt or repaired", []), ("Has no previous accident damage", []),
    ("This isn't a rebuilt vehicle", []), ("Rebuilt? No", []), ("Without any accident damage", []),
    # A part, or the dealer's own advertising
    ("Motor was stripped, checked and then fully rebuilt", []), ("Rebuilt the whole engine", []),
    ("Engine rebuilt at 120 000 km", []), ("Rebuilt gearbox fitted", []), ("Gearbox was recently rebuilt", []),
    ("We buy accident damaged cars", []), ("Trade-ins welcome, code 3 included", []),
    ("Warranty covers accident damage", []), ("Tracker fitted: stolen vehicle recovery", []),
    # A denial reaches through the list it starts
    ("We do not sell stolen and recovered, accident damaged or rebuilt cars", []),
    ("This car is not stolen and recovered, accident damaged or rebuilt", []),
    ("This is not a stolen and recovered or accident damaged or rebuilt vehicle", []),
    ("No rust, dents or accident damage", []), ("No dents, scratches, leaks, electrical faults, accident damage", []),
    ("Not modified, rebuilt, repaired or resprayed", []), ("No finance, rust or accident damage", []),
    ("Accident damaged or rebuilt? No", []), ("Stolen/recovered: no, accident damaged: no, code 3: no", []),
    # One answer closes the whole question
    ("Stolen and recovered, accident damaged or rebuilt? No", []), ("Accident damaged, rebuilt or stolen and recovered: No", []),
    ("Stolen and recovered? Yes, accident damaged or rebuilt? No", ["Stolen and recovered"]),
    ("Accident damaged, written off or hijacked - no", []), ("Accident damaged?\nNo", []), ("Looking for a code 3? Call us", []),
    ("Accident damaged or rebuilt? Yes", []), ("Rebuilt? Yes", ["Rebuilt"]), ("Accident damaged: yes", ["Accident damaged"]),
    ("Stolen and recovered, spare key: no", ["Stolen and recovered"]), ("Code 3 - no bank finance, cash only", ["Rebuilt"]),
    ("Free of accident damage", []), ("Accident damage and rust free", []), ("Neither rebuilt nor accident damaged", []),
    # but not into something else
    ("No finance available, stolen and recovered", ["Stolen and recovered"]),
    ("No finance on this vehicle as it is a code 3", ["Rebuilt"]), ("No warranty, code 3", ["Rebuilt"]),
    ("Not a runner - accident damaged", ["Accident damaged"]),
    ("No rust, vehicle is stolen and recovered", ["Stolen and recovered"]),
    ("No accident damage, but rebuilt", ["Rebuilt"]), ("Stolen and recovered: no, accident damaged: yes", ["Accident damaged"]),
    # Advertising beside a disclosure
    ("Accident damaged, trade-ins welcome", ["Accident damaged"]),
    ("Finance and trade-ins welcome, stolen and recovered", ["Stolen and recovered"]),
    ("Stolen and recovered, full cover available", ["Stolen and recovered"]),
    ("We buy all cars, accident damaged, code 3, non runners", []), ("Insurance covers theft, accident damage and fire", []),
    ("We finance code 3 vehicles", []), ("We also sell accident damaged and code 3 units", []),
    ("Specialists in accident damaged vehicles", []), ("We do not finance, code 3", ["Rebuilt"]),
    ("Trade-ins welcome, accident damaged or code 3", []), ("Accident damaged and rebuilt cars wanted", []),
    ("Postal code 3201", []), ("Key code 30", []), ("", []), (None, []),
])
def test_warning_labels(note, labels):
    assert ad.warnings(note) == labels


SAID = {"stolen and recovered": "Stolen and recovered", "rebuilt": "Rebuilt", "accident damaged": "Accident damaged"}


@pytest.mark.parametrize("a, b, c", itertools.permutations(SAID))
def test_a_list_is_denied_or_disclosed_as_a_whole_in_any_order(a, b, c):
    for denied in ("not {}, {} or {}", "not {}, not {}, not {}", "never {}, {}, {}", "neither {} nor {} nor {}", "we do not sell {}, {} or {} cars",
                   "no {} or {} or {} history", "{}, {} or {}? no", "{}, {}, {}? no", "{}, {} or {}: no", "{}, {} or {} - no", "{} / {} / {}: n/a",
                   "{}? no, {}? no, {}? no", "{}: no, {}: no, {}: no", "has it been {}, {} or {}? never", "we buy {}, {} and {} cars",
                   "{}, {} or {}? yes"):  # a yes that doesn't say which
        note = denied.format(a, b, c)
        assert ad.warnings(note) == [], note
    for told in ("{}, {}, {}", "{} and {} and {}", "{}. {}. {}", "{}: yes, {}: yes, {}: yes", "no finance, {}, {} and {}", "{}, {}, {}, trade-ins welcome",
                 "{}, {} and {} - no finance", "{}, {} and {}, spare key: no"):
        note = told.format(a, b, c)
        assert ad.warnings(note) == list(SAID.values()), note
    for one in ("{}? yes, {} or {}? no", "{}: yes, {}: no, {}: no", "{} but not {} or {}", "{}. not {} or {}", "{}, never {} or {}"):
        note = one.format(a, b, c)
        assert ad.warnings(note) == [SAID[a]], note


# ----------------------------------------------------------------------------- WeBuyCars' own inspection

def test_webuycars_condition_comes_from_the_search_answer():
    def issue(name, said, **kw):
        return {"Description": name, "Comments": said, "HasAnyRoadworthyRelevant": True, "RepairWay": "Roadworthy Relevant", **kw}

    car = {"Make": "Ford", "Model": "Ranger", "StockNumber": "9TEST0001", "Year": 2019, "Price": 300000, "Condition": "Normal wear and tear",
           "PricingGrade": "Grade3 Normal wear and tear", "InspectionCondition": "Note", "ServiceHistory": "Complete, Up To Date",
           "LastServiceDate": "2026-03-23T00:00:00+00:00", "LastServiceKM": 181752, "RoadworthyRelevantIssues": 5,
           "AssignedParkingBay": "Sentinel", "InspectionDetails": [
               issue("front_left_tyre_depth", "0"), issue("front_left_tyre_(condition_and_roadworthiness)", "Tyres are bald."),
               issue("parking_brake_result", "False"), issue("indicate_which_leaks_are_present", "Engine Oil Leak"),
               issue("noises_/_vibration", "Loud noises."), issue("paint", "Scratched", HasAnyRoadworthyRelevant=False)]}
    bare = {"Make": "Ford", "Model": "Ranger", "StockNumber": "9TEST0002", "LastServiceKM": 0, "InspectionDetails": "x",
            "RoadworthyRelevantIssues": 0}
    rows, _ = ll.parse_webuycars({"data": [car, bare], "total": 2})
    assert rows[0]["condition"] == {
        "grade": 3, "wear": "Normal wear and tear", "category": "Note", "service": "Complete, up to date",
        "serviced_on": "2026-03-23", "serviced_km": 181752, "issue_count": 4, "issues": [
            {"name": "Front left tyre", "note": "Tyres are bald."}, {"name": "Parking brake", "note": None},
            {"name": "Leaks", "note": "Engine Oil Leak"}, {"name": "Noises/vibration", "note": "Loud noises."}]}
    assert rows[1]["condition"] == {"grade": None, "wear": None, "category": None, "service": None, "serviced_on": None,
                                    "serviced_km": None, "issues": [], "issue_count": 0}
    shared = queue._public({"listings": rows, "read": 2, "total_on_site": 2, "fetched_at": 1,
                            "left_out": dict.fromkeys(("duplicate", "other_vehicle", "year", "fuel_or_gearbox"), 0)}, "webuycars")
    assert shared["listings"][0]["condition"] == rows[0]["condition"] and "Sentinel" not in json.dumps(shared)


# ----------------------------------------------------------------------------- reads and limits

def test_one_read_serves_every_dealer_for_a_day(monkeypatch):
    sent = site(monkeypatch)
    urls = [LINK + "1000001", LINK + "1000002"]

    async def run():
        both = await asyncio.gather(*(ask(urls, f"u{i}", f"d{i}") for i in range(5)))
        later = await ad.details([urls[0] + "?ref=1"], "u9", "d9", poll=True)
        return both, later

    both, later = asyncio.run(run())
    assert len(sent) == 2 and all(b == both[0] for b in both)
    assert both[0]["status"] == "ok" and both[0]["adverts"][urls[1]]["owners"] == 1
    assert later["adverts"][urls[0] + "?ref=1"]["service"] == "Full franchise"
    assert "Sentinel" not in json.dumps(both) and "082" not in json.dumps(both)
    assert ad._cache["1000001"][0] - time.monotonic() > 23 * 3600


def test_a_slow_site_answers_pending_and_a_status_check_starts_nothing(monkeypatch):
    monkeypatch.setattr(ad, "WAIT_S", 0.05)
    active = peak = 0

    async def slow(req):
        nonlocal active, peak
        active += 1
        peak = max(peak, active)
        await asyncio.sleep(0.1)
        active -= 1
        return httpx.Response(200, text=page(req.url.path.rsplit("/", 1)[1]))

    sent = transport(monkeypatch, slow)
    urls = [LINK + "1000001", LINK + "1000002"]

    async def run():
        first = await ad.details(urls, "u", "d")
        last = await ask(urls, "u", "d", poll=True)
        unknown = await ad.details([LINK + "1000003"], "u", "d", poll=True)
        return first, last, unknown

    first, last, unknown = asyncio.run(run())
    assert first == {"status": "pending", "retry_after_ms": ad.RETRY_MS, "adverts": {}}
    assert last["status"] == "ok" and all(last["adverts"].values())
    assert unknown == {"status": "ok", "adverts": {LINK + "1000003": None}}
    assert len(sent) == 2 and peak == 1  # one at a time: a search always has the site's other slot


def test_the_first_advert_in_is_answered_at_once(monkeypatch):
    async def run():
        slow = asyncio.Event()

        async def answer(req):
            number = req.url.path.rsplit("/", 1)[1]
            if number == "1000002":
                await slow.wait()
            return httpx.Response(200, text=page(number))

        transport(monkeypatch, answer)
        urls = [LINK + "1000001", LINK + "1000002"]
        first = await ad.details(urls, "u", "d")
        again = asyncio.create_task(ad.details(urls[1:], "u", "d", poll=True))
        await asyncio.sleep(0)
        slow.set()
        return urls, first, await again

    urls, first, again = asyncio.run(run())
    assert first["status"] == "pending" and list(first["adverts"]) == urls[:1] and first["retry_after_ms"] == 0
    assert again["status"] == "ok" and again["adverts"][urls[1]]["owners"] == 1  # waited for, not sent away


def test_adverts_stop_at_half_the_hour_and_searches_go_on(monkeypatch):
    monkeypatch.setattr(net, "ADVERT_PER_HOUR", 1)
    monkeypatch.setattr(net, "GLOBAL_PER_HOUR", 2)
    sent = site(monkeypatch)

    async def run():
        out = await ask([LINK + "1000001", LINK + "1000002"], "u", "d")
        await net.fetch(ad.SITE, "GET", "https://www.autotrader.co.za/cars-for-sale")
        return out

    out = asyncio.run(run())
    assert sorted(v is None for v in out["adverts"].values()) == [False, True] and len(sent) == 2


def test_allowances_are_separate_from_searches(monkeypatch):
    monkeypatch.setattr(net, "USER_ADVERTS", (3, 600))
    monkeypatch.setattr(net, "DEALERSHIP_ADVERTS", (4, 600))
    sent = site(monkeypatch)

    async def run():
        a = await ask([LINK + str(1000001 + i) for i in range(5)], "u1", "d")
        b = await ask([LINK + str(2000001 + i) for i in range(5)], "u2", "d")
        return a, b

    a, b = asyncio.run(run())
    assert sum(v is not None for v in a["adverts"].values()) == 3
    assert sum(v is not None for v in b["adverts"].values()) == 1 and len(sent) == 4
    assert not net._budgets.get("user:u1")  # no search was charged


def test_a_refusal_rests_the_site_and_a_failure_is_remembered_briefly(monkeypatch):
    sent = transport(monkeypatch, lambda req: httpx.Response(429))
    urls = [LINK + "1000001", LINK + "1000002"]
    out = asyncio.run(ask(urls, "u", "d"))
    assert out == {"status": "ok", "adverts": dict.fromkeys(urls)} and len(sent) == 1
    assert ad._cache["1000001"][0] - time.monotonic() <= ll.FAILED_TTL_S


def test_the_kill_switch_stops_reads_and_cached_answers(monkeypatch):
    sent = site(monkeypatch)
    asyncio.run(ad.details([LINK + "1000001"], "u", "d"))
    monkeypatch.setenv("LIVE_LISTINGS_ENABLED", "0")
    assert asyncio.run(ad.details([LINK + "1000001"], "u", "d")) == {"status": "disabled", "adverts": {}}
    with pytest.raises(net.Busy):
        asyncio.run(ad.read("/car-for-sale/ford/ranger/raptor/1000002"))
    assert len(sent) == 1


# ----------------------------------------------------------------------------- the shared worker

def test_without_shared_storage_nothing_is_read_locally(monkeypatch):
    sent = site(monkeypatch)
    monkeypatch.setenv("MARKET_QUEUE_ENABLED", "1")
    monkeypatch.setattr(queue, "enabled", lambda: False)
    assert asyncio.run(ad.details([LINK + "1000001"], "u", "d"))["adverts"] == {LINK + "1000001": None} and not sent


def test_redis_adverts_wait_behind_searches_and_are_shared(monkeypatch):
    order = []

    async def permitted():
        return True

    async def search(make, model, criteria):
        order.append("search")
        return [], 0, True

    async def scenario(r):
        sent = site(monkeypatch)
        monkeypatch.setattr(ad, "WAIT_S", 0.05)
        urls = [LINK + "1000001", LINK + "1000002"]
        car = ll.Criteria(2019, 2021, None, None)
        first = await ad.details(urls, "private-user", "private-dealer")
        assert first["status"] == "pending" and first["adverts"] == {}
        assert (await ad.details(urls, "other", "other"))["status"] == "pending"  # joined, not a second job
        await queue.dispatch(ad.SITE, "Toyota", "Corolla", car, "a", "b", defer=True)
        assert await queue.process_one(ad.SITE) and order == ["search"] and not sent
        assert await queue.process_one(ad.SITE) and await queue.process_one(ad.SITE) and len(sent) == 2
        assert not await queue.process_one(ad.SITE)
        done = await ad.details(urls, "private-user", "private-dealer", poll=True)
        assert done["status"] == "ok" and done["adverts"][urls[0]]["service"] == "Full franchise"
        for url in urls:
            state = queue._key("state:" + queue._advert_digest(ad.advert_path(url)))
            assert "private" not in await r.get(state) and await r.pttl(state) > 23 * 3600 * 1000
        assert await r.zcard(queue._key("adverts")) == 0
        # With a worker listening, the request that asks is the one that answers: nobody is sent away to wait (#1540).
        monkeypatch.setattr(ad, "WAIT_S", 5.0)

        async def worker():
            while not await queue.process_one(ad.SITE):
                await asyncio.sleep(0.02)

        fourth = LINK + "1000004"
        at_once, _ = await asyncio.gather(ad.details([fourth], "u", "d"), worker())
        assert at_once["status"] == "ok" and at_once["adverts"][fourth]["owners"] == 1
        monkeypatch.setattr(ad, "WAIT_S", 0.05)
        assert await ad.details(["https://example.com/x"], "u", "d") == {"status": "ok", "adverts": {"https://example.com/x": None}}
        # The hour's share for adverts is used up: this one fails, and a search still goes out.
        monkeypatch.setattr(net, "ADVERT_PER_HOUR", 3)
        third = LINK + "1000003"
        await ad.details([third], "u", "d")
        assert await queue.process_one(ad.SITE) and len(sent) == 3
        assert (await ad.details([third], "u", "d", poll=True)) == {"status": "ok", "adverts": {third: None}}

    monkeypatch.setattr(queue, "_permitted", permitted)
    monkeypatch.setitem(ll._FETCH, ad.SITE, search)
    _redis(monkeypatch, scenario)


def test_the_warnings_come_from_the_whole_note_not_the_part_shown():
    """#1608 review: a cut between "Rebuilt" and "engine" labelled a sound car, and one before the words lost the label."""
    lead = "a" * (ad.NOTE_MAX - 9) + ". "
    note, said = ad.seller_note(lead + "Rebuilt engine")
    assert note.endswith("Rebuilt…") and said == []
    note, said = ad.seller_note(lead + "x" * 40 + ". Stolen and recovered.")
    assert "Stolen" not in note and said == ["Stolen and recovered"]
    short = "a" * 1991 + ". "
    assert ll.carscoza_advert({"description": short + "Rebuilt engine"})["warnings"] == []
    assert ll.carscoza_advert({"description": short + "x" * 40 + ". Accident damaged."})["warnings"] == ["Accident damaged"]


@pytest.mark.parametrize("contact", [
    "0878134226", "082 123 4567", "+27 82 123 4567", "(011) 555-1234", "0027821234567", "082\u2013123\u20134567", "082\u00a0123\u20114567", "082/123/4567",
    "0 8 2 1 2 3 4 5 6 7", "082.123.4567", "082_123_4567", "82 123 4567", "\uff10\uff18\uff12 123 4567", "a.b@cars.co.za", "jane@localhost", "0*8*2* 1*2*3* 4*5*6*7",
    "https://wa.me/27821234567", "www.cars.example/x?y=1", "example.co.za/stock", "janescars.africa", "ex\u200bample.com"])
def test_contact_details_are_taken_out_of_a_note_that_is_kept(contact):
    assert ad.without_contacts(f"Call {contact} today") == "Call [see the advert] today"


@pytest.mark.parametrize("note", ["Tel.0821234567", "Tel:0821234567.", "jane (at) example.com", "jane @ example.com", "Find us @example"])
def test_no_part_of_a_contact_detail_is_left_beside_other_text(note):
    kept = ad.without_contacts(note)
    assert not any(c.isdigit() for c in kept) and "example" not in kept and "[see the advert]" in kept


def test_a_number_the_display_cut_short_is_taken_out_too():
    note, _said = ad.seller_note("a" * 1988 + ". Call 082 123 4567", 2000)
    assert note.endswith("Call 082 1…") and ad.without_contacts(note).endswith("Call [see the advert]")


@pytest.mark.parametrize("note", [None, "", "Call 082, 123, 4567", "See janescars dot com", "See janescars . co . za"])
def test_a_note_that_may_still_hold_a_contact_detail_is_not_kept(note):
    assert ad.without_contacts(note) is None


@pytest.mark.parametrize("note", ["R 429 900, 154 500 km, 0 to 100 km/h in 9.2 seconds", "2.0 110 kW 250 Nm, code 2, 2023/05/01",
                                  "Serviced 012 000 km", "Models 2019, 2020, 2021. 1.4TSI, 5.5l/100km… 20% off"])
def test_figures_in_a_kept_note_stay(note):
    assert ad.without_contacts(note) == note
