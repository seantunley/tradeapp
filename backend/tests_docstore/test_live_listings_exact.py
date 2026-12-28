"""#377: live listings match the car's exact model. Each advert's trim (whole words, engine size included),
generation, drive, body and doors are read. An advert of the same trim whose fuel and gearbox are stated and the same,
and which states nothing that differs from our car, is exact (owner's rule, 7 December 2026, #518: an unstated
generation, drive or body is named as unconfirmed but doesn't stop the match); the same trim with its fuel or gearbox
unstated is "wider" (never a default figure); a stated difference is another vehicle. comparables() gives the estimate the
exact adverts of the car's year and their figures, the wider set apart, and never reads a link-only site. The owner's
example: a 2021 Suzuki Jimny 1.5 GLX among GA and GL trims, a Gen 3 and a 2026. Never calls the sites."""
import asyncio
import os
from collections import OrderedDict, deque

import pytest

from services import live_listings as ll
from services import live_listings_net as net

C = ll.Criteria(2018, 2026)
AT = "https://www.autotrader.co.za/car-for-sale/suzuki/{}/{}"
HILUX = "https://www.autotrader.co.za/car-for-sale/toyota/hilux/x/{}"
DM = ll.Criteria(2018, 2026, "Diesel", "Manual")


@pytest.fixture(autouse=True)
def _fresh(monkeypatch):
    for mod, name, value in ((ll, "_cache", OrderedDict()), (ll, "_inflight", {}), (ll, "_failed", {}),
                             (ll, "_waiters", {}), (net, "_budgets", {}), (net, "_blocked_until", {}),
                             (net, "_global", deque())):
        monkeypatch.setattr(mod, name, value)
    monkeypatch.setattr(ll, "LINK_ONLY", frozenset({"carscoza"}))
    monkeypatch.setenv("LIVE_LISTINGS_ENABLED", "true")


def _ad(year, variant, price, n, path="jimny"):
    return ll._listing(year=year, variant=variant, price=price, mileage=40000 + n, colour="White", location="Durban",
                       url=AT.format(path, n), site="autotrader")


def _hilux(variant, price, fuel="Diesel", gearbox="Manual", year=2021, body=None):
    return ll._listing(year=year, variant=variant, price=price, mileage=60000, colour="White", location="Durban",
                       url=HILUX.format(price), fuel=fuel, transmission=gearbox, body=body, site="autotrader")


JIMNY = [_ad(2021, "1.5 GLX", 300000, 1), _ad(2021, "1.5 GLX Auto", 320000, 2), _ad(2026, "1.5 GLX", 420000, 3),
         _ad(2021, "1.5 GL", 260000, 4), _ad(2021, "1.5 GA", 240000, 5), _ad(2018, "1.3 JX", 150000, 6, "jimny-gen-3")]
# A 2021 Hilux 2.8 GD-6 Raider 4x4 double cab, generation 8, diesel manual: only the first is it, confirmed.
RAIDER = [_hilux("2.8 GD-6 Raider 4x4 Double Cab Gen 8", 600000),
          _hilux("2.8 GD-6 Raider 4x2 D/C Mk VIII", 450000),           # 4x2 is another vehicle
          _hilux("2.8 GD-6 Raider 4x4 S/C Gen 8", 480000),             # single cab is another vehicle
          _hilux("2.8 GD-6 Raider 4x4 D/C Gen 7", 400000),             # generation 7 is another vehicle
          _hilux("2.8 GD-6 Raider 4x4 D/C Gen 8", 610000, fuel=None),  # fuel not stated
          _hilux("2.8 GD-6 Raider 4x4 D/C Gen 8", 620000, gearbox=None),  # gearbox not stated
          _hilux("2.8 GD-6 Raider 4x4 D/C", 630000),                   # generation not stated
          _hilux("2.8 GD-6 Raider Gen 8", 640000, body="Double Cab"),  # drive not stated (body from the site's field)
          _hilux("2.8 GD-6 Raider 4x4 D/C Gen 8", 650000, year=2019)]  # outside the car's year


def _serve(monkeypatch, rows):
    calls = []

    async def fetch(make, model, c):
        calls.append(model)
        return list(rows), len(rows)
    monkeypatch.setitem(ll._FETCH, "autotrader", fetch)
    return calls


def test_trim_and_attributes_are_read_from_the_advert():
    assert ll.trim("1.5 GLX", "Suzuki", "Jimny") == ("1.5 GLX", "1.5 glx")
    assert ll.trim("Jimny 1.5 GLX A/T", "Suzuki", "Jimny")[1] == "1.5 glx"           # model, gearbox left out
    assert ll.trim("GLX 1.5")[1] == ll.trim("1.5 GLX auto")[1]                        # word order doesn't matter
    assert ll.generation("1.3 JX Gen 3") == "Gen 3"
    assert ll.generation("1.3 JX", "/car-for-sale/suzuki/jimny-gen-3/1.3-jx/6") == "Gen 3"  # from the advert's link
    # One form, whatever the wording: Gen 3, Generation 3, Mk 3, MkIII, Mark III and a bare III are one generation.
    for words in ("Gen 3", "Generation 3", "Mk 3", "MkIII", "Mark III", "Jimny III", "gen-3"):
        assert ll.generation(words) == "Gen 3", words
    assert ll.generation("Golf 2.0 GTI Mk7") == ll.generation("Golf GTI MkVII") == "Gen 7"
    assert ll.generation("Raider X", "2.0 V", "1.5 GLX", "/car-for-sale/suzuki/jimny/1.5-glx/1") is None  # trim letters
    assert ll.trim("1.3 JX Gen 3")[1] == "1.3 jx"                                     # the generation is not a trim word
    a = ll.attributes("2.8 GD-6 Raider 4x4 D/C 4-door")
    assert a == {"generation": None, "drive": "4x4", "body_type": "Double cab", "load": None, "doors": "4dr",
                 "seats": None, "kw": None}
    assert ll.attributes("1.0 TSI Comfortline 5dr Hatch", "Polo")["body_type"] == "Hatch"
    assert ll.attributes("2.4 GD-6 SR 4x2 S/C")["drive"] == "4x2"
    assert ll.trim("2.8 GD-6 Raider 4x4 D/C")[1] == ll.trim("2.8 GD-6 Raider 4x2 S/C")[1]  # read apart, not as trim
    # #518: the catalogue's "2.0D BI-TURBO WILDTRAK A/T P/U D/C" is the site's "2.0BiTurbo Double Cab 4x4 Wildtrak".
    ours = ll.trim("2.0D BI-TURBO WILDTRAK A/T P/U D/C", "Ford", "Ranger")[1]
    assert ours == "2.0 biturbo wildtrak"
    assert ll.trim("2.0BiTurbo Double Cab 4x4 Wildtrak Auto", "Ford", "Ranger")[1] == ours
    assert ll.trim("2.0 Bi-Turbo Wildtrak 4x4 D/C", "Ford", "Ranger")[1] == ours
    assert ll.trim("2.0SiT Double Cab Hi-Rider XLT", "Ford", "Ranger")[1] != ours        # another trim stays apart
    # As AutoTrader writes them (checked 7 Dec): no space before Bi-Turbo; Hi-Rider is a drive (4x2), not a trim word.
    assert ll.trim("2.0Bi-Turbo Double Cab Hi-Rider Wildtrak", "Ford", "Ranger")[1] == ours
    assert ll.attributes("2.0Bi-Turbo Double Cab Hi-Rider Wildtrak")["drive"] == "4x2"
    # AllGrip is Suzuki's 4x4 system: "1.5 GLX AllGrip" is a GLX (4x4); "AllGrip Pro" keeps Pro, another trim.
    assert ll.trim("1.5 GLX AllGrip", "Suzuki", "Jimny")[1] == ll.trim("JIMNY 1.5 GLX", "Suzuki", "Jimny")[1] == "1.5 glx"
    assert ll.attributes("1.5 GLX Allgrip 5-door Manual")["drive"] == "4x4"
    assert not ll.matches_derivative("1.5 GLX AllGrip Pro", "1.5 GLX")


def test_gl_never_matches_glx():
    assert not ll.matches_derivative("1.5 GL", "1.5 GLX")
    assert not ll.matches_derivative("1.5 GLX", "1.5 GL")
    assert not ll.matches_derivative("1.5 GA", "1.5 GLX")
    assert not ll.matches_derivative("1.5 GLX AllGrip Pro", "1.5 GLX")                # a higher trim is not ours
    assert not ll.matches_derivative("1.3 GLX", "1.5 GLX")                            # engine size must match
    assert ll.matches_derivative("Jimny 1.5 GLX auto", "1.5 GLX A/T", "Suzuki", "Jimny")


def _same(advert, derivative, make, model):
    return ll.matches_derivative(advert, derivative, make, model)


def test_catalogue_and_site_wordings_are_read_alike():
    """The general rule, with the catalogue's derivatives and the sites' own wordings (measured 8 Dec 2026): the same
    engine size, every trim word of the advert one of ours, after the same clean-up of both."""
    # Slash short forms are attributes, not trim words: A/C is Aircon, as AutoTrader writes it; C/C and P/U the load;
    # R/B a 4x2; P/V a panel van; any other (F/C, A/T) is dropped.
    hilux = "HILUX 2.0 VVTI A/C S/C C/C"
    assert ll.trim(hilux, "Toyota", "Hilux")[1] == "2.0 aircon vvti"
    assert _same("2.0 (Aircon)", hilux, "Toyota", "Hilux")
    assert not _same("2.0 S (Aircon)", hilux, "Toyota", "Hilux")                       # S is another trim
    assert ll.attributes(hilux)["load"] == "Chassis cab"
    assert ll.attributes("2.0 Vvti A/C Pick Up Single Cab")["load"] == "Pick-up"
    assert ll.attributes("FORTUNER 2.4GD-6 R/B")["drive"] == "4x2"
    assert ll.attributes("PICANTO 1.0 RUNNER F/C P/V")["body_type"] == "Panel van"
    assert _same("1.0 Runner Panel Van", "PICANTO 1.0 RUNNER F/C P/V", "Kia", "Picanto")
    # Bracketed codes are dropped ("(Aircon)" above is a word and stays); the doors are still read.
    assert ll.trim("318i A/T (G20)", "BMW", "3 Series")[1] == "318i"
    assert _same("318i", "318i A/T (G20)", "BMW", "3 Series")
    assert not _same("318i M Sport", "318i A/T (G20)", "BMW", "3 Series")
    assert ll.attributes("POLO VIVO 1.0 TSI GT (5DR)")["doors"] == "5dr"
    assert _same("Hatch 1.0TSI GT", "POLO VIVO 1.0 TSI GT (5DR)", "Volkswagen", "Polo Vivo")
    # Letters on the engine size: a lone D or T is the fuel or turbo; a longer word is read apart; a lone other
    # letter names the engine: AutoTrader's "250 Fleetside" is not the "250C Fleetside" it lists beside it.
    assert ll.trim("2.4GD-6")[1] == ll.trim("2.4 GD6")[1] == "2.4 gd6"                 # hyphens are ignored
    assert _same("2.5 XE", "NAVARA 2.5DE XE S/C P/U", "Nissan", "Navara")
    assert _same("2.5ddti XE Single Cab Pick Up", "NAVARA 2.5DDTI XE S/C P/U", "Nissan", "Navara")
    assert not _same("2.5DDTi SE", "NAVARA 2.5DDTI XE S/C P/U", "Nissan", "Navara")
    dmax = "D-MAX 250C FLEETSIDE S/C C/C"
    assert ll.trim(dmax, "Isuzu", "D-Max")[1] == "250c fleetside"
    assert _same("250C Fleetside", dmax, "Isuzu", "D-Max")
    assert not _same("250 Fleetside", dmax, "Isuzu", "D-Max")
    assert not _same("250 HO Fleetside Safety Single Cab Pick Up", dmax, "Isuzu", "D-Max")
    # Extra catalogue words (B4/B6 DISC) don't stop a match; BI-T is bi-turbo; 1.0T is the 1.0 EcoBoost.
    assert _same("2.0d XLT Auto Pick Up Double Cab", "RANGER 2.0D XLT B4 DISC 4X4 A/T P/U D/C", "Ford", "Ranger")
    wildtrak = "RANGER 2.0D BI-T WILDTRAK B6 DISC 4X4 A/T P/U D/C"
    assert _same("2.0Bi-Turbo Double Cab 4x4 Wildtrak", wildtrak, "Ford", "Ranger")
    assert not _same("2.0Bi-Turbo Double Cab 4x4 Raptor", wildtrak, "Ford", "Ranger")
    assert not _same("2.0SiT Double Cab 4x4 XLT", "RANGER 2.0D BI-T XLT 4X4 A/T P/U D/C", "Ford", "Ranger")
    ecosport = "ECOSPORT 1.0 ECOBOOST TREND A/T"
    assert _same("1.0T Trend Auto", ecosport, "Ford", "EcoSport")
    assert _same("1.0 EcoBoost Trend Auto", ecosport, "Ford", "EcoSport")
    assert not _same("1.0T Titanium Auto", ecosport, "Ford", "EcoSport")
    # A catalogue derivative that names several trims ("/" alternatives) is matched by any one of them.
    kwid = "KWID 1.0 EXPRESSION / LIFE / EVOLUTION 5DR"
    assert _same("1.0 Expression", kwid, "Renault", "Kwid")
    assert _same("1.0 Expression / Life / Evolution 5-Door", kwid, "Renault", "Kwid")
    assert not _same("1.0 Dynamique / ZEN / Techno 5-Door", kwid, "Renault", "Kwid")
    assert _same("1.0 Expression Auto", "KWID 1.0 EXPRESSION 5DR AMT", "Renault", "Kwid")  # AMT is a gearbox


def _wbc(variant, body, stock):
    return ll._listing(year=2021, variant=variant, price=400000, mileage=90000, colour="White", location="Gauteng",
                       body=body, fuel="Diesel", transmission="Automatic", site="webuycars",
                       url=f"https://www.webuycars.co.za/car-for-sale/Ford/Ranger/{stock}")


def test_webuycars_wordings_of_the_ranger_wildtrak():
    """#582: WeBuyCars writes the catalogue's wording in its own case, short forms spelled out ("2.0d XLT Auto Pick Up
    Double Cab", "Sup/cab", as read 8 Dec 2026), with its own body field beside it. The 2021 4x2 Wildtrak (catalogue
    drive R) matches its Wildtraks however bi-turbo is written, and never an XLT, Raptor, Stormtrak, Wildtrak X, a
    4x4 or a SuperCab."""
    car = ll.describe("RANGER 2.0D BI-TURBO WILDTRAK A/T P/U D/C", "Ford", "Ranger", "RANGER 2007 - 2022", "R")
    c = ll.Criteria(2020, 2022, "Diesel", "Automatic")
    match = lambda variant, body="Double Cab": ll.with_trim(  # noqa: E731
        _wbc(variant, body, 1), "Ford", "Ranger", car, c)["match"]
    for same in ("2.0d Bi-turbo Wildtrak Auto Pick Up Double Cab", "2.0d Bi Turbo Wildtrak Auto Pick Up Double Cab",
                 "2.0d Bi-t Wildtrak Auto Pick Up Double Cab", "2.0d Biturbo Wildtrak Auto Pick Up D/c",
                 "2.0d Wildtrak Auto Pick Up Double Cab"):
        assert match(same) == "exact", same
    for other in ("2.0d XLT Auto Pick Up Double Cab", "2.0d Bi-turbo XLT Auto Pick Up Double Cab",
                  "2.0d Bi-turbo Raptor 4x4 Auto Pick Up Double Cab", "2.0d Bi-turbo Stormtrak Auto Pick Up Double Cab",
                  "2.0d Bi-turbo Wildtrak X Auto Pick Up Double Cab", "2.0d Bi-turbo Wildtrak 4x4 Auto Pick Up Double Cab",
                  "2.2tdci XL Auto Pick Up Double Cab"):
        assert match(other) is None, other
    # "Sup/cab" is a SuperCab, whatever WeBuyCars' body field says ("Single Cab"): never our double cab, never a
    # single cab, and the catalogue's SUP/CAB, SUP CAB and SUPER CAB are the same cab.
    assert match("2.0d Bi-turbo Wildtrak Auto Pick Up Sup/cab", "Single Cab") is None
    assert ll.attributes("2.2tdci XL Auto Pick Up Sup/cab", "Single Cab")["body_type"] == "Extended cab"
    for cab in ("P/U SUP/CAB", "SUP CAB P/U", "SUPER CAB P/U"):
        assert ll.attributes(f"RANGER 2.2TDCI XL A/T {cab}")["body_type"] == "Extended cab", cab
        assert _same("2.2tdci XL Auto Pick Up Sup/cab", f"RANGER 2.2TDCI XL A/T {cab}", "Ford", "Ranger"), cab
    assert ll.trim("2.2tdci XL Auto Pick Up Sup/cab", "Ford", "Ranger")[1] == "2.2 tdci xl"
    single = ll.describe("RANGER 2.2TDCI XL P/U S/C", "Ford", "Ranger", "RANGER 2007 - 2022", "R")
    assert ll.with_trim(_wbc("2.2tdci XL Auto Pick Up Sup/cab", "Single Cab", 1), "Ford", "Ranger", single,
                        c)["match"] is None


def test_an_advert_must_name_a_real_trim_word():
    """An engine size, or an engine word (GD-6, TSI, VVTi), alone could be any trim: never exact. Unless our derivative
    itself is named by its engine alone, and the advert says all of it."""
    assert not ll.matches_derivative("1.5", "1.5 GLX")
    assert not _same("2.0 VVTi", "HILUX 2.0 VVTi S P/U S/C", "Toyota", "Hilux")
    assert _same("2.0 S", "HILUX 2.0 VVTi S P/U S/C", "Toyota", "Hilux")
    assert not _same("1.0 TSI", "POLO VIVO 1.0 TSI GT (5DR)", "Volkswagen", "Polo Vivo")
    assert not _same("2.4GD-6 Double Cab", "HILUX 2.4 GD-6 SRX P/U D/C", "Toyota", "Hilux")
    assert _same("2.4GD-6 Auto", "FORTUNER 2.4GD-6 R/B A/T", "Toyota", "Fortuner")       # ours is the engine alone
    assert not ll.same_trim("1.5", "1.5")                                              # no trim word on either side


def test_a_model_number_alone_is_the_trim():
    """Mercedes and BMW name the trim by its number: an E 220d Cabriolet advert is our E 220d CABRIOLET, exactly
    (#1399: both WeBuyCars adverts showed only under All adverts). A bare engine size still never is."""
    assert _same("E 220d Cabriolet", "E 220d CABRIOLET", "Mercedes-Benz", "E Class Cabriolet")
    assert _same("320i", "320i A/T", "BMW", "3 Series")
    assert not _same("E 200 Cabriolet", "E 220d CABRIOLET", "Mercedes-Benz", "E Class Cabriolet")
    assert not _same("320i M Sport", "320i A/T", "BMW", "3 Series")
    assert not ll.same_trim("1.5", "1.5")


def test_the_catalogue_drive_keeps_4x4_and_4x2_apart(monkeypatch):
    """The catalogue's drive (F or R = 4x2, FR = 4x4) is the car's, so an advert stating the other drive is another
    car, even when our derivative doesn't say. Unknown: as before, an unstated drive is labelled, not blocked."""
    assert [ll.catalogue_drive(c) for c in ("F", "R", "FR", "F/R", " fr ", "", None, "X")] == [
        "4x2", "4x2", "4x4", "4x4", "4x4", None, None, None]
    _serve(monkeypatch, [_hilux("2.4GD-6 Double Cab 4x4 Raider", 500000),
                         _hilux("2.4GD-6 Double Cab 4x2 Raider", 400000),
                         _hilux("2.4GD-6 Double Cab Raider", 450000)])
    args = ("autotrader", "Toyota", "Hilux", DM, "HILUX 2.4 GD-6 RAIDER P/U D/C")
    known = asyncio.run(ll.search(*args, drive_code="FR"))
    assert known["car"]["drive"] == "4x4"
    match = {x["price"]: x["match"] for x in known["listings"]}
    assert match == {500000: "exact", 400000: None, 450000: "exact"}
    assert "drive" in next(x for x in known["listings"] if x["price"] == 450000)["unconfirmed"]
    exact = [x for x in known["listings"] if x["match"] == "exact"]
    # The figure says how many of its adverts leave something unstated (#519 review): here both (a generation, and
    # one the drive too).
    assert ll.summarise(exact)["unconfirmed"] == sum(1 for x in exact if x["unconfirmed"]) == 2
    unknown = asyncio.run(ll.search(*args))                                            # no catalogue drive
    assert unknown["car"]["drive"] is None
    assert {x["match"] for x in unknown["listings"]} == {"exact"}


@pytest.mark.skipif(not os.environ.get("DATABASE_URL"), reason="DATABASE_URL not set (the app's config needs it)")
def test_the_route_reads_the_drive_from_the_catalogue(monkeypatch):
    from routes import live_listings as route

    class Rows:
        def __init__(self, rows):
            self.rows = rows

        async def to_list(self, n):
            return self.rows

    seen = []

    class Specs:
        def find(self, query, projection):
            seen.append(query)
            if "mm_code" in query:
                return Rows({"M4X4": [{"drive": "FR"}], "MNONE": [{"drive": "FR"}, {}]}.get(query["mm_code"], []))
            if query["make"]["$regex"] != "^Toyota$":
                return Rows([{"drive": "R"}])                       # another make's car of the same names
            return Rows({("HILUX 2016 ON", "HILUX 2.4 GD-6 RAIDER P/U D/C"): [{"drive": "FR"}, {"drive": "F/R"}],
                         ("HILUX 2016 ON", "HILUX 2.4 GD-6 SR P/U D/C"): [{"drive": "FR"}, {"drive": "R"}],
                         ("HILUX 2016 ON", "MANY ROWS"): [{"drive": "FR"}] * 150 + [{"drive": "R"}]}
                        .get((query["model"], query["derivative"]), []))

    monkeypatch.setattr(route, "db", type("Db", (), {"vehicle_specs": Specs()})())
    car = lambda d, **k: {"make_name": "Toyota", "model_name": "HILUX 2016 ON", "derivative_name": d, **k}  # noqa: E731
    drive = lambda sub: asyncio.run(route._catalogue_drive(sub))  # noqa: E731
    assert drive(car("HILUX 2.4 GD-6 RAIDER P/U D/C")) == "4x4"
    assert seen[-1]["make"] == {"$regex": "^Toyota$", "$options": "i"}       # the submission's make, too (#519 review)
    assert drive(car("HILUX 2.4 GD-6 SR P/U D/C")) is None                   # its rows disagree
    assert drive(car("MANY ROWS")) is None                                   # a disagreeing row past 100 is still read
    assert drive(car("NOT IN THE CATALOGUE")) is None
    assert drive(car("")) is None and drive(None) is None                    # no identity, or no submission
    assert drive(car("ANYTHING", mm_code="M4X4")) == "4x4"                   # the mm_code is the identity when held
    assert drive(car("ANYTHING", mm_code="MNONE")) is None                   # a row without a drive: unknown


def test_a_drive_the_derivative_states_is_never_overridden_by_the_catalogue():
    """#519 review: the catalogue fills an unstated drive; words that state the other drive make it unknown."""
    assert ll.describe("HILUX 2.4 GD-6 RAIDER P/U D/C", "Toyota", "Hilux", drive_code="FR")["drive"] == "4x4"
    assert ll.describe("HILUX 2.4 GD-6 RAIDER 4X4 P/U D/C", "Toyota", "Hilux", drive_code="FR")["drive"] == "4x4"
    assert ll.describe("HILUX 2.4 GD-6 RAIDER 4X2 P/U D/C", "Toyota", "Hilux", drive_code="FR")["drive"] is None
    assert ll.describe("HILUX 2.4 GD-6 RAIDER 4X2 P/U D/C", "Toyota", "Hilux")["drive"] == "4x2"


def test_exact_needs_the_trim_fuel_and_gearbox_and_nothing_stated_that_differs(monkeypatch):
    _serve(monkeypatch, RAIDER)
    # The generation is in the car's model name only ("Hilux Mk 8"), not in its derivative.
    out = asyncio.run(ll.search("autotrader", "Toyota", "Hilux", DM, "2.8 GD-6 Raider 4x4 D/C", car_model="Hilux Mk 8"))
    assert out["car"] == {"trim": "2.8 GD6 Raider", "trim_key": "2.8 gd6 raider", "generation": "Gen 8",
                          "drive": "4x4", "body_type": "Double cab", "load": None, "doors": None, "seats": None,
                          "kw": None}
    by_price = {x["price"]: x for x in out["listings"]}
    # Unstated generation (630000) or drive (640000) no longer stops a match; it is named as unconfirmed.
    assert {p for p, x in by_price.items() if x["match"] == "exact"} == {600000, 630000, 640000, 650000}
    assert by_price[630000]["unconfirmed"] == ["generation"] and by_price[640000]["unconfirmed"] == ["drive"]
    assert by_price[600000]["unconfirmed"] == []
    assert {p for p, x in by_price.items() if x["match"] is None} == {450000, 480000, 400000}  # 4x2, S/C, Gen 7
    assert {p: x["unconfirmed"] for p, x in by_price.items() if x["match"] == "wider"} == {
        610000: ["fuel"], 620000: ["gearbox"]}                                         # fuel or gearbox unstated
    assert all(x["exact"] == (x["match"] == "exact") for x in out["listings"])         # older app builds
    assert out["derivative_summary"]["count"] == 4 and out["wider_summary"]["count"] == 6
    assert [x["match"] for x in out["listings"]][:4] == ["exact"] * 4                  # exact first, then wider


def test_adverts_without_fuel_or_gearbox_stay_wider(monkeypatch):
    _serve(monkeypatch, JIMNY)
    out = asyncio.run(ll.search("autotrader", "Suzuki", "Jimny", C, "1.5 GLX"))
    assert out["car"]["generation"] is None
    by_price = {x["price"]: x for x in out["listings"]}
    assert not any(x["exact"] for x in out["listings"])                               # no fuel or gearbox stated
    assert {p for p, x in by_price.items() if x["match"] == "wider"} == {300000, 320000, 420000}  # GLX, labelled wider
    assert "generation" in by_price[300000]["unconfirmed"] and "fuel" in by_price[300000]["unconfirmed"]
    assert by_price[150000]["generation"] == "Gen 3" and by_price[150000]["match"] is None
    assert by_price[260000]["match"] is None and by_price[240000]["match"] is None    # GL and GA
    assert out["derivative_summary"]["count"] == 0 and out["wider_summary"]["count"] == 3


def test_a_stated_generation_never_matches_an_unstated_one(monkeypatch):
    _serve(monkeypatch, [_ad(2016, "1.3 JX", 150000, 6, "jimny-gen-3"), _ad(2016, "1.3 JX", 170000, 7),
                         _ad(2016, "1.3 JX", 190000, 8, "jimny-gen-4")])
    out = asyncio.run(ll.search("autotrader", "Suzuki", "Jimny", ll.Criteria(2010, 2018), "1.3 JX Mk III"))
    assert out["car"]["generation"] == "Gen 3"                                        # Mk III and Gen 3 are one form
    match = {x["price"]: x["match"] for x in out["listings"]}
    assert match == {150000: "wider", 170000: "wider", 190000: None}                   # Gen 4 is another vehicle
    assert "generation" not in out["listings"][0]["unconfirmed"]                      # the Gen 3 one: confirmed


def test_the_owners_jimny_matches_with_fuel_and_gearbox_stated_and_no_generation(monkeypatch):
    """#518: the same trim, fuel and gearbox, no generation stated anywhere: a match, with the generation named as
    unconfirmed. A GL and a stated Gen 3 still don't match."""
    stated = [ll._listing(year=2021, variant="1.5 GLX", price=310000, mileage=40000, colour="White", location="Durban",
                          url=AT.format("jimny", 11), fuel="Petrol", transmission="Manual", site="autotrader"),
              ll._listing(year=2021, variant="1.5 GL", price=270000, mileage=40000, colour="White", location="Durban",
                          url=AT.format("jimny", 12), fuel="Petrol", transmission="Manual", site="autotrader"),
              ll._listing(year=2018, variant="1.3 JX", price=150000, mileage=40000, colour="White", location="Durban",
                          url=AT.format("jimny-gen-3", 13), fuel="Petrol", transmission="Manual", site="autotrader")]
    _serve(monkeypatch, stated)
    out = asyncio.run(ll.search("autotrader", "Suzuki", "Jimny", ll.Criteria(2018, 2026, "Petrol", "Manual"), "1.5 GLX"))
    by_price = {x["price"]: x for x in out["listings"]}
    assert by_price[310000]["match"] == "exact" and "generation" in by_price[310000]["unconfirmed"]
    assert by_price[270000]["match"] is None and by_price[150000]["match"] is None      # GL; another trim (JX)
    assert out["derivative_summary"]["count"] == 1


def test_a_car_without_a_trim_has_no_comparables(monkeypatch):
    _serve(monkeypatch, JIMNY)
    out = asyncio.run(ll.search("autotrader", "Suzuki", "Jimny", C, ""))
    assert out["car"]["trim_key"] == "" and all(x["match"] is None for x in out["listings"])
    assert out["derivative_summary"]["count"] == 0 and out["wider_summary"]["count"] == 0


def test_comparables_are_the_verified_adverts_of_the_cars_year_with_the_wider_set_apart(monkeypatch):
    calls = _serve(monkeypatch, RAIDER)
    args = ("autotrader", "Toyota", "Hilux", "2.8 GD-6 Raider 4x4 D/C", 2021, DM)
    own = asyncio.run(ll.comparables(*args, car_model="Hilux Mk 8"))
    # #518: unstated generation (630000) and drive (640000) count; fuel or gearbox unstated stay in the wider set.
    assert own["status"] == "ok" and [x["price"] for x in own["listings"]] == [600000, 630000, 640000]
    assert own["summary"]["price"]["min"] == 600000 and own["summary"]["price"]["max"] == 640000
    assert sorted(x["price"] for x in own["wider_listings"]) == [600000, 610000, 620000, 630000, 640000]
    assert own["wider_summary"]["count"] == 5
    near = asyncio.run(ll.comparables(*args, year_window=2, car_model="Hilux Mk 8"))
    assert [x["price"] for x in near["listings"]] == [600000, 630000, 640000, 650000]  # the 2019 only when asked for
    # Without the car's generation, a stated Gen 7 doesn't contradict it: it counts, beside the Gen 8 ones.
    unknown = asyncio.run(ll.comparables(*args))
    assert [x["price"] for x in unknown["listings"]] == [400000, 600000, 630000, 640000]
    assert sorted(x["price"] for x in unknown["wider_listings"]) == [400000, 600000, 610000, 620000, 630000, 640000]
    assert calls == ["Hilux"]                                                          # one site read, then the cache


def test_comparables_never_reads_a_link_only_site(monkeypatch):
    fetched = []

    async def fetch(make, model, c):
        fetched.append(1)
        return [], 0

    async def no_requests(*a, **kw):
        raise AssertionError("a link-only site must never be requested")
    monkeypatch.setitem(ll._FETCH, "carscoza", fetch)
    monkeypatch.setattr(net, "fetch", no_requests)
    out = asyncio.run(ll.comparables("carscoza", "Suzuki", "Jimny", "1.5 GLX", 2021, C))
    assert out["status"] == "link" and out["listings"] == [] and out["summary"]["count"] == 0
    assert out["wider_listings"] == [] and out["search_url"].startswith("https://www.cars.co.za/") and fetched == []


def test_comparables_passes_on_why_a_site_couldnt_be_read(monkeypatch):
    async def down(make, model, c):
        raise ll.SiteUnavailable("the site answered 503")
    monkeypatch.setitem(ll._FETCH, "autotrader", down)
    out = asyncio.run(ll.comparables("autotrader", "Suzuki", "Jimny", "1.5 GLX", 2021, C))
    assert out["status"] == "unavailable" and "refused" in out["message"] and out["listings"] == []
    monkeypatch.setenv("LIVE_LISTINGS_ENABLED", "false")
    assert asyncio.run(ll.comparables("autotrader", "Suzuki", "Jimny", "1.5 GLX", 2021, C))["status"] == "disabled"


def test_an_advert_that_states_our_trim_but_no_engine_size_is_a_close_match():
    """#662: AutoTrader writes a 2019 Polo "2.0 GTI DSG" as "GTI" (16 such adverts, 4 of them 2019, read 8 Dec 2026).
    Our trim words without an engine size are a close match ("wider", `unconfirmed` naming the engine): never exact,
    never in the default figures, but counted and shown as close. Another trim, or an engine word alone, stays out."""
    car = ll.describe("POLO 2.0 GTI DSG (147KW)", "Volkswagen", "Polo", "POLO PLAYA / POLO")
    c = ll.Criteria(2018, 2026, "Petrol", "Automatic")
    ad = lambda variant: ll._listing(year=2019, variant=variant, price=380000, mileage=60000, colour="Red",  # noqa: E731
                                     location="Pretoria", fuel="Petrol", transmission="Automatic", site="autotrader",
                                     url="https://www.autotrader.co.za/car-for-sale/volkswagen/polo/1")
    got = ll.with_trim(ad("GTI"), "Volkswagen", "Polo", car, c)
    assert (got["match"], got["exact"], "engine" in got["unconfirmed"]) == ("wider", False, True)
    assert ll.with_trim(ad("2.0 GTI"), "Volkswagen", "Polo", car, c)["match"] == "exact"  # engine stated: exact
    for other in ("1.0 TSI Comfortline", "Comfortline", "TSI", "1.4 GTI"):
        assert ll.with_trim(ad(other), "Volkswagen", "Polo", car, c)["match"] is None, other


def test_a_stated_fuel_or_gearbox_that_differs_is_never_a_match_and_close_ones_stay_out_of_the_figures(monkeypatch):
    """#663 review: an advert that states another fuel or gearbox is another car (None), close or not; only an unstated
    one is "not stated". Close adverts are never part of the default figures (comparables' `listings` / `summary`)."""
    car = ll.describe("POLO 2.0 GTI DSG (147KW)", "Volkswagen", "Polo", "POLO PLAYA / POLO")
    c = ll.Criteria(2018, 2026, "Petrol", "Automatic")
    ad = lambda variant, fuel="Petrol", box="Automatic", n=1: ll._listing(  # noqa: E731
        year=2019, variant=variant, price=380000, mileage=60000, colour="Red", location="Pretoria", fuel=fuel,
        transmission=box, site="autotrader", url=f"https://www.autotrader.co.za/car-for-sale/volkswagen/polo/{n}")
    m = lambda x: ll.with_trim(x, "Volkswagen", "Polo", car, c)["match"]  # noqa: E731
    assert m(ad("GTI", fuel="Diesel")) is None and m(ad("GTI", box="Manual")) is None
    assert m(ad("2.0 GTI", fuel="Diesel")) is None and m(ad("2.0 GTI", box="Manual")) is None
    assert m(ad("GTI", fuel=None)) == "wider" and m(ad("2.0 GTI", box=None)) == "wider"  # unstated: close
    assert m(ad("1.8 GTI")) is None  # another engine stated: another car

    async def search(*a, **k):
        rows = [ll.with_trim(ad(v, n=i), "Volkswagen", "Polo", car, c) for i, v in enumerate(("2.0 GTI", "GTI", "GTI"))]
        return {"status": "ok", "listings": rows, "search_url": "", "fetched_at": "", "total_on_site": 3}
    monkeypatch.setattr(ll, "search", search)
    got = asyncio.run(ll.comparables("autotrader", "Volkswagen", "Polo", "POLO 2.0 GTI DSG (147KW)", 2019, c))
    assert [x["match"] for x in got["listings"]] == ["exact"] and got["summary"]["count"] == 1  # the figures
    assert sorted(x["match"] for x in got["wider_listings"]) == ["exact", "wider", "wider"]     # the widened view
