"""Vehicle photos for the valuation PDF: fetched (pre-fetched in parallel where possible) and scaled down."""
from __future__ import annotations

import base64 as _b64
from io import BytesIO
from typing import Optional

from PIL import Image as PILImage, ImageOps
from reportlab.lib.units import mm
from reportlab.pdfbase.pdfmetrics import stringWidth
from reportlab.platypus import Image as RLImage

from core.config import logger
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
                return _b64.b64decode(b64part)
            if uri.startswith("http://") or uri.startswith("https://"):
                if uri in self._prefetched:
                    return self._prefetched[uri]
                from core.media_safety import fetchable_image_url
                if not fetchable_image_url(uri):  # never fetch an address that isn't our image host (#157)
                    return None
                r = await _pdf_http().get(uri)
                r.raise_for_status()
                return r.content
        except Exception as e:
            logger.warning("PDF image fetch failed for %s: %s", uri[:80], e)
        return None


class NamedPhoto(RLImage):
    """A photo with the view it shows (Front, Rear...) at its bottom right (#1036): drawn on the page, so the stored
    photo stays as it was taken and the name follows the photo's place."""
    name = ""

    def draw(self):
        super().draw()
        if not self.name:
            return
        c, size, pad, inset = self.canv, 7, 4, 4
        w, h = stringWidth(self.name, "Helvetica-Bold", size) + 2 * pad, size + 5
        x = self.drawWidth - inset - w
        c.saveState()
        c.setFillColorRGB(0.04, 0.04, 0.04, alpha=0.7)
        c.roundRect(x, inset, w, h, 2.5, stroke=0, fill=1)
        c.setFillColorRGB(1, 1, 1, alpha=1)
        c.setFont("Helvetica-Bold", size)
        c.drawString(x + pad, inset + 3.6, self.name)
        c.restoreState()


def as_rlimage(raw: bytes, max_w_mm: float, max_h_mm: float, fill: bool = False):
    """Down-scale + JPEG-encode to keep the PDF light, then wrap in an
    RLImage sized to fit inside (max_w_mm × max_h_mm) in millimetres. `fill` crops to exactly that shape instead
    (a grid of photos of different shapes reads as one block), after turning a phone photo the right way up."""
    if not raw:
        return None
    try:
        im = ImageOps.exif_transpose(PILImage.open(BytesIO(raw)))
        if im.mode not in ("RGB", "L"):
            im = im.convert("RGB")
        # Downscale so the biggest dimension is ~1200 px — plenty for A4
        # print but keeps the PDF under a few MB even with 5 photos.
        im.thumbnail((1200, 1200), PILImage.LANCZOS)
        if fill:
            im = ImageOps.fit(im, (900, round(900 * max_h_mm / max_w_mm)), PILImage.LANCZOS)
        buf = BytesIO()
        im.save(buf, format="JPEG", quality=82, optimize=True)
        buf.seek(0)
        iw, ih = im.size
        # Convert target from mm to points for reportlab.
        max_w_pt = float(max_w_mm) * mm
        max_h_pt = float(max_h_mm) * mm
        # Preserve aspect ratio.
        ratio = min(max_w_pt / iw, max_h_pt / ih)
        return NamedPhoto(buf, width=iw * ratio, height=ih * ratio)
    except Exception as e:
        logger.warning("PDF image render failed: %s", e)
        return None
