"""Licence-disc decoding: the PDF-417 barcode parser, the photo OCR fallback and attaching a disc to a submission."""
from __future__ import annotations

import asyncio
import base64
import functools
import itertools
import os
import re
import time
import uuid
from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from llm_compat import LlmChat, UserMessage
from pydantic import BaseModel

from core.auth import get_current_user
from core.car_fields import car_fields
from core.config import logger
from core.cover_view import ADMIN_ONLY
from core.db import db
from core.tenancy import owns
from core.licence_disc_parser import _parse_license_disk_string, LicenseDiskDecodeRequest
from core.media_execution import images as image_pool
from core.storage import store_image
from core.vin import VIN_RE, clean_vin, typed_vin, wmi_matches_make
from routes import scan_events

router = APIRouter()


GEMINI_ENABLED = bool(os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY"))
DECODE_BUDGET_S = 6.0  # no new view of the photo is started after this (one already started finishes)
# Larger photos are refused before they are decoded. Not 24 MP: an iPhone 15's default photo is 24.5 MP and 48/50 MP
# phone modes exist. A JPEG this size is decoded at half size (draft), ~37 MB; a PNG in full, ~150 MB.
MAX_PHOTO_PIXELS = 50_000_000
WORK_EDGE = 2400  # a photo is read at most this size (long edge)
DECODE_SLOTS = 2  # photos decoded at once; each holds one working copy (≤ 2400x2400 RGB, ~17 MB) and its views
DECODE_WAIT_S = 3.0  # a photo waits this long for a slot before "busy, try again"
DECODE_QUEUE = 6  # photos waiting for a slot at most; more are told "busy" at once
_slots = asyncio.Semaphore(DECODE_SLOTS)
_waiting = 0
OCR_TIMEOUT_S = 20.0  # the whole text read of a photo (shrink, wait for a turn, AI call); then "unavailable"
TOPUP_TIMEOUT_S = 8.0  # a barcode read waits at most this long for the register-number top-up, then returns without it
AI_READS = 4  # text-reader calls in flight at once; one more waits DECODE_WAIT_S for a turn, then "busy"
_ai_slots = asyncio.Semaphore(AI_READS)
TEXT_READER_OFF = ("No barcode was found on that photo, and reading the printed text isn't available right now. "
                   "Scan the barcode on the disc directly, or enter the details by hand.")
NOT_A_PHOTO = "That file isn't a photo that can be read. Take or choose a photo of the disc."
UNREADABLE_PHOTO = "That photo couldn't be read. Take or choose another photo of the disc."
# The text reader failed unexpectedly (the provider erred, or our own handling did): not a photo it couldn't read.
TEXT_READER_FAILED = "Could not read the barcode or text on that photo. Try a clearer close-up."
TEXT_READER_SLOW = ("No barcode was found on that photo, and reading the printed text is unavailable right now (it "
                    "took too long). Try again, scan the barcode on the disc directly, or enter the details by hand.")
# The eNaTIS vehicle register number (barcode field 7, printed under "Vehicle register no."): 3 letters, 3 digits,
# 1 letter, e.g. FGX388X. Not the plate (licence number), which an AI reader can confuse it with.
REGISTER_NO = re.compile(r"^[A-Z]{3}[0-9]{3}[A-Z]$")
_reported_models: set = set()


class TextReaderUnavailable(Exception):
    """The AI provider refused the model itself (not found, no access): a setting to fix, not a bad photo."""


def _register_no(value, plate=None) -> Optional[str]:
    """`value` as a register number (spaces and dashes dropped, upper case), or None when it doesn't have the
    register number's shape or is the plate."""
    rn = re.sub(r"[\s-]", "", value).upper() if isinstance(value, str) else ""
    if not REGISTER_NO.match(rn) or rn == re.sub(r"[\s-]", "", plate or "").upper():
        return None
    return rn


async def _read_text(system: str, prompt: str, img_bytes: bytes, max_tokens: Optional[int] = None) -> str:
    """Ask the AI text reader (Gemini, the model from services/ai_settings.vision_model) about a photo, shrunk to
    at most 1600 px in a decoder slot. At most AI_READS calls run at once (503 "busy" after DECODE_WAIT_S); callers
    bound the time. A 403/404 from the provider raises TextReaderUnavailable, logged as an error once per model per
    server: the error log (system_logs) is where operations see it."""
    from llm_compat import ImageContent
    from services import ai_settings
    jpeg = await _in_decoder(_ocr_jpeg, img_bytes)
    model = await ai_settings.vision_model()
    chat = LlmChat(session_id=f"license-disk-{uuid.uuid4()}", system_message=system).with_model("gemini", model)
    if max_tokens:
        chat.with_max_tokens(max_tokens)
    try:
        async with asyncio.timeout(DECODE_WAIT_S):  # wait_for here can swallow the caller's time limit on Python 3.11 (#1456)
            await _ai_slots.acquire()
    except asyncio.TimeoutError:
        raise HTTPException(503, "The disc reader is busy. Try again in a moment.")
    try:
        return await chat.send_message(UserMessage(
            text=prompt, file_contents=[ImageContent(image_base64=base64.b64encode(jpeg).decode("ascii"))]))
    except Exception as exc:
        code = getattr(exc, "code", None)
        if code not in (403, 404):
            raise
        if model not in _reported_models:
            _reported_models.add(model)
            logger.error("Licence-disc text reader unavailable: Gemini refused model %s (%s). Set another in "
                         "ai_settings models.gemini or GEMINI_MODEL.", model, code)
        raise TextReaderUnavailable(model) from None
    finally:
        _ai_slots.release()


async def _in_decoder(fn, *args):
    """Run fn(*args) on a worker thread in one of DECODE_SLOTS. A full queue, or no slot within DECODE_WAIT_S: 503.
    The slot is freed when the thread finishes, even if the request is gone by then."""
    global _waiting
    if _waiting >= DECODE_QUEUE:
        raise HTTPException(503, "The disc reader is busy. Try again in a moment.")
    _waiting += 1
    try:
        async with asyncio.timeout(DECODE_WAIT_S):  # wait_for here can swallow the caller's time limit on Python 3.11 (#1456)
            await _slots.acquire()
    except asyncio.TimeoutError:
        raise HTTPException(503, "The disc reader is busy. Try again in a moment.")
    finally:
        _waiting -= 1
    work = asyncio.ensure_future(image_pool.run(fn, *args))
    work.add_done_callback(lambda _: _slots.release())
    return await asyncio.shield(work)


def _load_photo(img_bytes: bytes, edge: int = WORK_EDGE, info: Optional[dict] = None):
    """The photo upright (EXIF rotation applied), RGB, at most `edge` on its long side. Its size is read from the
    header first: over MAX_PHOTO_PIXELS is refused (413) before decoding, as is anything that isn't an image (422).
    `info` gets the photo's size as sent, in megapixels."""
    from io import BytesIO
    from PIL import Image as PILImage, ImageOps
    try:
        img = PILImage.open(BytesIO(img_bytes))
        w, h = img.size
        if info is not None:
            info["megapixels"] = round(w * h / 1e6, 1)
    except PILImage.DecompressionBombError:
        w, h = MAX_PHOTO_PIXELS, 2
    except Exception:
        raise HTTPException(422, NOT_A_PHOTO)
    if w * h > MAX_PHOTO_PIXELS:
        raise HTTPException(413, "That photo is too large. Retake it with the normal camera, or choose a smaller one.")
    try:
        img.draft("RGB", (edge, edge))  # JPEG: decode straight at a reduced size where it can
        img = ImageOps.exif_transpose(img).convert("RGB")  # .convert() alone ignores EXIF: a portrait photo lay sideways
    except Exception:
        raise HTTPException(422, UNREADABLE_PHOTO)
    img.thumbnail((edge, edge), PILImage.LANCZOS)
    return img


def _read_disc(img) -> Optional[str]:
    """A PDF-417 in `img` that reads as a licence disc (a VIN or a registration), or None: any other barcode is no
    reason to stop looking."""
    import zxingcpp
    for hit in zxingcpp.read_barcodes(img, formats=zxingcpp.BarcodeFormat.PDF417):
        parsed = _parse_license_disk_string(hit.text) if "%" in hit.text else {}
        if any(parsed.get(k) for k in ("vin", "licenseNumber", "registerNumber")):
            return hit.text
    return None


TILTS = tuple(s * d for d in range(8, 45, 4) for s in (1, -1))  # 8, -8, 12, -12 … 44, -44 (see _decode_barcode)
BAR_ANGLES = 4  # the photo's strongest edge directions tried, each as measured and ±2° (#535)
_FINE = ((1, 0), (2, 2), (3, -2))
FOUND_REGIONS = 3  # the photo's densest fine-edge areas, where the barcode most likely is (#541)
FOUND_SIZES = (0.15, 0.3)  # each area cropped this high, as a share of the photo's short side, and twice as wide
FOUND_ANGLES = 2  # a crop's strongest edge directions tried, each ±2°, after the crop as it is
# One crop's views: as cropped, then levelled by each of its FOUND_ANGLES (as measured, +2°, -2°); each plain, then
# contrast-stretched and sharpened.
FOUND_EACH = (1 + FOUND_ANGLES * len(_FINE)) * 2
FOUND_MIN_EDGES = 12  # an area this sparse in fine edges (of 255: ~5% of it edge) is no barcode, and is not read
FOUND_SHARE_S = 1.5  # one area's views stop after this long (a busy patch that isn't the barcode is slow to read)


def _found_names(region: int) -> tuple:
    return tuple(f"found-{region}-{s}-{k}" for s in range(1, len(FOUND_SIZES) + 1) for k in range(1, FOUND_EACH + 1))


# The names of _decode_barcode's views, in the order tried: what a decode records as the pass that read it (#261).
# Only the densest area's found views come before the older rescues (middle … tilted): the others come after, so a
# wrong guess (a busy dashboard, a blank patch) never uses up the time those rescues need. Then every view again,
# darkened (#610).
_SWEEP = tuple(n for a in (0, 90, 180, 270) for n in (f"turned-{a}", f"turned-{a}-enlarged")) + tuple(
    f"aligned-{r}-{k}" for r in range(1, BAR_ANGLES + 1) for k, _ in _FINE) + _found_names(1) + (
    "middle", "sharpened", "middle-sharpened", "half-size", "middle-turned-5", "middle-turned--5") + tuple(
    f"tilted-{a}" for a in TILTS) + tuple(n for r in range(2, FOUND_REGIONS + 1) for n in _found_names(r))
PASSES = _SWEEP + tuple(f"{n}-darkened" for n in _SWEEP)
# Grey levels cubed (#610): the bright end, where a washed-out disc's faint bars are, is spread over most of the range.
DARKEN = [round(255 * (v / 255) ** 3) for v in range(256)]


def _bar_angles(img, n: int = BAR_ANGLES) -> list[int]:
    """The photo's `n` strongest straight-edge directions, folded to -44..45° (#535). A PDF-417's bars and rows are the
    strongest straight edges in a disc photo, so turning the photo by minus one of these levels the barcode, whatever
    angle it was taken at or printed at. Measured on a copy at most 480 px (well under 0.1 s); always `n` angles."""
    import math
    from PIL import ImageFilter
    small = img.convert("L")
    small.thumbnail((480, 480))
    kx = ImageFilter.Kernel((3, 3), (-1, 0, 1, -2, 0, 2, -1, 0, 1), scale=16, offset=128)
    ky = ImageFilter.Kernel((3, 3), (-1, -2, -1, 0, 0, 0, 1, 2, 1), scale=16, offset=128)
    hist = [0.0] * 90
    for x, y in zip(small.filter(kx).tobytes(), small.filter(ky).tobytes()):
        dx, dy = x - 128, y - 128
        if dx * dx + dy * dy > 16 and 0 < x < 255 and 0 < y < 255:  # a clear edge, not clipped (that reads as 45°)
            hist[int(math.degrees(math.atan2(dy, dx))) % 90] += dx * dx + dy * dy
    smooth = [hist[i - 1] + 2 * hist[i] + hist[(i + 1) % 90] for i in range(90)]
    by_strength = sorted(range(90), key=lambda i: -smooth[i])
    peaks = [i for i in by_strength if smooth[i] >= smooth[i - 1] and smooth[i] >= smooth[(i + 1) % 90]][:n]
    peaks += [i for i in by_strength if i not in peaks][:n - len(peaks)]
    return [p if p <= 45 else p - 90 for p in peaks]


def _barcode_regions(img, n: int = FOUND_REGIONS) -> list[tuple[int, int]]:
    """The centres of up to `n` of the photo's densest areas of fine edges, densest first, in its own coordinates
    (#541). A PDF-417 is the busiest patch of a disc photo, so this finds it when the disc is small or off-centre in
    the shot. Measured on a grey copy at most 1000 px: its edges (the frame's own border ignored), averaged over a box
    about a 40th of the copy, the peak taken on a 3 px grid. Each next area lies outside the smaller crop around the
    ones before (no near-duplicates), and an area sparser than FOUND_MIN_EDGES ends the list (a blank photo: none).
    A photo too narrow to measure (under 40 px either way) has none."""
    from PIL import ImageFilter
    small = img.convert("L")
    small.thumbnail((1000, 1000))
    if min(small.size) < 40:
        return []
    scale = img.width / small.width
    edges = small.filter(ImageFilter.FIND_EDGES).point(lambda v: 255 if v > 40 else 0)
    w, h = edges.size
    for box in ((0, 0, w, 3), (0, h - 3, w, h), (0, 0, 3, h), (w - 3, 0, w, h)):  # the frame's edge isn't a barcode
        edges.paste(0, box)
    r = max(4, min(w, h) // 40)
    dense = edges.filter(ImageFilter.BoxBlur(r))
    px, found = dense.load(), []
    # Half the smaller crop around a found area (_decode_barcode: FOUND_SIZES[0] of the short side high, twice as wide).
    gap_y = int(min(w, h) * FOUND_SIZES[0] / 2)
    for _ in range(n):
        at = max(((x, y) for y in range(0, h, 3) for x in range(0, w, 3)), key=lambda p: px[p])
        if px[at] < FOUND_MIN_EDGES:
            break
        found.append((int(at[0] * scale), int(at[1] * scale)))
        dense.paste(0, (max(0, at[0] - 2 * gap_y), max(0, at[1] - gap_y), at[0] + 2 * gap_y, at[1] + gap_y))
    return found


def _decode_barcode(img_bytes: bytes, budget_s: float = DECODE_BUDGET_S, info: Optional[dict] = None) -> Optional[str]:
    """The disc's PDF-417 text from a photo, or None. Raises 413/422 for a photo too large or not an image.
    Views of the photo (at most WORK_EDGE): as sent, enlarged when small, turned 90°/180°/270°; levelled by its
    strongest edge directions (_bar_angles, #535); the barcode found in the photo's densest area of fine edges
    (_barcode_regions, #541), cropped, enlarged and levelled by its own angle; then those that
    rescue real phone photos: the middle of the frame enlarged (a disc small in the shot), grey, contrast-stretched,
    sharpened copies (glare, dull light, slight blur), a half-size copy (noise), the middle turned ±5° and the whole
    photo turned every 4° from ±8° to ±44° (a photo taken at any angle, or a barcode printed askew, #525); last, the
    next densest areas, found as the first. A phone-size photo (≤ 1600 px) is through all of these in about half the
    budget, so the rest goes on all of them again, darkened (DARKEN, #610): on a disc washed out by bright light a
    thin bar's grey sits above the local average zxing cuts at, and reads only once the bright end is spread out.
    Each view is made only once the one before has been read, and none is started after `budget_s`. `info` gets the
    name of the view that read it ("pass", #261: passes that never read a disc can go) and the photo's megapixels."""
    import time
    from PIL import Image as PILImage, ImageFilter, ImageOps
    img = _load_photo(img_bytes, info=info)
    deadline = time.monotonic() + budget_s

    def _enlarged(i):
        return i.resize((i.width * 2, i.height * 2), PILImage.LANCZOS) if max(i.size) < 1600 else i

    def _views():
        for angle in (0, 90, 180, 270):
            turned = img.rotate(angle, expand=True) if angle else img
            yield f"turned-{angle}", turned
            if max(turned.size) < 1600:
                yield f"turned-{angle}-enlarged", _enlarged(turned)
        # The barcode levelled: the photo turned by minus each of its strongest edge directions (#535), so a photo
        # taken at any angle, or a barcode printed askew, reads without trying every angle.
        for rank, angle in enumerate(_bar_angles(img), start=1):
            for k, fine in _FINE:
                yield f"aligned-{rank}-{k}", img.rotate(-angle + fine, expand=True, fillcolor=(255, 255, 255))
        # The barcode found (#541): a disc small or off-centre in the shot, or blurred and grainy, reads once its
        # barcode is cropped out, enlarged and levelled by its own angle. The densest area now, the others last.
        w, h = img.size
        regions = _barcode_regions(img)
        yield from _found(1, regions)
        middle = _enlarged(img.crop((w // 5, h // 5, w - w // 5, h - h // 5)))
        yield "middle", middle
        for name, i in (("sharpened", img), ("middle-sharpened", middle)):
            grey = ImageOps.autocontrast(i.convert("L"), cutoff=1)
            yield name, grey.filter(ImageFilter.UnsharpMask(radius=2, percent=160, threshold=2))
        yield "half-size", img.resize((max(1, w // 2), max(1, h // 2)), PILImage.BOX)  # averages out sensor noise
        for angle in (5, -5):  # a disc photographed a little crooked
            yield f"middle-turned-{angle}", middle.rotate(angle, expand=True, fillcolor=(128, 128, 128))
        # A photo taken at any angle, or a barcode printed askew on the disc (one real disc has it 10° off its text,
        # #525): zxing reads PDF-417 only within about 4° of level, and itself tries quarter turns. So the photo is
        # turned every 4° out to 44° either way, nearest first (about 0.13 s a view at full size), and every angle
        # of the circle is covered while the budget lasts.
        for angle in TILTS:
            yield f"tilted-{angle}", img.rotate(angle, expand=True, fillcolor=(255, 255, 255))
        for region in range(2, FOUND_REGIONS + 1):
            yield from _found(region, regions)

    def _found(region, regions):
        """The `region`-th found area's views (PASSES' _found_names): each crop as cropped, then levelled by its own
        FOUND_ANGLES ±2° (turned within its own frame: the barcode is at its centre, and a smaller view reads faster),
        plain and sharpened. None is started after FOUND_SHARE_S: the rest are skipped, as the enlarged turns are for
        a large photo. No such area (a blank or narrow photo, or no third busy patch): every name still comes, with an
        empty stand-in that reads at once, so a small blank photo gives every name in PASSES."""
        w, h = img.size
        if region > len(regions):
            for name in _found_names(region):
                yield name, nothing
            return
        cx, cy = regions[region - 1]
        stop = time.monotonic() + FOUND_SHARE_S
        for size, frac in enumerate(FOUND_SIZES, start=1):
            if time.monotonic() >= stop:
                return
            half = max(1, int(min(w, h) * frac / 2))
            crop = _enlarged(img.crop((max(0, cx - 2 * half), max(0, cy - half),
                                       min(w, cx + 2 * half), min(h, cy + half))))
            turns = [0] + [-a + fine for a in _bar_angles(crop, FOUND_ANGLES) for _, fine in _FINE]
            for k, turn in enumerate(turns):
                if time.monotonic() >= stop:
                    return
                view = crop.rotate(turn, fillcolor=(255, 255, 255)) if turn else crop
                yield f"found-{region}-{size}-{2 * k + 1}", view
                if time.monotonic() >= stop:
                    return
                grey = ImageOps.autocontrast(view.convert("L"), cutoff=1)
                yield f"found-{region}-{size}-{2 * k + 2}", grey.filter(
                    ImageFilter.UnsharpMask(radius=2, percent=160, threshold=2))

    def _darkened():
        # ponytail: a whole second sweep; a large photo (2400 px) rarely reaches it within the budget. Darken its
        # levelled views early if over-exposed large photos turn up unread.
        for name, view in _views():
            yield f"{name}-darkened", view.convert("L").point(DARKEN)

    nothing = PILImage.new("L", (1, 1), 255)

    try:
        views = itertools.chain(_views(), _darkened())
        while time.monotonic() < deadline:  # checked before each view is made
            name, view = next(views, (None, None))
            if view is None:
                break
            text = _read_disc(view)
            if text:
                if info is not None:
                    info["pass"] = name
                return text
    except Exception:
        logger.exception("zxing barcode decode threw; falling back to OCR")
    return None


def _ocr_jpeg(img_bytes: bytes) -> bytes:
    """The photo for the AI text reader: upright, at most 1600 px (a smaller, cheaper request), JPEG."""
    from io import BytesIO
    buf = BytesIO()
    _load_photo(img_bytes, 1600).save(buf, format="JPEG", quality=85)
    return buf.getvalue()


def _outcome(exc: Exception) -> str:
    """How a photo decode that raised ended (routes/scan_events SERVER_RESULTS): only a photo the readers really
    tried and couldn't read is "no_read"; refusals, overload, the text reader's time-out, absence or unexpected failure
    say so."""
    if not isinstance(exc, HTTPException) or exc.detail == TEXT_READER_FAILED:
        return "error"
    if exc.status_code == 413:
        return "too_large"
    if exc.status_code == 400 or exc.detail in (NOT_A_PHOTO, UNREADABLE_PHOTO):
        return "invalid_image"
    if exc.detail == TEXT_READER_OFF:
        return "ai_unavailable"
    if exc.detail == TEXT_READER_SLOW:
        return "timeout"
    if exc.status_code == 503:
        return "busy"
    return "no_read"


@router.post("/vehicles/license-disk/decode")
async def decode_license_disk_route(payload: LicenseDiskDecodeRequest, current: dict = Depends(get_current_user)):
    """The scanner's decode. A photo's decode is also measured (#261): a scan_events row with origin "server", the
    outcome, the barcode pass that read it, the time to the answer and the photo's megapixels. No VIN, plate, photo
    or user. Handed to scan_events' bounded writer: it never waits, slows or fails the decode (a request cancelled
    by its client isn't measured)."""
    if (payload.raw or "").strip() or not payload.image_base64:
        return await decode_license_disk(payload, current)
    metrics: dict = {"pass": None, "megapixels": None}
    started = time.monotonic()

    def measure(result: str) -> None:
        scan_events.record_decode({
            "id": uuid.uuid4().hex, "origin": "server", "at": datetime.now(timezone.utc).isoformat(), "result": result,
            "pass": metrics["pass"] if result == "barcode" else None,
            "decode_ms": round((time.monotonic() - started) * 1000), "megapixels": metrics["megapixels"]})
    try:
        out = await decode_license_disk(payload, current, metrics)
    except Exception as exc:
        measure(_outcome(exc))
        raise
    measure("ocr" if out.get("source") == "ocr" else "barcode")
    return out


def _decode_upload(value: str, decode) -> tuple[Optional[str], bytes]:
    # Enter the bounded decoder before allocating another copy of a large data URI and its raw bytes.
    try:
        img_bytes = base64.b64decode(value.split(",", 1)[1] if "," in value else value)
    except Exception:
        raise HTTPException(400, "image_base64 is not valid base64") from None
    return decode(img_bytes), img_bytes


async def decode_license_disk(payload: LicenseDiskDecodeRequest, current: dict, metrics: Optional[dict] = None):
    """Decode a SA license-disc PDF-417 barcode from either a raw scanned
    string OR an uploaded photograph.

    Two-stage strategy for the photo path:
      1. **PDF-417 barcode decode** via zxing-cpp — fastest, structured,
         always tried first. Works when the barcode itself is captured
         clean & sharp.
      2. **LLM vision OCR fallback** — when zxing can't find a barcode
         (small photos, glare, cropped, oblique angle, etc.) we send the
         image to Gemini and ask it to read the printed VIN and engine
         number directly off the disc. Slower + costs a fraction of a
         cent per request, but MUCH more forgiving on real dealer
         photos. The extracted VIN/engine still populate the same fields
         the barcode path would.
    """
    raw = (payload.raw or "").strip() or None
    ocr_used = False
    if not raw:
        if not payload.image_base64:
            raise HTTPException(400, "Provide `image_base64` or `raw`.")
        if len(payload.image_base64) > 15_000_000:  # ~11 MB image; a disc photo is far smaller (CORE-9)
            raise HTTPException(413, "That photo is too large. Please retake it or use a smaller image.")
        # ---- Stage 1: PDF-417 barcode decode (on a worker thread, a bounded number at once: CPU and memory) ----
        # A photo too large or not an image is refused here (413/422), before the text reader.
        # Measured (the scanner's route): which pass read it and the photo's size go into `metrics`.
        decode = _decode_barcode if metrics is None else functools.partial(_decode_barcode, info=metrics)
        raw, img_bytes = await _in_decoder(_decode_upload, payload.image_base64, decode)

        # ---- Stage 2: LLM vision OCR fallback ----
        if not raw and not GEMINI_ENABLED:
            # Without the AI text reader a clearer photo won't help: say what actually went wrong (CORE-21).
            raise HTTPException(422, TEXT_READER_OFF)
        if not raw:
            logger.info("No PDF-417 barcode detected — falling back to LLM OCR")
            ocr_used = True
            try:
                system_prompt = (
                    "You are an expert at reading South African vehicle "
                    "license disks. The user will send a photograph of a "
                    "physical SA license disk (the round paper disk fixed to "
                    "the windscreen). Extract ONLY the printed text values. "
                    "If a field is not legible, use null. NEVER invent "
                    "values. Return STRICT JSON only — no prose, no fences."
                )
                user_prompt = (
                    "Read the following fields off the license disc "
                    "photograph and return JSON exactly matching this "
                    "schema. The disc has TWO different short alphanumeric "
                    "identifiers that users confuse — read them from the "
                    "correct labels:\n"
                    "  • `licenseNumber` is the vehicle's registration "
                    "plate as printed on the disc near the TOP, under the "
                    "'Lisensienommer / Licence no' label. Format is "
                    "typically 2 letters + 2 digits + 4 letters (e.g. "
                    "`ML37YVGP` for Gauteng, `CA123456` for Western Cape).\n"
                    "  • `registerNumber` is the eNaTIS internal vehicle "
                    "register identifier printed near the BOTTOM, under "
                    "the 'Vrt. register nr. / Vehicle register no.' label. "
                    "Format is 3 letters + 3 digits + 1 letter "
                    "(e.g. `FGX388X`). This is NOT a plate.\n"
                    "If you can only see one of them, leave the other "
                    "null — never guess, never copy one into the other.\n"
                    "{\n"
                    '  "vin": "17-char VIN (exclude I/O/Q) or null",\n'
                    '  "engineNo": "engine number as printed or null",\n'
                    '  "licenseNumber": "registration PLATE (e.g. ML37YVGP) from the top of the disc or null",\n'
                    '  "registerNumber": "eNaTIS vehicle register no. (e.g. FGX388X) from the bottom of the disc or null",\n'
                    '  "registration": "same as registerNumber — legacy alias; set to the register no., not the plate",\n'
                    '  "make": "vehicle make in ALL CAPS or null",\n'
                    '  "model": "vehicle model in ALL CAPS or null",\n'
                    '  "colour": "vehicle colour Title-Cased or null",\n'
                    '  "description": "body-type description or null",\n'
                    '  "dateOfTest": "YYYY-MM-DD last roadworthy/COR test date or null (leave null if the field is blank on the disc — that indicates a 1-owner from new vehicle)",\n'
                    '  "expiryDate": "YYYY-MM-DD licence expiry or null"\n'
                    "}\n"
                    "Return JSON ONLY. Nothing else."
                )
                # The photo already passed _load_photo's checks; the whole read is bounded by OCR_TIMEOUT_S.
                try:
                    reply = await asyncio.wait_for(_read_text(system_prompt, user_prompt, img_bytes), OCR_TIMEOUT_S)
                except asyncio.TimeoutError:
                    logger.warning("licence-disc text read took over %ss; told the dealer it is unavailable", OCR_TIMEOUT_S)
                    raise HTTPException(503, TEXT_READER_SLOW)
                # The LLM may return with or without code fences — strip
                # both defensively so `json.loads` sees pure JSON.
                text = (reply or "").strip()
                if text.startswith("```"):
                    text = re.sub(r"^```(?:json)?\s*", "", text)
                    text = re.sub(r"\s*```$", "", text)
                import json as _json
                try:
                    parsed_ocr = _json.loads(text)
                    if not isinstance(parsed_ocr, dict):
                        raise ValueError("not an object")
                except Exception:
                    # Only its length: the text is read off a disc (VIN, plate) and comes from outside.
                    logger.warning("LLM OCR did not return a JSON object (%d characters)", len(text))
                    raise HTTPException(422, "Could not read the license disc. Try a clearer, close-up photo with the whole disc in-frame and no glare.")

                # Whitelist + normalise the LLM's output so a misbehaved
                # response can't leak weird keys back to the frontend.
                out: dict = {}
                for k in ("vin", "engineNo", "licenseNumber", "registerNumber", "registration", "make", "model", "colour", "description", "dateOfTest", "expiryDate"):
                    v = parsed_ocr.get(k)
                    if isinstance(v, str) and v.strip() and v.strip().lower() not in ("null", "none", "n/a", "unknown", "-", ""):
                        out[k] = v.strip()
                # VIN sanity — 17 alnum, exclude I/O/Q.
                # Spaces go first: a VIN read as "WVWZZZ1K ZAW000001" is whole, and dropping it would let
                # another car's disc pass as one whose VIN couldn't be read (services/kredo_support, #1459).
                if "vin" in out:
                    out["vin"] = typed_vin(out["vin"])
                    if not VIN_RE.match(out["vin"]):
                        # If Gemini returned something close-but-off, drop
                        # it rather than pretend we have a real VIN.
                        out.pop("vin", None)
                # The register number under both names, as the barcode path gives it (`registration` is the legacy
                # alias), whichever the AI filled. Kept only with a register number's shape and when it isn't the
                # plate (`licenseNumber`), which the AI can confuse it with.
                rn = _register_no(out.pop("registerNumber", None) or out.pop("registration", None), out.get("licenseNumber"))
                out.pop("registration", None)
                if rn:
                    out["registerNumber"] = out["registration"] = rn
                if not out.get("vin") and not out.get("engineNo"):
                    raise HTTPException(422, "Could not read the VIN or engine number on the disc. Try a clearer, close-up photo.")
                # A text-read VIN can be misread (8 for B, 5 for S) and still look valid: the app asks the dealer
                # to confirm it, and its maker code is checked against the make read (#266). Nothing is blocked.
                result = {"raw": None, "parsed": out, "source": "ocr", "vin_needs_confirmation": bool(out.get("vin"))}
                if out.get("vin"):
                    result["vin_checks"] = {"wmi": out["vin"][:3],
                                            "wmi_matches_make": wmi_matches_make(out["vin"], out.get("make"))}
                return result
            except HTTPException:
                raise
            except TextReaderUnavailable:
                raise HTTPException(422, TEXT_READER_OFF)
            except Exception as e:  # the type only: a provider's error text can echo the disc it was sent
                logger.warning("LLM OCR fallback failed: %s", type(e).__name__)
                raise HTTPException(422, TEXT_READER_FAILED)

    parsed = _parse_license_disk_string(raw or "")

    # The barcode read but the parser found no Vehicle Register Number: ask the text reader for that one field.
    # Best effort, and short: the shrunken working photo (made in a decoder slot, like the main text path), and at
    # most TOPUP_TIMEOUT_S, after which the barcode result is returned without it (#267).
    if (
        not ocr_used
        and locals().get("img_bytes")
        and parsed
        and not parsed.get("registerNumber")
        and GEMINI_ENABLED
    ):
        try:
            rn = await asyncio.wait_for(_register_number(img_bytes, parsed.get("licenseNumber")), TOPUP_TIMEOUT_S)
            if rn:
                parsed["registerNumber"] = rn
                parsed.setdefault("registration", rn)
        except asyncio.TimeoutError:
            logger.warning("register-number top-up took over %ss; returned the barcode read without it", TOPUP_TIMEOUT_S)
        except Exception as e:  # the type only, as above
            logger.warning("register-number LLM top-up failed (%s); continuing", type(e).__name__)

    return {"raw": raw, "parsed": parsed, "source": "ocr" if ocr_used else "barcode"}


async def _register_number(img_bytes: bytes, plate: Optional[str]) -> Optional[str]:
    """The eNaTIS vehicle register number read off the photo by the text reader, or None: also when the answer
    hasn't a register number's shape or is the plate (`plate`, the barcode's licence number)."""
    import json as _json
    reply = await _read_text(
        "You read South African vehicle licence discs. Return STRICT JSON only, no prose. The only key allowed is "
        "`registerNumber`.",
        "This is a South African vehicle licence disc. Return ONLY the eNaTIS vehicle register number: the "
        "identifier printed near the BOTTOM of the disc under the 'Vrt. register nr. / Vehicle register no.' label, "
        "3 letters + 3 digits + 1 letter (e.g. FGX388X). It is NOT the registration plate (the 'Lisensienommer / "
        "Licence no.' near the top): never return the plate. Answer in JSON: "
        '{"registerNumber": "<value>"}. If not visible, return {"registerNumber": null}. No markdown, no backticks.',
        img_bytes, max_tokens=50)
    txt = (reply or "").strip()
    if txt.startswith("```"):
        txt = txt.strip("`")
        if txt.lower().startswith("json"):
            txt = txt[4:].strip()
    try:
        data = _json.loads(txt)
    except ValueError:
        logger.warning("register-number top-up: the AI's answer was not JSON (%d characters)", len(txt))
        return None
    return _register_no(data.get("registerNumber") if isinstance(data, dict) else None, plate)


class AttachLicenseDiskPayload(BaseModel):
    """Payload for the non-billable `add license disk to existing sub` flow.

    Dealer scans / uploads a licence disc for a submission that was
    originally submitted with VIN=TBC. We extract VIN + engine number
    from the raw PDF-417 blob, upload the raw blob and (optional)
    physical photograph (core.storage), and stamp them on the sub —
    no re-pricing, no touching the offer.
    """
    license_disk_data: str
    license_disk_photo: Optional[str] = None


@router.patch("/submissions/{sub_id}/license-disk")
async def attach_license_disk(
    sub_id: str,
    payload: AttachLicenseDiskPayload,
    current: dict = Depends(get_current_user),
):
    """Attach a licence-disc scan to an existing submission without
    creating a new billable valuation.

    Guardrails:
      • dealer must be on the owning dealership (or the original
        submitter). Admins can also patch for correction workflows.
      • only proceeds if the existing submission has no VIN (or VIN=='TBC').
        If a real VIN is already recorded we refuse — the dealer should
        submit a fresh valuation for a different car.
      • VIN and engine number are re-derived from the barcode payload
        (never trusted from the client).
    """
    sub = await db.submissions.find_one({"id": sub_id}, car_fields("vin", "engine_number", "license_disk_history"))
    if not sub:
        raise HTTPException(404, "Valuation not found")

    # Access: admin OR dealer on the owning dealership OR original submitter.
    role = current.get("role")
    if role != "admin":
        if not await owns(current, sub):
            raise HTTPException(403, "Only the submitting dealership can attach a licence disc.")

    existing_vin = clean_vin(sub.get("vin"))
    if existing_vin and existing_vin != "TBC":
        raise HTTPException(400, "This valuation already has a VIN captured; nothing to attach.")

    # Extract VIN + engine number from the scanned barcode string.
    parsed = _parse_license_disk_string(payload.license_disk_data or "")
    new_vin = clean_vin(parsed.get("vin")) or "TBC"
    new_engine = (parsed.get("engineNo") or parsed.get("engine_number") or "").strip().upper() or (sub.get("engine_number") or "TBC")

    if new_vin == "TBC":
        raise HTTPException(
            400,
            "The scanned licence disc did not contain a VIN. Please retake the scan or upload a clearer photo.",
        )

    # Store the raw disc payload + photo (core.storage; folder-scoped
    # to the submission so admin can reconcile later).
    disk_uploaded = await asyncio.to_thread(store_image, 
        payload.license_disk_data,
        folder=f"fourbuy/submissions/{sub_id}",
        public_id="license_disk",
    )
    disk_photo_uploaded = await asyncio.to_thread(store_image, 
        payload.license_disk_photo,
        folder=f"fourbuy/submissions/{sub_id}",
        public_id="license_disk_photo",
    )

    update = {
        "vin": new_vin,
        "engine_number": new_engine,
        "license_disk_data": disk_uploaded or payload.license_disk_data,
    }
    # The disc photo lives beside the record (core/photo_store), with its display copy made now.
    from core import photo_store
    media = await photo_store.prepare({"license_disk_photo": disk_photo_uploaded} if disk_photo_uploaded else {})

    # Audit trail — record who attached the disc + when. Non-billable.
    now_iso = datetime.now(timezone.utc).isoformat()
    info = current.get("dealer_info") or {}
    who = (
        f"{info.get('first_name','').strip()} {info.get('last_name','').strip()}".strip()
        or current.get("email")
        or "unknown"
    )
    disk_history = list(sub.get("license_disk_history") or [])
    disk_history.append({
        "attached_at": now_iso,
        "attached_by_user_id": current.get("id"),
        "attached_by_name": who,
        "vin_before": existing_vin or None,
        "vin_after": new_vin,
    })
    update["license_disk_history"] = disk_history

    import docstore
    await docstore.prepare(db, ["submissions"])
    async with docstore.transaction(db):  # the record and its disc photo change together
        # On the record too in the compatible phase of the cutover (photo_store.off_record unset, #552 review).
        if media["set"] and not photo_store.off_record():
            update["license_disk_photo"] = disk_photo_uploaded
        await db.submissions.update_one({"id": sub_id}, {"$set": update, **(
            {"$unset": {"license_disk_photo": ""}} if media["set"] and photo_store.off_record() else {})})
        await photo_store.put(sub_id, media)
    fresh = await db.submissions.find_one({"id": sub_id}, {"_id": 0, "photos": 0, "license_disk_photo": 0,
                                                           **dict.fromkeys(ADMIN_ONLY, 0)})
    return {"ok": True, "submission": fresh, "vin": new_vin}
