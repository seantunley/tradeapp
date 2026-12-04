"""Licence-disc decoding: the PDF-417 barcode parser, the photo OCR fallback and attaching a disc to a submission."""
from __future__ import annotations

import asyncio
import base64
import os
import re
import uuid
from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from llm_compat import LlmChat, UserMessage
from pydantic import BaseModel

from core.auth import get_current_user
from core.config import logger
from core.db import db
from core.tenancy import owns
from core.dealerships import _get_user_dealership_id
from core.licence_disc_parser import _parse_license_disk_string, LicenseDiskDecodeRequest
from core.storage import store_image
from core.vin import clean_vin

router = APIRouter()


GEMINI_ENABLED = bool(os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY"))
DECODE_BUDGET_S = 6.0  # the extra passes stop here; the first ones always run


def _decode_barcode(img_bytes: bytes) -> Optional[str]:
    """The disc's PDF-417 text from a photo, or None. The image as sent (EXIF rotation applied), enlarged when small,
    and turned 90°/180°/270°; then, within DECODE_BUDGET_S, cheaper views that rescue real phone photos: a very
    large photo scaled down, the middle of the frame enlarged (a disc small in the shot), grey, contrast-stretched,
    sharpened copies of both (glare, dull light, slight blur), a half-size copy (noise) and the middle turned ±5°."""
    try:
        import time
        import zxingcpp
        from PIL import Image as PILImage, ImageFilter, ImageOps
        from io import BytesIO
        # Pillow's .convert() doesn't apply EXIF Orientation: a portrait photo would reach zxing sideways.
        pil_img = ImageOps.exif_transpose(PILImage.open(BytesIO(img_bytes)).convert("RGB"))
        deadline = time.monotonic() + DECODE_BUDGET_S

        def _read(img):
            hits = zxingcpp.read_barcodes(img)
            pdf417 = [r for r in hits if r.format == zxingcpp.BarcodeFormat.PDF417]
            return (pdf417 or hits)[0].text if hits else None

        def _enlarged(img, to=1600):
            w, h = img.size
            return img.resize((w * 2, h * 2), PILImage.LANCZOS) if max(w, h) < to else img

        def _views():
            for angle in (0, 90, 180, 270):  # the original passes, always tried
                turned = pil_img.rotate(angle, expand=True) if angle else pil_img
                yield turned
                if max(turned.size) < 1600:
                    yield _enlarged(turned)
            w, h = pil_img.size
            base = pil_img
            if max(w, h) > 2400:
                k = 2000 / max(w, h)
                base = pil_img.resize((round(w * k), round(h * k)), PILImage.LANCZOS)
                yield base
            bw, bh = base.size
            middle = _enlarged(base.crop((bw // 5, bh // 5, bw - bw // 5, bh - bh // 5)))
            yield middle
            for img in (base, middle):
                grey = ImageOps.autocontrast(img.convert("L"), cutoff=1)
                yield grey.filter(ImageFilter.UnsharpMask(radius=2, percent=160, threshold=2))
            yield base.resize((bw // 2, bh // 2), PILImage.BOX)  # averages out sensor noise
            for angle in (5, -5):  # a disc photographed a little crooked
                yield middle.rotate(angle, expand=True, fillcolor=(128, 128, 128))

        for i, view in enumerate(_views()):
            if i >= 8 and time.monotonic() > deadline:  # 8: the original passes
                break
            text = _read(view)
            if text:
                return text
    except Exception:
        logger.exception("zxing barcode decode threw; falling back to OCR")
    return None


@router.post("/vehicles/license-disk/decode")
async def decode_license_disk(payload: LicenseDiskDecodeRequest, current: dict = Depends(get_current_user)):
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
        # Strip any `data:image/...;base64,` prefix and decode.
        b64_full = payload.image_base64
        b64 = b64_full.split(",", 1)[1] if "," in b64_full else b64_full
        try:
            img_bytes = base64.b64decode(b64)
        except Exception:
            raise HTTPException(400, "image_base64 is not valid base64")

        # ---- Stage 1: PDF-417 barcode decode (image work on a worker thread: CPU-bound) ----
        raw = await asyncio.to_thread(_decode_barcode, img_bytes)

        # ---- Stage 2: LLM vision OCR fallback ----
        if not raw and not GEMINI_ENABLED:
            # Without the AI text reader a clearer photo won't help: say what actually went wrong (CORE-21).
            raise HTTPException(422, "No barcode was found on that photo, and reading the printed text isn't available "
                                     "right now. Scan the barcode on the disc directly, or enter the details by hand.")
        if not raw:
            logger.info("No PDF-417 barcode detected — falling back to LLM OCR")
            ocr_used = True
            try:
                # Down-scale huge phone photos to keep the LLM payload
                # small (Gemini vision handles up to ~1600px on the long
                # edge just fine and cuts round-trip cost noticeably).
                try:
                    from PIL import Image as PILImage, ImageOps
                    from io import BytesIO
                    pil_img = PILImage.open(BytesIO(img_bytes)).convert("RGB")
                    # Same EXIF normalisation as Stage 1 so Gemini sees the
                    # disc upright. Gemini is rotation-tolerant on its own
                    # but costs us less if we hand it already-rotated input.
                    pil_img = ImageOps.exif_transpose(pil_img)
                    w, h = pil_img.size
                    if max(w, h) > 1600:
                        scale = 1600.0 / max(w, h)
                        pil_img = pil_img.resize((int(w * scale), int(h * scale)), PILImage.LANCZOS)
                    buf = BytesIO()
                    pil_img.save(buf, format="JPEG", quality=85)
                    img_bytes_small = buf.getvalue()
                except Exception:
                    logger.warning("decode_license_disk: handled failure, continuing with: img_bytes_small = img_bytes", exc_info=True)
                    img_bytes_small = img_bytes  # Best effort

                b64_small = base64.b64encode(img_bytes_small).decode("ascii")
                from llm_compat import ImageContent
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
                    "Format varies, often 3 letters + 3 digits + 1 letter "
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
                chat = LlmChat(
                    api_key=None,
                    session_id=f"license-disk-ocr-{uuid.uuid4()}",
                    system_message=system_prompt,
                ).with_model("gemini", "gemini-2.5-flash")
                reply = await chat.send_message(
                    UserMessage(text=user_prompt, file_contents=[ImageContent(image_base64=b64_small)])
                )
                # The LLM may return with or without code fences — strip
                # both defensively so `json.loads` sees pure JSON.
                text = (reply or "").strip()
                if text.startswith("```"):
                    text = re.sub(r"^```(?:json)?\s*", "", text)
                    text = re.sub(r"\s*```$", "", text)
                import json as _json
                try:
                    parsed_ocr = _json.loads(text)
                except Exception:
                    logger.warning("LLM OCR did not return valid JSON: %s", text[:200])
                    raise HTTPException(422, "Could not read the license disc. Try a clearer, close-up photo with the whole disc in-frame and no glare.")

                # Whitelist + normalise the LLM's output so a misbehaved
                # response can't leak weird keys back to the frontend.
                out: dict = {}
                for k in ("vin", "engineNo", "licenseNumber", "registerNumber", "registration", "make", "model", "colour", "description", "dateOfTest", "expiryDate"):
                    v = parsed_ocr.get(k)
                    if isinstance(v, str) and v.strip() and v.strip().lower() not in ("null", "none", "n/a", "unknown", "-", ""):
                        out[k] = v.strip()
                # VIN sanity — 17 alnum, exclude I/O/Q.
                if "vin" in out:
                    if not re.match(r"^[A-HJ-NPR-Z0-9]{17}$", out["vin"], re.I):
                        # If Gemini returned something close-but-off, drop
                        # it rather than pretend we have a real VIN.
                        out.pop("vin", None)
                    else:
                        out["vin"] = out["vin"].upper()
                # Backward-compat mirror: the barcode-decode path always
                # emits BOTH `registerNumber` (new canonical) and
                # `registration` (legacy alias). The LLM might populate
                # only one depending on which label it latched onto, so
                # we fill the gap in either direction. Never mirror
                # `licenseNumber` here — that's the plate and has
                # different semantics on Dave's SA discs.
                if out.get("registerNumber") and not out.get("registration"):
                    out["registration"] = out["registerNumber"]
                elif out.get("registration") and not out.get("registerNumber"):
                    out["registerNumber"] = out["registration"]
                if not out.get("vin") and not out.get("engineNo"):
                    raise HTTPException(422, "Could not read the VIN or engine number on the disc. Try a clearer, close-up photo.")
                return {
                    "raw": None,
                    "parsed": out,
                    "source": "ocr",
                }
            except HTTPException:
                raise
            except Exception as exc:
                logger.exception("LLM OCR fallback failed")
                raise HTTPException(422, "Could not read the barcode or text on that photo. Try a clearer close-up.")

    parsed = _parse_license_disk_string(raw or "")

    # If the barcode succeeded but the parser couldn't surface the
    # Vehicle Register Number (printed plate), do a targeted Gemini
    # vision call to extract ONLY that one field from the uploaded
    # photo. Cheap, bounded prompt, best-effort — any failure is
    # swallowed so the primary response shape is preserved.
    if (
        not ocr_used
        and locals().get("img_bytes")
        and parsed
        and not parsed.get("registerNumber")
        and GEMINI_ENABLED
    ):
        try:
            import json as _json
            from llm_compat import (
                LlmChat as _LlmChat,
                UserMessage as _UserMessage,
                ImageContent as _ImageContent,
            )
            import base64 as _b64
            img_b64 = _b64.b64encode(img_bytes).decode("ascii")
            chat = (
                _LlmChat(
                    api_key=None,
                    session_id="disc-register-" + str(uuid.uuid4())[:8],
                    system_message=(
                        "You read South African vehicle licence discs. "
                        "Return STRICT JSON only, no prose. The only key "
                        "allowed is `registerNumber`."
                    ),
                )
                .with_model("gemini", "gemini-2.5-flash")
                .with_max_tokens(50)
            )
            prompt = (
                "This is a South African vehicle licence disc. Return "
                "ONLY the Vehicle Register Number (printed plate — may "
                "be labelled 'Vrt. register' / 'Veh. register') as a "
                'short alphanumeric string in JSON: {"registerNumber": '
                '"<value>"}. If not visible, return '
                '{"registerNumber": null}. No markdown, no backticks.'
            )
            msg = _UserMessage(text=prompt, file_contents=[_ImageContent(image_base64=img_b64)])
            reply = await chat.send_message(msg)
            txt = (reply or "").strip()
            if txt.startswith("```"):
                txt = txt.strip("`")
                if txt.lower().startswith("json"):
                    txt = txt[4:].strip()
            data = _json.loads(txt)
            rn = data.get("registerNumber")
            if isinstance(rn, str) and rn.strip() and rn.strip().lower() not in ("null", "none", "n/a", "unknown", "-"):
                parsed["registerNumber"] = rn.strip().upper()
                parsed.setdefault("registration", parsed["registerNumber"])
        except Exception:
            logger.exception("register-number LLM top-up failed; continuing")

    return {"raw": raw, "parsed": parsed, "source": "ocr" if ocr_used else "barcode"}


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
    sub = await db.submissions.find_one({"id": sub_id}, {"_id": 0})
    if not sub:
        raise HTTPException(404, "Submission not found")

    # Access: admin OR dealer on the owning dealership OR original submitter.
    role = current.get("role")
    if role != "admin":
        if not await owns(current, sub):
            raise HTTPException(403, "Only the submitting dealership can attach a licence disc.")

    existing_vin = clean_vin(sub.get("vin"))
    if existing_vin and existing_vin != "TBC":
        raise HTTPException(400, "This submission already has a VIN captured; nothing to attach.")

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
    if disk_photo_uploaded:
        update["license_disk_photo"] = disk_photo_uploaded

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

    await db.submissions.update_one({"id": sub_id}, {"$set": update})
    fresh = await db.submissions.find_one({"id": sub_id}, {"_id": 0})
    return {"ok": True, "submission": fresh, "vin": new_vin}
