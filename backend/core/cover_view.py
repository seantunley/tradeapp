"""What a cover agent from another dealership may see of a submission (tenancy, PR #79 reviews).

Client decision SD-7 (1 December 2026): cover agents see who submitted the car (name, dealership, profile photo)
and the paid vehicle data (vehicle reports, TransUnion values, AI analysis, reconditioning lines). They never see
TradeAPP's price, the owner's offer, deal or stock data, contact details, user ids, who ordered or paid
for a report, or other agents' covers. The AI's trade price estimate and margin are hidden until the client
confirms under SD-7 (they could be read as TradeAPP's offer).

Typed projections, default deny. Every field a cover agent receives is named below with its type: a number in a
sensible range (never a bool), a value from a fixed list, a date, a bool, a short code (VIN, engine number, M&M
code, option code), a short one-line label, or an image. Each vendor payload has its own projection, written from
the code that produces it (services/*_client.py, landrover_osh.py, porsche_vin.py, ferrari_vin.py,
routes/kredo_vin_history.py) and the screens that show it (ReportResultBody, MarketAnalysisCard, TyreEstimateCard,
VehicleInsightsCard). Anything not named, at any depth, is dropped; so is a named value of the wrong type or out
of range, which is how an account or ID number under a known key is refused. Report types without a projection
(the retired mock reports) show no result data.

Free text is refused unless classified here:
  * Dealer-typed fields are shown only as the app's fixed choices (service history, paint quality, windscreen,
    accident types, reconditioning categories, extras fitted, marked panels); anything else typed into them is
    dropped. Two short one-line labels are typed: a reconditioning line's area and other extras (#211, #631).
  * Narrative is allowed only from TradeAPP's own AI write-ups (market analysis, tyre estimate, vehicle insights),
    stamped with a verified prompt version (VERIFIED_PROMPTS; any other, or none, shows only its typed numbers),
    whose prompts
    carry vehicle data only: make, model, derivative, year, mileage, ratings, the app's fixed
    choices, reconditioning amounts, TransUnion values and report counts; never the owner's offer, TradeAPP's
    price, deal data or contact details (tests_docstore/test_tenancy.py checks the market-analysis prompt). The
    model's unparsed `raw` reply is not narrative and is dropped.
  * Vendor labels keyed on the VIN (option descriptions, JLR service lines and alerts, VIN decoder notes) are
    short one-line labels, since the owning dealer cannot write to them. Repairer job numbers, repairer addresses,
    insurance claim references and vendor account data are dropped.
All allowed text is length-capped and also passes `redact_contacts`, which hides e-mail addresses and long digit runs:
defence in depth, not the boundary.

Images: an inline data:image/{jpeg,png,webp} photo up to 3 MB and 25 megapixels (checked before decoding), re-encoded so no
camera metadata (EXIF, GPS) survives, and dropped if the result is over 3 MB. A link is never passed on: the old
Cloudinary pass-through went with #148 (the owner confirmed Cloudinary holds no files, 16 December 2026). The six
known photo slots, five photos per reconditioning line. Raw upstream error text is never passed on."""
from __future__ import annotations

import base64
import io
import re
from anyio import CapacityLimiter, to_thread
from anyio.lowlevel import RunVar
from typing import Any, Callable, Optional

from core.report_catalog import NOT_SAVED
from models.submission import EXTRAS, EXTRAS_OTHER_MAX, MICRONS_MAX, OTHER_MAX, PANEL_STATES, PANELS, TREAD_MAX

BODY_TYPES = ("Hatchback", "Sedan", "SUV", "Bakkie")  # models/submission.py
PROVINCES = ("Eastern Cape", "Free State", "Gauteng", "KwaZulu-Natal", "Limpopo", "Mpumalanga", "Northern Cape",
             "North West", "Western Cape")  # models/registration.py
PHOTO_SLOTS = ("front_quarter", "front", "driver_side", "passenger_side", "rear", "interior")
# The app's fixed choices (models/submission.py, mobile/src/features/submit/options.ts).
ACCIDENT_TYPES = ("Cosmetic", "Structural", "Mechanical", "Glass", "Electrical / Functional")
RECON_CATEGORIES = ("Bodywork", "Interior / Trim", "Mechanical", "Rims", "Tyres", "Valet", "Windscreen")
SERVICE_HISTORY = ("Full Service History with Agents", "Full Service History with Agents & Non-Agents",
                   "Partial Service History", "No Service History")
DAMAGE_LOCATIONS = ("front", "front-left", "front-right", "rear", "rear-left", "rear-right", "side-left",
                    "side-right", "roof", "underbody", "interior", "mechanical")  # routes/kredo_vin_history.py

# Contact details and identifiers inside allowed text (defence in depth).
_EMAIL = re.compile(r"[\w.+-]+@[\w-]+(\.[\w-]+)+")
_DIGITS = re.compile(r"\+?\d[\d\s().-]{7,}\d")  # phone numbers, ID numbers, bank and VAT numbers: 9+ digits


def redact_contacts(v: str) -> str:
    """Hide email addresses and long digit runs in cover text and printed inspection descriptions."""
    def digits(m: re.Match) -> str:
        return "[hidden]" if sum(c.isdigit() for c in m.group(0)) >= 9 else m.group(0)
    return _DIGITS.sub(digits, _EMAIL.sub("[hidden]", v))


Field = Callable[[Any], Any]


def _num(lo: float, hi: float) -> Field:
    return lambda v: v if isinstance(v, (int, float)) and not isinstance(v, bool) and lo <= v <= hi else None


def _enum(*values: str) -> Field:
    return lambda v: v if isinstance(v, str) and v in values else None


def _bool(v: Any) -> Optional[bool]:
    return v if isinstance(v, bool) else None


def _code(n: int) -> Field:  # VIN, engine number, M&M code, option code, reference
    pattern = re.compile(r"[A-Za-z0-9][A-Za-z0-9 ./_-]{0,%d}" % (n - 1))
    return lambda v: v.strip() if isinstance(v, str) and pattern.fullmatch(v.strip()) else None


def _label(n: int) -> Field:  # a short one-line label; longer text is not a label and is dropped, not cut
    return lambda v: redact_contacts(v.strip()) if isinstance(v, str) and 0 < len(v.strip()) <= n and "\n" not in v else None


def _narrative(n: int) -> Field:  # TradeAPP's own AI write-up from a vehicle-only prompt (module docstring)
    return lambda v: redact_contacts(v.strip()[:n]) if isinstance(v, str) and v.strip() else None


_DATE = re.compile(r"\d{4}-\d{2}-\d{2}([T ][\d:.]+)?(Z|[+-]\d{2}:?\d{2})?|\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}"
                   r"|\d{1,2}[ -][A-Za-z]{3,9}[ -]\d{4}")
_DISTANCE = re.compile(r"\d[\d ,.]{0,10}( ?(km|mi|miles))?", re.I)


def _date(v: Any) -> Optional[str]:
    return v.strip() if isinstance(v, str) and _DATE.fullmatch(v.strip()) else None


def _distance(v: Any) -> Any:  # an odometer reading, as a number or "45 000 km"
    if isinstance(v, str):
        return v.strip() if _DISTANCE.fullmatch(v.strip()) else None
    return _num(0, 3_000_000)(v)


def _obj(**spec: Field) -> Field:
    """A dict with only these keys, each through its own type; unknown keys and wrong types are dropped."""
    def pick(v: Any) -> Optional[dict]:
        if not isinstance(v, dict):
            return None
        out = {k: f(v[k]) for k, f in spec.items() if k in v}
        return {k: x for k, x in out.items() if x is not None}
    return pick


def _list(f: Field, cap: int) -> Field:  # entries with nothing allowed in them are dropped
    return lambda v: [x for x in map(f, v[:cap]) if x is not None and x != {}] if isinstance(v, list) else None


# Images ------------------------------------------------------------------------------------------------------
_DATA_IMAGE = re.compile(r"data:image/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)")


def _image(v: Any) -> Optional[str]:
    if not isinstance(v, str) or len(v) > 3_000_000:
        return None
    return _data_image(v) if v.startswith("data:") else None  # links are never passed on (#148)


MAX_INLINE_PIXELS = 25_000_000   # a 3 MB photo that declares more is a decompression bomb, not a photo
MAX_INLINE_BYTES = 3_000_000     # the re-encoded photo is no bigger than the stored one may be


def _data_image(v: str) -> Optional[str]:
    """A photo stored inline (core.storage keeps files in the database for now), re-encoded without metadata.
    Image.open reads only the header, so the declared size is refused before any pixel is decoded; only the
    first frame is written, and an output over MAX_INLINE_BYTES is dropped."""
    from PIL import Image
    m = _DATA_IMAGE.fullmatch(v)
    if not m:
        return None
    # ponytail: re-encoded on every read; private R2 storage (SEC-04) replaces this when reads get slow.
    try:
        with Image.open(io.BytesIO(base64.b64decode(m.group(2)))) as im:
            if (im.format or "").lower() != m.group(1) or im.width * im.height > MAX_INLINE_PIXELS:
                return None
            out = io.BytesIO()
            im.save(out, format=im.format)  # Pillow writes no EXIF, XMP or text chunks unless asked to
    except Exception as e:
        # The photo is left out of what the cover agent sees. Said once an hour per failure kind (#289): the
        # function has no record id, so the line names the cause, not the car.
        import logging
        from core.util import warn_once
        warn_once(logging.getLogger(__name__), f"cover_view.photo:{type(e).__name__}",
                  "A vehicle photo could not be decoded (%s) and was left out of a cover view", type(e).__name__)
        return None
    if out.tell() > MAX_INLINE_BYTES:
        return None
    return f"data:image/{m.group(1)};base64,{base64.b64encode(out.getvalue()).decode('ascii')}"


def photos(v: Any) -> Optional[dict]:  # the six known slots
    if not isinstance(v, dict):
        return None
    return {k: img for k in PHOTO_SLOTS if (img := _image(v.get(k)))}


# Vendor reports (report_orders.result_data, and the copies mirrored onto the submission) ----------------------
_ZAR = _num(0, 100_000_000)
_KM = _num(0, 3_000_000)
_YEAR = _num(1900, 2100)
_COUNT = _num(0, 10_000)
_VIN = _code(20)
_OK = _enum("ok")

_OPTIONS = _obj(  # bmw_options (bimmervin_client), mb_options (mbtools_client), outvin_spec (outvin_client)
    status=_OK, provider=_label(20), source=_label(40), vin=_VIN, make=_label(40), model=_label(120),
    series=_code(20), type_key=_code(20), generation=_label(40), body=_label(30), body_type=_label(30),
    production_date=_date, build_date=_date, report_date=_date, year=_YEAR, engine_code=_code(20),
    displacement=_code(10), power_kw=_num(0, 2000), fuel_type=_label(30), fuel=_label(30), transmission=_label(40),
    drive_type=_label(20), colour=_label(80), interior=_label(120), colour_code=_code(10), fabric_code=_code(10),
    is_facelift=_bool, headunit=_obj(generation=_label(30), is_high=_bool, navi_region=_label(60)),
    options=_list(_obj(code=_code(16), kind=_enum("SA", "E", "HO", "OPT"), description=_label(160)), 500),
    options_total=_COUNT, options_with_desc=_COUNT,
    option_counts=_obj(sa=_COUNT, e=_COUNT, ho=_COUNT, described=_COUNT, unknown=_COUNT),
)
_OSH = _obj(  # landrover_osh (services/landrover_osh.py): no job numbers, no repairer address
    status=_OK, vin=_VIN, source=_label(40), captured_at=_date, alert_count=_COUNT,
    vehicle=_obj(vin=_VIN, model_name=_label(80), model_year=_code(10), engine=_label(80), colour=_label(60),
                 warranty_start_date=_date, registration_country=_label(40)),
    last_service=_obj(type=_label(80), distance=_distance, date=_date, repairer_name=_label(80),
                      repairer_type=_label(40), service_items=_list(_label(160), 50)),
    services=_list(_obj(repairer=_label(80), job_date=_date, odometer=_distance, details=_label(300)), 200),
    alerts=_list(_label(300), 30),
)
_CLAIMS = _obj(  # kredo_vin_history (routes/kredo_vin_history.py): no claim reference
    vin=_VIN, claim_count=_COUNT, last_claim_date=_date,
    claims=_list(_obj(accident_date=_date, creation_date=_date, first_registration=_date, country=_label(40),
                      manufacturer=_label(40), model=_label(80), mileage_at_claim=_distance,
                      damage_locations=_list(_enum(*DAMAGE_LOCATIONS), 12), glass_damage=_bool), 100),
)
_POSITIONS = _obj(**{k: _code(6) for k in [str(i) for i in range(1, 13)] + ["13-17", "12-17"]})
_VIN_DECODE = _obj(  # porsche_vin, ferrari_vin: decoded from the VIN alone, notes are TradeAPP's own text
    status=_OK, vin=_VIN, manufacturer=_enum("Porsche", "Ferrari"), country=_label(40), vehicle_class=_label(40),
    market=_label(60), market_code=_code(4), model_code=_code(10), model=_label(80), generation=_label(60),
    era=_label(60), model_year=_YEAR, model_year_ambiguous=_bool, factory=_label(60), factory_code=_code(4),
    plant=_label(60), plant_code=_code(4), wmi=_code(4), layout=_label(40), engine_code=_code(10),
    safety_code=_code(10), serial=_code(8), check_digit=_code(2), check_digit_computed=_code(2),
    check_digit_valid=_bool, positions=_POSITIONS, warnings=_list(_label(300), 10), disclaimer=_label(600),
)
_RESULT_DATA = {"bmw_options": _OPTIONS, "mb_options": _OPTIONS, "outvin_spec": _OPTIONS, "landrover_osh": _OSH,
                "kredo_vin_history": _CLAIMS, "porsche_vin": _VIN_DECODE, "ferrari_vin": _VIN_DECODE}

# TradeAPP's AI write-ups (routes/submission_ai.py) ----------------------------------------------------------
_CONFIDENCE = _enum("low", "medium", "high")
_RANGE = _obj(low=_ZAR, high=_ZAR, typical=_ZAR)


# Provenance, not dates: routes/submission_ai.py stamps each write-up with the version of the prompt that produced
# it. Narrative reaches a cover agent only from a version listed here, whose prompt was checked to carry vehicle
# data only (dealer answers only as the app's fixed choices; tests_docstore/test_tenancy.py). A write-up without a
# stamp (generated before 183e077, imported, or from an older worker) or with any other stamp shows only its typed
# numbers, however recent its date; regenerating it stamps it and brings its narrative back. A prompt change that
# could let other text in gets a new version, added here only once checked.
# vehicle-only-2 (#108): the same prompt text as -1; the calls name their purpose and caller and record the provider
# and model that answered. Rechecked: vehicle data only (no seller name, contact or ID; test_ai_hardening).
# vehicle-only-3 (#108 round 2): the same prompt text again; what leaves is masked first (llm_compat.minimise:
# e-mails, phone and ID numbers, the VIN serial), answers are held to strict formats, results saved under a lock.
# vehicle-only-4 (#108 round 3): the system message and earlier replies are masked too, answers are cut to each
# feature's exact schema (services/ai_schemas), and results are saved only for the same session and vehicle.
# vehicle-only-5 (#108 round 4): same prompt text; results carry the fingerprint of the submission they were
# built from (saved and reused only while it matches), and each feature's required fields are enforced.
# vehicle-only-6 (#108 round 5): the fingerprint includes the delivered and OEM reports the prompts read.
# vehicle-only-7 (#537): the tyre estimate's and recall check's prompts read the car only through _prompt_inputs
# (make, model, derivative, year, and tyre condition or mileage), and their results are fingerprinted on those fields.
# vehicle-only-8 (#122): the market analysis says it is an estimate and never claims to have seen adverts; it gets
# the TransUnion values and the verified adverts for the car's trim (±3 years) on AutoTrader and WeBuyCars (figures
# only: counts, prices, mileages, site and time). Its adverts summary, advertised range, disclaimer and (without any
# price evidence) confidence are the server's, from the evidence stored with it; sentences about adverts or sources
# are removed from its narrative.
AI_PROMPT_VERSION = "vehicle-only-9"
VERIFIED_PROMPTS = frozenset({"vehicle-only-1", "vehicle-only-2", "vehicle-only-3", "vehicle-only-4", "vehicle-only-5",
                              "vehicle-only-6", "vehicle-only-7", "vehicle-only-8", AI_PROMPT_VERSION})
# The code that builds those prompts, as checked for AI_PROMPT_VERSION (a hash of its source; tests_docstore/
# test_tenancy.py recomputes it). Any change to it fails that test until the prompt is checked again, given a new
# version (added to VERIFIED_PROMPTS) and this hash updated, so a stamp always names the prompt that produced it.
# d139231a799e83c8: the market context no longer names its data source (#368, owner 5 December 2026); it carries
# the same vehicle data, so vehicle-only-6 still describes it.
# 7d91c5ec9ff7abfa: #379 rewords only the error messages inside these functions (no AI wording for dealers); the
# prompts and the vehicle data they carry are unchanged, so vehicle-only-6 still describes them.
# 82b364f9c21e38ee: vehicle-only-7 (#537); the hash now also covers _prompt_inputs and the _PROMPT_INPUTS lists.
# 4e1d8c79abd5b449: vehicle-only-8 (#122, #371) on main's vehicle-only-7 (#537): the market estimate's honest prompt,
# its field list in _PROMPT_INPUTS, and its advert lines (live_listings_lines, now in the hash too).
# 10f744c9cb1325ca: #634 puts the tyre estimate and vehicle insights behind one claim per car and result
# (_one_at_a_time); their prompts are now built in _tyre_estimate / _vehicle_insights, which the hash now covers too.
# Checked: those add only the ownership report job's guard (who may act, read again) and its save fence; the prompts
# and the vehicle data they carry are unchanged, so vehicle-only-8 still describes them.
# f4afbc9056c3308d: vehicle-only-9 (#671/#672): the market context's two read times are written in SAST
# (_market_analysis_context's TransUnion "looked up" date via core.sast.sast_date; live_listings_lines' read time via
# _read_at). Checked against main: those two lines and an import only; no field added or removed, vehicle data only.
# 4248d8b4528d36f3: #1479 adds one line to the tyre_estimate and vehicle_insights routes, a permission check
# (_not_for_free) that runs before anything is read. Checked against main: no prompt text, field or vehicle data
# changed, so vehicle-only-9 still describes them.
# dc9c53b88cbceffd: #1499 puts the market estimate behind the same claim; its prompt is now built in _market_analysis,
# which the hash now covers too. Checked against main: only the function's name, its docstring and the claim changed, no
# prompt text, field or vehicle data, so vehicle-only-9 still describes it.
# 57ae7df5a5773e16: #1613 writes "Not answered" on the factory warranty line of a car nobody answered it for, where it said
# "Expired / None". Checked against main: that line's value only, from the app's fixed words; no field added, vehicle data
# only, so vehicle-only-9 still describes it. A new version would only have stored estimates bought again.
AI_PROMPT_SOURCE = "57ae7df5a5773e16"
# Market estimates made before vehicle-only-8 (including main's vehicle-only-7, whose market prompt still said it had
# searched AutoTrader) may describe adverts nobody read (#122): they are never reused or shown as an estimate
# (routes/submission_ai.py current_ai_results says they are out of date until the dealer refreshes).
MARKET_ESTIMATE_PROMPTS = frozenset({"vehicle-only-8", "vehicle-only-9"})  # -9: the same estimate prompt, SAST times
# Imported write-ups lose their stamp (scripts/import_mongo_export.py): only this server's generation stamps them.


def _verified(v: Any) -> bool:
    return isinstance(v, dict) and isinstance(v.get("prompt_version"), str) and v["prompt_version"] in VERIFIED_PROMPTS


def _ai(key: str, numeric: tuple[str, ...], **result: Field) -> Field:
    """`numeric`: the typed number fields kept for a write-up whose prompt is not verified."""
    # inputs_unverified (made before input fingerprints) and insights' verified flag are kept so the cover agent
    # sees the same warnings; the fingerprint itself and the provider are not.
    full = _obj(generated_at=_date, model=_label(20), inputs_unverified=_bool,
                **{key: _obj(confidence=_CONFIDENCE, disclaimer=_narrative(400), **result)})
    legacy = _obj(generated_at=_date, model=_label(20), inputs_unverified=_bool,
                  **{key: _obj(confidence=_CONFIDENCE, **{k: result[k] for k in numeric})})
    return lambda v: (full if _verified(v) else legacy)(v)


# The AI's trade price estimate and margin are hidden until the client confirms under SD-7: TradeAPP's price is
# confidential, and an AI "trade price" (retail less 15 %) could be read as TradeAPP's offer.
_MARKET_ESTIMATE = _ai("analysis", ("estimated_market_range_zar", "retail_price_estimate_zar", "recon_impact_zar"),
                       estimated_market_range_zar=_RANGE, retail_price_estimate_zar=_ZAR, recon_impact_zar=_ZAR,
                       year_positioning=_narrative(600), mileage_positioning=_narrative(600),
                       listings_summary=_narrative(800), key_factors=_list(_narrative(300), 10))


def _MARKET_ANALYSIS(v: Any) -> Optional[dict]:
    """A market estimate reaches a cover agent only when made by a current estimate prompt (MARKET_ESTIMATE_PROMPTS);
    an older one, or one with no or an unknown stamp, may describe adverts nobody read (#122), so neither its figures
    nor its text are shown, only that it is out of date. Checked here, whatever the caller did first (#371 review)."""
    if not isinstance(v, dict):
        return None
    stamp = v.get("prompt_version")
    return _MARKET_ESTIMATE(v) if isinstance(stamp, str) and stamp in MARKET_ESTIMATE_PROMPTS else {"outdated": True}
_TYRE_ESTIMATE = _ai("estimate", ("per_tyre_range_zar", "set_of_four_zar", "fitment_and_balance_zar",
                                  "total_replacement_estimate_zar"),
                     tyre_spec=_label(40), per_tyre_range_zar=_RANGE, set_of_four_zar=_RANGE,
                     fitment_and_balance_zar=_ZAR, total_replacement_estimate_zar=_ZAR,
                     recommended_brands=_list(_label(40), 6), notes=_narrative(400))
_VEHICLE_INSIGHTS = _ai("insights", (),
                        recalls=_list(_obj(title=_label(120), summary=_narrative(400),
                                           severity=_CONFIDENCE, year_range=_label(20)), 20),
                        common_issues=_list(_obj(title=_label(120), summary=_narrative(400),
                                                 typical_cost_zar=_label(40)), 20),
                        buying_checklist=_list(_narrative(200), 20), verified=_bool)

# The submission ---------------------------------------------------------------------------------------------
_REPORT_STATUS = _obj(status=_label(20), vin=_VIN, ordered_at=_date, completed_at=_date)  # not who ordered or paid


def _reports(v: Any) -> Optional[dict]:  # {report type: status}
    if not isinstance(v, dict):
        return None
    return {k: _REPORT_STATUS(r) for k, r in v.items() if isinstance(k, str) and re.fullmatch(r"[a-z_]{1,40}", k)
            and isinstance(r, dict)}


_RATING = _num(0, 10)
_PLAN = _enum("active", "expired")
_SUBMISSION_SPEC = dict(
    # the vehicle
    id=_code(64), reference=_code(30), status=_label(20), bucket=_label(20), created_at=_date, submitted_at=_date,
    seeking_cover=_bool, year=_YEAR, year_of_production=_YEAR, year_registered=_YEAR, make=_label(80),
    make_name=_label(80), model=_label(120), model_name=_label(120), derivative=_label(160),
    derivative_name=_label(160), mm_code=_code(20), vin=_VIN, engine_number=_code(30), colour=_label(40),
    mileage=_KM, fuel_type=_label(30), transmission=_label(30), rim_size=_num(10, 30), condition=_RATING,
    cosmetic_condition=_RATING, exterior_condition=_RATING, interior_condition=_RATING,
    mechanical_condition=_RATING, history_condition=_RATING, tyre_condition=_RATING,
    windscreen_condition=_enum("Perfect", "Chip Repairs", "Needs Replacement", "Chip", "Crack"),
    paint_evidence=_bool, paint_quality=_enum("Excellent", "Fair", "Poor"), accident_damage=_bool,
    accident_damage_types=_list(_enum(*ACCIDENT_TYPES), len(ACCIDENT_TYPES)), factory_warranty=_bool,
    factory_warranty_status=_PLAN, maintenance_plan_status=_PLAN, service_plan_status=_PLAN,
    service_history=_enum(*SERVICE_HISTORY), last_service_date=_date, last_service_mileage=_KM,
    service_record=_obj(interval_km=_KM, first_km=_KM, done=_list(_KM, 200)),  # the services in its book (#1569)
    registered_after_discontinued=_bool, manual_entry=_bool,
    # loaded as "Vehicle unseen": the app shows only "Subject to View" for condition and recon (#1330)
    unseen=_bool,
    variant_manufacture_range=_obj(min=_YEAR, max=_YEAR), photos=photos,
    reconditioning_items=_list(_obj(body_panel=_enum(*PANELS), category=_enum(*RECON_CATEGORIES), label=_enum(*RECON_CATEGORIES), area=_label(60),
                                    amount_zar=_ZAR, photo=_image, photos=_list(_image, 5)), 30 + len(PANELS)),
    reconditioning_total_zar=_ZAR,
    # Give cover (#211): body type and the dealership's province are fixed choices; when the car stops taking covers
    body_type=_enum(*BODY_TYPES), dealership_province=_enum(*PROVINCES), open_until=_date,
    overall_condition=_enum("Excellent", "Very good", "Good", "Fair"),
    # Submit's Extras fitted and Body panels (#631): the app's fixed choices, and other extras as one short line
    # (typed, like a recon line's area)
    extras_fitted=_list(_enum(*EXTRAS), len(EXTRAS)), extras_other=_label(EXTRAS_OTHER_MAX),
    marked_panels=_list(_obj(panel=_enum(*PANELS), state=_enum(*PANEL_STATES), microns=_num(1, MICRONS_MAX),
                             recon_zar=_num(1, 10_000_000), other=_label(OTHER_MAX), tread_mm=_num(0, TREAD_MAX),
                             additional_states=_list(_enum(*PANEL_STATES), len(PANEL_STATES) - 1)),
                        len(PANELS)),
    # who submitted it (SD-7)
    company_name=_label(80), dealer_first_name=_label(60), dealer_name=_label(80), submitted_by_name=_label(80),
    submitted_by_job_title=_label(60), submitter_profile_pic=_image, submitter_cover_photo=_image,
    # paid vehicle data (SD-7); no raw upstream error text
    market_values=_obj(status=_label(20), source=_label(40), fetched_at=_date, mm_code=_code(20),
                       resolved_make=_label(80), resolved_model=_label(120), resolved_derivative=_label(160),
                       resolved_year=lambda v: _YEAR(int(v)) if isinstance(v, str) and v.isdigit() else _YEAR(v),
                       new_list_price_zar=_ZAR, retail_price_zar=_ZAR, trade_price_zar=_ZAR, market_price_zar=_ZAR,
                       adjusted_retail_zar=_ZAR, input_mileage=_KM, input_condition=_label(20),
                       unresolvable=_bool),
    tu_values_fetched_at=_date, tu_values_list_price=_ZAR, tu_values_mm_code=_code(20), tu_values_retail=_ZAR,
    tu_values_trade=_ZAR, tu_values_result_code=_code(20), tu_values_result_description=_label(120),
    tu_values_last_attempt_at=_date,  # when TransUnion last answered, priced or not (#553)
    # estimated trade and retail when TransUnion has none, shown as an estimate (#704, core.value_estimate)
    value_estimate=_obj(trade=_ZAR, retail=_ZAR, mm_code=_code(20), year=_YEAR, mileage=_KM, at=_date, answered=_bool),
    reports=_reports,
    market_analysis=_MARKET_ANALYSIS, market_analysis_at=_date, tyre_estimate=_TYRE_ESTIMATE, tyre_estimate_at=_date,
    vehicle_insights=_VEHICLE_INSIGHTS, vehicle_insights_at=_date, landrover_osh=_OSH, outvin_spec=_OPTIONS,
)
_SUBMISSION = _obj(**_SUBMISSION_SPEC)
# Database inputs, never a response allowlist. The cleaners below still run on every read.
COVER_INPUTS = (*_SUBMISSION_SPEC, "tu_values_attempt", "report_orders")
_ORDER_SPEC = dict(id=_code(64), type=_code(40), name=_label(80), vin=_VIN, status=_label(20), ordered_at=_date,
                   delivered_at=_date, mocked=_bool)
_REPORT_ORDER = _obj(**_ORDER_SPEC)
COVER_ORDER_FIELDS = {"_id": 0, **dict.fromkeys((*_ORDER_SPEC, "ordered_by", "result_data"), 1)}

# The ownership report as a dealer's own app reads it (#390 review): its state, dates, a plain error and the owner
# history peek (VinLinkedReportsCard, OwnerTimelineModal, useVehicleData, the VIN reports screens). Never the vendor's
# PDF (pdf_b64), its callback (callback_payload), links, acknowledgement or download error: the dealer gets the
# report only as TradeAPP's own PDF. Admins see the stored record as it is.
# A stored error can hold a vendor's own words: a dealer gets one fixed message, admins the stored text (#404 review).
REPORT_FAILED = "This report couldn't be completed. Please try again, or contact TradeApp if it keeps failing."
_failed = lambda v: REPORT_FAILED if v else None  # noqa: E731


def _owner_name(v: Any) -> Optional[str]:
    """An owner's name as the timeline shows it: the report's cleaner for a person's section, so no identifier rides
    along in the summary (#404 review)."""
    from services.cartrust_ownership import person_text
    s = _label(120)(v)
    return (person_text(s) or None) if s else None


_OWNER_EVENT = _obj(name=_owner_name, kind=_enum("current", "previous"), role=_enum("owner", "title_holder"),
                    date_iso=_date)
_OWNERSHIP_REPORT = _obj(status=_label(20), ordered_at=_date, completed_at=_date, failed_at=_date,
                         last_callback_at=_date, error=_failed,
                         ownership_status=_enum("populated", "no_record", "not_included", "pending", "unknown"),
                         # complete False: the source was read in part, so the count is "at least" (#473 re-review)
                         ownership_summary=_obj(count=_COUNT, last_change=_date, timeline=_list(_OWNER_EVENT, 100),
                                                complete=_bool))
_VIN_ORDER = _obj(id=_code(64), make=_label(80), vin=_VIN, report_type=_code(40), report_label=_label(80),
                  status=_label(20), ordered_at=_date, completed_at=_date, error=_failed, request_id=_code(128))

def ownership_report_view(report: Any) -> Optional[dict]:
    """A submission's ownership report (reports.kredo_cartrust) or a VIN order's result as a dealer may see it: the
    allowlist above (owners' names, initials, dates and status; never an identifier, contact detail or link). The owner
    history is stored sealed (#466) and opened here."""
    if not isinstance(report, dict):
        return None
    from services.cartrust_ownership import history_arriving, submission_report_arriving, ownership_progress
    from services.cartrust_store import open_summary
    args = (report.get("status"), report.get("ordered_at"), report.get("ownership_status"))
    hold = report.get("hold")
    if submission_report_arriving(*args, hold=hold):
        return {**_OWNERSHIP_REPORT({"status": "pending", "ordered_at": report.get("ordered_at")}), **ownership_progress(report)}
    view = {**report, "ownership_summary": open_summary(report.get("ownership_summary"))}
    from core.trust_sections import finance_withheld, ownership_withheld
    events = [e for e in (view["ownership_summary"] or {}).get("timeline") or [] if isinstance(e, dict)]
    if ownership_withheld(report):  # bought as finance history alone (#1479): the title holders, never the owners
        view["ownership_summary"] = {"timeline": [e for e in events if e.get("role") == "title_holder"]}
    elif events and finance_withheld(report):  # the ownership report alone: the owners, never the title holders
        view["ownership_summary"] = {**view["ownership_summary"],
                                     "timeline": [e for e in events if e.get("role") != "title_holder"]}
    if report.get("status") == "completed" and history_arriving(*args, hold=hold):
        view["ownership_status"] = "pending"
    return {**_OWNERSHIP_REPORT(view), **ownership_progress(report)}


# The Service History report (#431): each part's title and its sections of label and value rows. Never the
# vendor's PDF links (pdf_download_url), its reference numbers (client_guid, reference_number) or its error text.
SH_MAX_SECTIONS = 50
SH_MAX_ROWS = 2_000  # rows in all parts together; past it the view says it was shortened
_SH_PRIVATE = re.compile(r"customer|owner|driver", re.I)  # a person's details have no place in a service history


def service_history_view(result: Any) -> Optional[dict]:
    """A Service History result as a dealer may see it (#435 review). Every title, label and value goes through the
    ownership report's cleaner (links and vendor names removed, identifiers and contact details hidden; a VIN,
    mileage and dates kept, cut at its cell limit). A row labelled with a person's or contact details shows its value
    hidden; a row of only branding is dropped. ``shortened`` is set when anything was cut or left out."""
    from services.cartrust_ownership import _PRIVATE_FIELD, HIDDEN, cell, has_fact
    if not isinstance(result, dict):
        return None
    notes: set = set()
    left = SH_MAX_ROWS
    parts = result.get("reports") if isinstance(result.get("reports"), dict) else {}
    reports = {}
    for name in ("history", "vehicle"):
        part = parts.get(name)
        if not isinstance(part, dict):
            continue
        raw_sections = part.get("sections") if isinstance(part.get("sections"), list) else []
        if len(raw_sections) > SH_MAX_SECTIONS:
            notes.add("cut")
        sections = []
        for sec in raw_sections[:SH_MAX_SECTIONS]:
            raw_rows = sec.get("rows") if isinstance(sec, dict) and isinstance(sec.get("rows"), list) else None
            if raw_rows is None:
                notes.add("malformed")
                continue
            rows = []
            for r in raw_rows:
                if left <= 0:
                    notes.add("cut")
                    break
                if not isinstance(r, dict):
                    notes.add("malformed")
                    continue
                label, value = cell(r.get("label"), notes), cell(r.get("value"), notes)
                if value and (_PRIVATE_FIELD.search(label) or _SH_PRIVATE.search(label)):
                    value = HIDDEN
                if has_fact(f"{label} {value}"):
                    rows.append({"label": label, "value": value})
                    left -= 1
            if rows:
                sections.append({"title": cell(sec.get("title"), notes), "rows": rows})
        if sections:
            reports[name] = {"title": cell(part.get("title"), notes), "sections": sections}
    out: dict = {"vin": _VIN(result.get("vin")), "reports": reports}
    if notes:
        out["shortened"] = True
    # A part the source reported an error for, and that showed nothing: named only ("history", "vehicle"), never with
    # the source's own error text, so the dealer is told it couldn't be retrieved rather than that it is empty.
    errors = result.get("errors") if isinstance(result.get("errors"), dict) else {}
    unavailable = [p for p in ("history", "vehicle") if p in errors and p not in reports]
    if unavailable:
        out["unavailable"] = unavailable
    return out


def _spec_view(result: Any) -> Optional[dict]:
    """An OEM spec decode for a dealer (#623 review): the car's factory details and the option count only. Never who
    supplied it (provider, source), the option list (it is in TradeAPP's PDF), the raw record or request counts."""
    out = _OPTIONS(result)
    if out is None:
        return None
    for k in ("provider", "source", "options", "option_counts", "headunit", "status", "vin"):
        out.pop(k, None)
    return out


# Every report type a dealer may order has an allowlisted result (#623 review); a type not listed here gets none.
_RESULT_VIEWS = {"kredo_cartrust": ownership_report_view, "kredo_service_history": service_history_view,
                 "vin_history": _CLAIMS, "outvin": _spec_view, "porsche_vin": _VIN_DECODE, "ferrari_vin": _VIN_DECODE}


# Why a VIN report failed, as a dealer reads it (#509). The stored reason picks the message; a supplier's own words
# never reach a dealer (admins see the stored error). Each says what happened, that nothing was charged, and what next.
FAILED_BECAUSE = {
    "not_covered": "{label} isn't available for {make}. Nothing was charged.",
    "no_records": "No {label} records were found for this VIN. Nothing was charged.",
    "invalid": "{label} couldn't be ordered with these details. Nothing was charged. Check the VIN and details, "
               "then order it again.",
    "unavailable": "{label} couldn't be fetched just now. Nothing was charged. Please order it again in a few minutes; "
                   "if it keeps failing, contact TradeApp.",
    # An order that ended without its report (#1499, routes/vin_reports._ended): the next order finishes it.
    "not_saved": NOT_SAVED,
    "cut_off": "{label} was cut off before it came back. Nothing was charged. Please order it again.",
}


def failed_message(row: Any) -> Optional[str]:
    """The dealer's message for a failed order, from its stored reason ("unavailable" when it has none)."""
    if not isinstance(row, dict) or row.get("status") != "failed":
        return None
    text = FAILED_BECAUSE.get(row.get("failure")) or FAILED_BECAUSE["unavailable"]
    label = _label(80)(row.get("report_label")) or "This report"
    make = _label(80)(row.get("make")) or "this make"
    return text.format(label=label, make=make)


def vin_order_view(row: Any) -> Any:
    """A VIN report order as a dealer may see it: every order is cut to _VIN_ORDER, and its result goes through its
    report type's allowlist (none for a type without one, #623 review). A failed order's error is always the plain
    message (#509), never the stored text."""
    if not isinstance(row, dict):
        return row
    view = _RESULT_VIEWS.get(row.get("report_type"))
    failed = failed_message(row)
    out = _VIN_ORDER(row) or {}
    out["result_data"] = view(row.get("result_data")) if view else None
    from services.vin_ownership import progress
    out.update(progress(row))
    if row.get("status") != "completed" and out.get("ownership_stage") in ("scheduled", "processing"):
        out.update(status="pending", result_data=None)
    if failed:
        out["error"] = failed
    return out


# On the car's record, for TradeAPP admins only: where it was loaded (#1563), TransUnion's whole answer and its prices
# adjusted for the car's mileage and condition (dealers see the guide price only: owner, 28 December 2026, #1595), and
# what it gave for the VIN when the M&M code was used (#1596).
ADMIN_ONLY = ("loaded_location", "tu_values_adjusted", "tu_values_raw", "tu_values_vin_match")


def without_vendor_report(sub: dict) -> dict:
    """A submission for its own dealership: the same record, without what only admins see and with the ownership
    report through ownership_report_view."""
    for field in ADMIN_ONLY:
        sub.pop(field, None)
    reports = sub.get("reports")
    if isinstance(reports, dict) and "kredo_cartrust" in reports:
        sub["reports"] = {**reports, "kredo_cartrust": ownership_report_view(reports["kredo_cartrust"])}
    return sub


def report_orders(orders: Any, agent_id: Optional[str]) -> list:
    """The owner's vehicle reports, without who ordered or paid for them; other agents' covers removed."""
    keep = [o for o in orders if isinstance(o, dict) and (o.get("type") != "cover_offer"
                                                          or (agent_id and o.get("ordered_by") == agent_id))] \
        if isinstance(orders, list) else []
    out = []
    for o in keep:
        row = _REPORT_ORDER(o)
        project = _RESULT_DATA.get(o.get("type"))
        result = project(o.get("result_data")) if project else None
        if result:
            row["result_data"] = result
        out.append(row)
    return out


def _current_values(sub: dict) -> dict:
    """The car's values as its owner sees them (#704 review), worked out here from the full record so every agent read
    (list, car page, media, market values) is the same: a TransUnion price that TransUnion's latest answer superseded
    is never shown as current (the owner sees it labelled as the earlier one), and the estimate stands in when there
    is no current TransUnion trade and retail. Never the latest answer itself (its inputs identify the car)."""
    from core.value_estimate import estimate, latest_no_price
    out = dict(sub)
    if latest_no_price(sub):
        for k in ("tu_values_trade", "tu_values_retail", "tu_values_list_price"):
            out.pop(k, None)
    if "value_estimate" not in sub and "market_values" in sub:
        out["value_estimate"] = estimate(sub)
    return out


def for_cover_agent(sub: dict, agent_id: Optional[str] = None) -> dict:
    """The submission as a cover agent from another dealership may see it."""
    sub = _current_values(sub)
    out = _SUBMISSION(sub) or {}
    if out.get("service_history") == "No Service History":
        out.pop("service_record", None)  # never services beside "none" (#1569)
    if "report_orders" in sub:
        out["report_orders"] = report_orders(sub["report_orders"], agent_id)
    return out


# What a shared link shows (#1092 review): exactly the fields the shared page renders (mobile/src/redesign/share and
# the Give cover sections it reuses), as plain values. Nothing else of the record, not even what a covering dealer
# sees: no market data or its source, no supplier reports or their results, no submitter, no plate or disc.
_SHARE_SCALARS = (
    "id", "reference", "year", "year_registered", "year_of_production", "make_name", "model_name", "derivative_name",
    "mileage", "dealership_province", "mm_code", "tu_values_mm_code", "vin", "engine_number", "colour", "transmission",
    "fuel_type", "overall_condition", "cosmetic_condition", "interior_condition", "mechanical_condition",
    "history_condition", "service_history", "last_service_date", "factory_warranty_status", "maintenance_plan_status", "unseen",
    "service_plan_status", "extras_other", "reconditioning_total_zar", "tu_values_trade", "tu_values_retail",
    "tu_values_list_price", "tu_values_fetched_at")
_SHARE_PANEL = ("panel", "state", "additional_states", "other", "microns", "tread_mm")
_SHARE_RECON = ("category", "area", "label", "amount_zar")
SHARE_INPUTS = (*_SHARE_SCALARS, "service_record", "extras_fitted", "marked_panels", "reconditioning_items", "value_estimate",
                "market_values", "tu_values_attempt", "tu_values_last_attempt_at", "vehicle_insights")
_OWNERSHIP_REPORTS = {"kredo_cartrust", "cartrust", "cover_offer"}


def _plain(v: Any) -> bool:
    return v is None or isinstance(v, (str, int, float, bool))


def _strings(v: Any) -> list:
    return [x for x in v if isinstance(x, str)] if isinstance(v, list) else []


def _pick(row: Any, keys: tuple) -> dict:
    return {k: row[k] for k in keys if isinstance(row, dict) and k in row
            and (_plain(row[k]) or (k == "additional_states" and isinstance(row[k], list)))}


def for_share(sub: dict, orders: Any = None) -> dict:
    """The car as a shared link shows it to anyone holding the link (#1092): an allowlist of the rendered fields,
    built from the covering dealer's already-cleaned view. Never ownership (no owner or title-holder names, dates,
    count, last change or the report's existence), covers, offers, the plate or disc, the submitter, market data,
    supplier results or names. Reports are a public label and delivered or pending; the estimate is its two figures."""
    from core.deal_log import REPORT_LABELS
    agent = for_cover_agent({k: v for k, v in sub.items() if k != "report_orders"})
    out = {k: agent[k] for k in _SHARE_SCALARS if k in agent and _plain(agent[k])}
    out["extras_fitted"] = _strings(agent.get("extras_fitted")) if isinstance(agent.get("extras_fitted"), list) else None
    if agent.get("service_record"):
        out["service_record"] = agent["service_record"]  # numbers and a list of numbers, cleaned above
    if isinstance(agent.get("marked_panels"), list):
        out["marked_panels"] = [_pick(p, _SHARE_PANEL) for p in agent["marked_panels"] if isinstance(p, dict)]
    out["reconditioning_items"] = [_pick(r, _SHARE_RECON) for r in agent.get("reconditioning_items") or []
                                   if isinstance(r, dict)]
    est = agent.get("value_estimate")
    if isinstance(est, dict):
        out["value_estimate"] = {k: est[k] for k in ("trade", "retail", "answered") if k in est and _plain(est[k])}
    vi = agent.get("vehicle_insights")
    vi = vi.get("insights") if isinstance(vi, dict) and isinstance(vi.get("insights"), dict) else vi
    if isinstance(vi, dict):
        titles = lambda rows: [{"title": r["title"]} for r in rows or [] if isinstance(r, dict) and isinstance(r.get("title"), str)]
        out["vehicle_insights"] = {"recalls": titles(vi.get("recalls")), "common_issues": titles(vi.get("common_issues")),
                                   "buying_checklist": _strings(vi.get("buying_checklist"))}
    out["report_orders"] = [
        {"id": str(i), "name": REPORT_LABELS.get(o.get("type"), "Vehicle history report"),
         "status": "delivered" if o.get("status") in ("delivered", "complete", "completed") else "pending"}
        for i, o in enumerate(o for o in (orders if isinstance(orders, list) else [])
                              if isinstance(o, dict) and o.get("type") not in _OWNERSHIP_REPORTS
                              and o.get("status") not in ("failed", "cancelled"))]
    return out


def list_card(sub: dict) -> dict:
    """A cover-list row: the same view without photos, plus the stored thumbnail (core.storage.thumbnail, #160) if
    it is an allowed image. Lists never read the photos themselves."""
    card = for_cover_agent({k: v for k, v in sub.items() if k not in ("photos", "thumbnail")})
    card.pop("market_values", None)  # read for the estimate only: a row carries the estimate, never the guide (#704)
    card["thumbnail"] = _image(sub.get("thumbnail"))
    return card


# Per event loop, at most two batches may sanitize list media at once. No shared image cache.
_list_card_limiter: RunVar[CapacityLimiter] = RunVar("cover-list-card-limiter")


async def list_cards(subs: list[dict]) -> list[dict]:
    """Project authorized list rows away from the API event loop. Keep the exact synchronous
    allowlist, metadata stripping and image limits; cancellation stops subsequent chunks.
    """
    try:
        limiter = _list_card_limiter.get()
    except LookupError:
        limiter = CapacityLimiter(2)
        _list_card_limiter.set(limiter)
    cards: list[dict] = []
    for start in range(0, len(subs), 16):
        chunk = subs[start:start + 16]
        cards.extend(await to_thread.run_sync(lambda rows: [list_card(row) for row in rows], chunk, limiter=limiter))
    return cards
