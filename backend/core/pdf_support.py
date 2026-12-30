"""Shared PDF helpers: money and service-gap formatting, make logos, photo prefetching and the PDF cache key."""
from __future__ import annotations

import asyncio
import hashlib
import json
import os
import re
from datetime import datetime, timezone
from typing import Optional

import httpx

from core import pdf_seal
from core.config import logger, ROOT_DIR
from core.vin import police_vin


# ---------------------------------------------------------------------------
# Vehicle make → brand-emblem icon lookup (Feb 2026 — valuation PDF)
# ---------------------------------------------------------------------------
# Mirrors the frontend's `/app/mobile/src/utils/makeIcons.ts` ICONS dict +
# normaliseMakeKey. The icon pack ships 105 PNGs — 63 verified white-on-
# transparent emblems designed for a dark charcoal UI, and 42 temporary
# plain name-label placeholders. Only the 63 verified emblems are
# whitelisted here so the PDF never surfaces a stand-in label PNG next
# to the already-rendered make string.
MAKE_ICON_WHITELIST: frozenset[str] = frozenset({
    "abarth", "alfa-romeo", "aston-martin", "audi", "baic", "baw",
    "bentley", "bmw", "byd", "changan", "chery", "chevrolet",
    "chrysler", "citroen", "dfsk", "dodge", "dongfeng", "faw",
    "ferrari", "fiat", "ford", "foton", "geely", "haval",
    "honda", "hyundai", "ineos", "infiniti", "isuzu", "iveco",
    "jac", "jaecoo", "jaguar", "jeep", "jetour", "kia",
    "ktm", "lamborghini", "land-rover", "lexus", "lotus", "mahindra",
    "maserati", "mazda", "mclaren", "mercedes-benz", "mg", "mini",
    "mitsubishi", "nissan", "opel", "peugeot", "porsche", "renault",
    "rolls-royce", "smart", "ssangyong", "subaru", "suzuki", "tata",
    "toyota", "volkswagen", "volvo",
})


_MAKE_ICON_DIR = str(ROOT_DIR.parent / "mobile" / "assets" / "make-icons")
# The reports' full-colour make logos (#685, owner 9 Dec 2026): car-logos-dataset v2.8.0 (MIT), held here and in R2,
# never fetched from anywhere at run time (mobile/assets/make-logos/SOURCE.md). For a light background.
MAKE_LOGO_DIR = ROOT_DIR.parent / "mobile" / "assets" / "make-logos"


def _normalise_make_key(raw: str | None) -> str:
    """Lowercase, trim, collapse whitespace/underscores to single hyphens,
    strip edge hyphens. Mirrors makeIcons.ts/normaliseMakeKey exactly."""
    if not raw:
        return ""
    s = str(raw).lower().strip()
    s = re.sub(r"[\s_]+", "-", s)
    s = re.sub(r"-+", "-", s)
    s = s.strip("-")
    return s


def _resolve_make_icon_path(make_name: str | None) -> str | None:
    """Resolve a vehicle make string to a file path for its brand emblem.
    Returns None for unknown / unwhitelisted makes or missing files, so
    the caller can collapse back to no-logo layout cleanly."""
    slug = _normalise_make_key(make_name)
    if not slug or slug not in MAKE_ICON_WHITELIST:
        return None
    path = f"{_MAKE_ICON_DIR}/{slug}.png"
    if not os.path.exists(path):
        return None
    return path


_LOGO_SLUG = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")  # ASCII words joined by single hyphens: no dot, slash, NUL or space


def _resolve_make_logo_path(make_name: str | None) -> str | None:
    """The make's full-colour logo for a report (drawn on white), when we hold one; else None, and the report uses the
    white icon on charcoal (_resolve_make_icon_path) or none. The make comes from a dealer's submission, so it is
    never trusted as a path (#686 review): it must be a plain ASCII slug, and the file a regular file directly inside
    MAKE_LOGO_DIR (a link or anything else resolving elsewhere is refused). Every file there is a real logo (no stand-in
    labels), so MAKE_ICON_WHITELIST, which keeps the white pack's placeholders out, doesn't apply."""
    slug = _normalise_make_key(make_name)
    if not slug or len(slug) > 40 or not _LOGO_SLUG.fullmatch(slug):
        return None
    try:
        real = (MAKE_LOGO_DIR / f"{slug}.png").resolve(strict=True)
        folder = MAKE_LOGO_DIR.resolve(strict=True)
    except (OSError, ValueError):
        return None
    return str(real) if real.parent == folder and real.is_file() else None


# The TradeApp logo for PDF headers (owner, 8 Dec 2026, #677): the green kit's lockups, as the app ships them.
_LOGO_DIR = ROOT_DIR.parent / "mobile" / "assets" / "images"
TRADEAPP_LOGOS = {"dark": _LOGO_DIR / "logo-tradeapp.png", "light": _LOGO_DIR / "logo-tradeapp-on-light.png"}


def tradeapp_logo(height_mm: float, on: str = "dark"):
    """The TradeApp logo as a ReportLab image `height_mm` high, for a dark header band ("dark") or a light page
    ("light"); None when the file is missing or can't be read (logged), and the PDF then names TradeAPP in text as
    before: a bad logo never stops a report."""
    from reportlab.lib.units import mm
    from reportlab.lib.utils import ImageReader
    from reportlab.platypus import Image
    path = TRADEAPP_LOGOS[on]
    if not path.exists():
        logger.warning("PDF logo missing: %s", path.name)
        return None
    try:
        iw, ih = ImageReader(str(path)).getSize()
    except Exception:  # a damaged file: the report is built with the name in text
        logger.exception("PDF logo can't be read: %s", path.name)
        return None
    img = Image(str(path), width=iw * height_mm * mm / ih, height=height_mm * mm)
    img.hAlign = "LEFT"
    return img


# ============ Valuation PDF ============
def _fmt_zar(v) -> str:
    try:
        return f"R{float(v):,.2f}"
    except Exception:  # silent-ok: display fallback for a value that won't format
        return "—"


def _compute_service_gap(sub: dict) -> dict:
    """Compute how long / how many km have elapsed since the recorded last
    service. Returns {'months_ago': int|None, 'km_since': int|None, 'label_time':
    str, 'label_km': str} for direct rendering.
    """
    out = {"months_ago": None, "km_since": None, "label_time": "—", "label_km": "—"}
    lsd = (sub.get("last_service_date") or "").strip()
    if lsd and lsd.upper() != "TBC":
        try:
            year_s, month_s = lsd.split("-", 1)[0], lsd.split("-")[1][:2]
            year, month = int(year_s), int(month_s)
            now = datetime.now(timezone.utc)
            months = (now.year - year) * 12 + (now.month - month)
            months = max(0, months)
            out["months_ago"] = months
            if months == 0:
                out["label_time"] = "This month"
            elif months < 12:
                out["label_time"] = f"{months} month{'' if months == 1 else 's'} ago"
            else:
                y, rem = divmod(months, 12)
                out["label_time"] = (
                    f"{y} year{'' if y == 1 else 's'} ago" if rem == 0
                    else f"{y}y {rem}m ago"
                )
        except Exception:
            logger.warning("_compute_service_gap: handled failure, continuing with: pass", exc_info=True)
            pass
    lsm = sub.get("last_service_mileage")
    cur = sub.get("mileage")
    if isinstance(lsm, (int, float)) and isinstance(cur, (int, float)) and lsm > 0:
        delta = max(0, int(cur) - int(lsm))
        out["km_since"] = delta
        out["label_km"] = f"{delta:,} km"
    return out


# One HTTP client for PDF photo downloads, shared across requests (RPT-16: each photo used to open its own
# client, one after another, with up to 15 s each).
_PDF_HTTP_CLIENT: Optional[httpx.AsyncClient] = None


async def _only_image_hosts(request: httpx.Request) -> None:
    """Every request this client makes, whoever builds it: our image host over https, or nothing (#157)."""
    from core.media_safety import fetchable_image_url
    if not fetchable_image_url(str(request.url)):
        raise httpx.UnsupportedProtocol("PDF images are fetched from the image host only")


def _pdf_http() -> httpx.AsyncClient:
    global _PDF_HTTP_CLIENT
    if _PDF_HTTP_CLIENT is None or _PDF_HTTP_CLIENT.is_closed:
        _PDF_HTTP_CLIENT = httpx.AsyncClient(timeout=httpx.Timeout(10.0), limits=httpx.Limits(max_connections=12),
                                             follow_redirects=False,  # a redirect could lead off the image host
                                             event_hooks={"request": [_only_image_hosts]})
    return _PDF_HTTP_CLIENT


async def _prefetch_pdf_images(sub: dict) -> dict:
    """Download every photo a PDF may show, in parallel, so the builder waits for the slowest photo rather
    than the sum of all of them. Missing or failed photos map to None (the builder skips them)."""
    from core.media_safety import fetchable_image_url
    # Only links to our own image host are fetched (#157): a stored value never sends the server anywhere else.
    uris = [v for v in (sub.get("photos") or {}).values() if fetchable_image_url(v)]
    for key in ("reconditioning_items", "recon_items"):
        for item in sub.get(key) or []:
            if isinstance(item, dict) and fetchable_image_url(item.get("photo")):
                uris.append(item["photo"])
    uris = list(dict.fromkeys(uris))

    async def one(u):
        try:
            r = await _pdf_http().get(u)
            r.raise_for_status()
            return r.content
        except Exception as e:
            logger.warning("PDF image prefetch failed for %s: %s", u[:80], e)
            return None

    return dict(zip(uris, await asyncio.gather(*(one(u) for u in uris))))


# Bump when _build_valuation_pdf changes what it renders, so cached PDFs from older code are rebuilt.
VALUATION_PDF_VERSION = "2026-12-24-dealership-name-v1"


def _ownership_pending(sub: dict) -> bool:
    from services.cartrust_ownership import ownership_progress

    report = (sub.get("reports") or {}).get("kredo_cartrust") or {}
    return ownership_progress(report).get("ownership_stage") in ("scheduled", "processing")


def _compute_valuation_pdf_etag(
    sub: dict,
    reports: list,
    cover_offers: list,
    *,
    expired: bool,
    submitter: Optional[dict] = None,
    dealership: Optional[dict] = None,
) -> str:
    """Fingerprint of everything the valuation PDF is built from: the whole submission (minus the cache
    pointers themselves), its report orders, live cover offers, the submitter's user record and the
    dealership. Hashing the full inputs instead of a hand-kept field list means a new section, or data
    stored under a different field name (CarTrust lives under `reports.kredo_cartrust`), can't leave a
    stale PDF in the cache."""
    canonical = json.dumps(
        {
            "v": VALUATION_PDF_VERSION,
            **({"police_vin": 1} if police_vin(sub.get("vin")) else {}),  # only those cars' stored copies are rebuilt (#1632)
            # A deadline can pass without a callback or a write to the submission.
            "ownership_pending": _ownership_pending(sub),
            "sub": {k: v for k, v in sub.items() if not k.startswith("pdf_cache_")},
            "reports": reports or [],
            "covers": cover_offers or [],
            "expired": expired,
            "submitter": submitter or {},
            "dealership": dealership or {},
            "seal": pdf_seal.identity(),  # sealing switched on, or a new certificate, rebuilds stored copies (#489)
        },
        sort_keys=True,
        default=str,
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()
