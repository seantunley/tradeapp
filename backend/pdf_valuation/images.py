"""Vehicle photos for the valuation PDF: fetched (pre-fetched in parallel where possible) and scaled down."""
from __future__ import annotations

import base64 as _b64
from io import BytesIO
from typing import Optional

from PIL import Image as PILImage, ImageOps
from reportlab.lib.units import mm
from reportlab.platypus import Image as RLImage

from fastapi import HTTPException
from core.config import logger
from core.media_execution import reports as report_pool
from core.pdf_support import _pdf_http


class PdfImages:
    """Photo bytes for one document: pre-fetched in parallel before layout, with a fallback fetch."""

    def __init__(self, prefetched: dict):
        self._prefetched = prefetched

    async def fetch(self, uri: str) -> Optional[bytes]:
        """Return raw bytes for an https image URL or a base64 data-URL, or
        None if the URI is empty / unreachable."""
        if not uri or not isinstance(uri, str):
            return None
        try:
            if uri.startswith("data:"):
                _, _, b64part = uri.partition(",")
                return await report_pool.run(_b64.b64decode, b64part)
            if uri.startswith("http://") or uri.startswith("https://"):
                if uri in self._prefetched:
                    return self._prefetched[uri]
                from core.media_safety import fetchable_image_url
                if not fetchable_image_url(uri):  # never fetch an address that isn't our image host (#157)
                    return None
                r = await _pdf_http().get(uri)
                r.raise_for_status()
                return r.content
        except HTTPException:
            raise  # backpressure must never produce an incomplete report
        except Exception as e:
            logger.warning("PDF image fetch failed for %s: %s", uri[:80], e)
        return None


def as_rlimage(raw: bytes, max_w_mm: float, max_h_mm: float, fill: bool = False,
               width_px: int = 900, shade: bool = False):
    """Down-scale + JPEG-encode to keep the PDF light, then wrap in an
    RLImage sized to fit inside (max_w_mm × max_h_mm) in millimetres. `fill` crops to exactly that shape instead
    (a grid of photos of different shapes reads as one block), after turning a phone photo the right way up. `width_px`: its width in pixels then.
    `shade` darkens the top edge, for the white logo and reference the front page prints over it."""
    if not raw:
        return None
    try:
        target = (width_px, round(width_px * max_h_mm / max_w_mm)) if fill else (1200, 1200)
        with PILImage.open(BytesIO(raw)) as source:
            # Let the JPEG decoder skip unneeded resolution before allocating
            # the raster. Leave enough pixels on either axis for EXIF rotation.
            if fill and source.format == "JPEG":
                # draft() works in stored coordinates, before exif_transpose.
                # Only orientations 5–8 exchange the two axes.
                swapped = source.getexif().get(274) in (5, 6, 7, 8)
                source.draft(None, target[::-1] if swapped else target)
            ImageOps.exif_transpose(source, in_place=True)
            im = source
            if im.mode not in ("RGB", "L"):
                im = im.convert("RGB")
            if fill:
                im = ImageOps.fit(im, target, PILImage.LANCZOS)
            else:
                im.thumbnail(target, PILImage.LANCZOS)
            if shade:
                im = im.convert("RGB")
                band = max(1, im.height // 3)
                mask = PILImage.linear_gradient("L").transpose(PILImage.Transpose.FLIP_TOP_BOTTOM).resize((im.width, band))
                im.paste((10, 10, 10), (0, 0, im.width, band), mask.point(lambda v: v * 3 // 4))
            buf = BytesIO()
            im.save(buf, format="JPEG", quality=82, optimize=True)
            buf.seek(0)
            iw, ih = im.size
        # Convert target from mm to points for reportlab.
        max_w_pt = float(max_w_mm) * mm
        max_h_pt = float(max_h_mm) * mm
        # Preserve aspect ratio.
        ratio = min(max_w_pt / iw, max_h_pt / ih)
        image = RLImage(buf, width=iw * ratio, height=ih * ratio)
        image.source = buf
        return image
    except Exception as e:
        logger.warning("PDF image render failed: %s", e)
        return None
