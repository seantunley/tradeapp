"""The valuation PDF (ARCH-5: split out of server.py, one module per section of the document).

build_valuation_pdf renders the TradeAPP Trust Report, an A4 PDF: report card, photos, vehicle details and condition,
who asked, service and reconditioning, market values, factory options, insights, ownership history, the ordered
reports and each one's own page, the terms and conditions, then the seal and the page
bands. tests_docstore/test_valuation_pdf_golden.py pins the text of four representative documents."""
from __future__ import annotations

from typing import Optional

from core.media_execution import reports as report_pool
from core.pdf_support import _prefetch_pdf_images
from core.trust_sections import SECTION_OF

from .cartrust import add_cartrust
from .commercial import add_cover_schedule, add_customer_offer
from .context import PdfContext
from .factory_options import add_factory_options
from .header import add_header
from .history import add_ownership_history, add_report_index, add_report_pages
from .images import PdfImages
from .market import add_market_values, add_insights
from .panels import add_panels
from .render import render
from .service import add_service_and_reconditioning
from .terms import add_terms
from .vehicle import add_photos, add_requester, add_vehicle


async def build_valuation_pdf(sub: dict, reports: list, expired: bool = False,
                              cover_offers: Optional[list] = None, submitter: Optional[dict] = None,
                              dealership: Optional[dict] = None, *, cover_agent: bool = False,
                              offer_zar: Optional[int] = None, offer_at: Optional[str] = None,
                              dealer_file: bool = False, customer_copy: bool = False, certificate: Optional[dict] = None,
                              sections: Optional[frozenset] = None,
                              external_covers: Optional[list] = None, left_out: Optional[list] = None) -> bytes:
    """`sections`: the report sections the car has bought (core.trust_sections.bought); the rest are left out. None
    prints every report the car has. `left_out`: the names of those the dealer switched off for this PDF (#1649)."""
    if sections is not None:  # a report order of a type no section covers (a retired report) still prints
        reports = [r for r in reports or [] if r.get("type") not in SECTION_OF or SECTION_OF[r["type"]] in sections]
    ctx = PdfContext(sub=sub, reports=reports, expired=expired, cover_offers=cover_offers,
                     images=PdfImages(await _prefetch_pdf_images(sub)), submitter=submitter, dealership=dealership,
                     cover_agent=cover_agent, offer_zar=offer_zar, offer_at=offer_at, dealer_file=dealer_file,
                     customer_copy=customer_copy, certificate=certificate, sections=sections,
                     external_covers=external_covers, left_out=left_out)
    await report_pool.run(add_header, ctx)
    if offer_zar is not None:
        add_customer_offer(ctx)
    await add_photos(ctx)
    await add_vehicle(ctx)
    await report_pool.run(add_panels, ctx)
    if not cover_agent:
        await add_requester(ctx)
    await add_service_and_reconditioning(ctx)
    await report_pool.run(_finish_sections, ctx, dealer_file)
    return await render(ctx)


def _finish_sections(ctx: PdfContext, dealer_file: bool) -> None:
    add_market_values(ctx)
    if ctx.shows("spec"):
        add_factory_options(ctx)
    add_insights(ctx)
    add_ownership_history(ctx)
    add_report_index(ctx)
    add_report_pages(ctx)
    if ctx.shows("ownership"):
        add_cartrust(ctx)
    if dealer_file:
        add_cover_schedule(ctx)
    add_terms(ctx)


_build_valuation_pdf = build_valuation_pdf  # the name server.py and the routes have always used
