"""What every section of the valuation PDF works from: the submission, its reports and offers, and the story
(the list of flowables) the sections append to in page order."""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Optional

from .images import PdfImages


@dataclass
class PdfContext:
    sub: dict
    reports: list
    expired: bool
    cover_offers: Optional[list]
    images: PdfImages
    story: list = field(default_factory=list)
    # The submitter's user record and the dealership, when the caller has already read them (so the stored copy's
    # fingerprint covers exactly what is printed, core/stored_documents). None: read here.
    submitter: Optional[dict] = None
    dealership: Optional[dict] = None
    cover_agent: bool = False
    offer_zar: Optional[int] = None
    offer_at: Optional[str] = None
    dealer_file: bool = False
    external_covers: Optional[list] = None
    customer_copy: bool = False
    certificate: Optional[dict] = None
    # The report sections the car has bought (core.trust_sections, #1479). None: every section the car has data for.
    sections: Optional[frozenset] = None
    left_out: Optional[list] = None  # names of the reports switched off for this PDF (#1649)

    def shows(self, code: str) -> bool:
        return self.sections is None or code in self.sections

    @property
    def unseen(self) -> bool:
        """The dealer has not inspected the car: condition, service and reconditioning blocks are left out."""
        return bool(self.sub.get("unseen"))
