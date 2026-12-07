"""The valuation PDF (ARCH-5: split out of server.py, one module per section of the document).

build_valuation_pdf renders the TradeAPP Trust Report, an A4 PDF: report card and key figures, photos, covers, who
asked, the ordered reports, vehicle
details and condition, service and
reconditioning, market values, factory options, AI insights, ownership history, each report's
own page, the terms and conditions, then the seal and the page
bands. tests_docstore/test_valuation_pdf_golden.py pins the text of four representative documents."""
from __future__ import annotations

from typing import Optional

from core.pdf_support import _prefetch_pdf_images

from .cartrust import add_cartrust
from .context import PdfContext
from .factory_options import add_factory_options
from .header import add_covers, add_header
from .history import add_ownership_history, add_report_index, add_report_pages
from .images import PdfImages
from .market import add_market_values, add_insights
from .render import render
from .service import add_service_and_reconditioning
from .terms import add_terms
from .vehicle import add_photos, add_requester, add_vehicle


async def build_valuation_pdf(sub: dict, reports: list, expired: bool = False,
                              cover_offers: Optional[list] = None, submitter: Optional[dict] = None,
                              dealership: Optional[dict] = None) -> bytes:
    ctx = PdfContext(sub=sub, reports=reports, expired=expired, cover_offers=cover_offers,
                     images=PdfImages(await _prefetch_pdf_images(sub)), submitter=submitter, dealership=dealership)
    add_header(ctx)
    await add_photos(ctx)
    add_covers(ctx)
    await add_requester(ctx)
    add_report_index(ctx)
    await add_vehicle(ctx)
    await add_service_and_reconditioning(ctx)
    add_market_values(ctx)
    add_factory_options(ctx)
    add_insights(ctx)
    add_ownership_history(ctx)
    add_report_pages(ctx)
    add_cartrust(ctx)
    add_terms(ctx)
    return await render(ctx)


_build_valuation_pdf = build_valuation_pdf  # the name server.py and the routes have always used
