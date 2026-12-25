"""The terms and conditions page of the TradeAPP Trust Report (owner, 7 December 2026, #491).

The wording is the owner's: the terms of the vehicle-verification service the report draws on, with TradeAPP as
the supplier. A change of wording is the owner's decision; it is legal text, not copy to tidy."""
from __future__ import annotations

from reportlab.lib.styles import ParagraphStyle
from reportlab.platypus import PageBreak, Paragraph, Spacer

from .headings import page_title
from .theme import MUTED, body
from .context import PdfContext

INTRO = "TradeApp Terms and Conditions of Business for the TradeApp Trust Report service"

# Each clause is its text, or (text, [sub-clauses], text after the sub-clauses).
CLAUSES: list = [
    "These terms and conditions are the only terms and conditions upon which TradeApp supplies vehicle "
    "verifications (“the information”) and apply to the exclusion of all other representations, statements or "
    "agreements between TradeApp and the customer, whether oral or in writing.",

    "No instruction received from the customer by TradeApp for information shall be binding on TradeApp unless and "
    "until, and to the extent that, TradeApp accepts such instruction in writing.",

    "The customer undertakes to keep and maintain as strictly confidential all of the information and shall not "
    "divulge or disclose or in any manner make accessible to any person, directly or indirectly, any of the "
    "information furnished to it by TradeApp, save as may be authorised by TradeApp in writing. The customer shall "
    "not, without the prior written consent of TradeApp, divulge any of its reports, services, data or information "
    "indicating TradeApp as being a source of the information received by the customer.",

    "The customer shall pay the charges for the information as TradeApp shall from time to time determine and "
    "notify to the customer, which charges shall be payable by the customer upon receipt by it of the information. "
    "The customer shall in no circumstances be entitled to defer or withhold payment of any amounts due if any "
    "information is incomplete, inaccurate or incorrect, or for any reason whatever.",

    "If the customer fails to pay any amount due to TradeApp, such overdue amount shall bear interest at the prime "
    "interest rate quoted by TradeApp’s bankers from time to time to its customers on overdraft, calculated and "
    "compounded monthly in arrears, as certified by any manager of such bank, whose certification shall be final "
    "and binding on the customer and whose appointment it shall not be necessary to prove.",

    ("TradeApp does not make any representation, nor give any warranty or guarantee of any nature whatever, as to "
     "the accuracy or correctness of any information or any other aspect thereof. Without derogation from the "
     "generality of the foregoing, TradeApp shall not be liable for any loss, liability, expense or damage of "
     "whatsoever nature (whether direct, indirect, consequential or otherwise) suffered by the customer or any "
     "other person as a result of or which may be attributable to:",
     ["any mistake, error or omission in any of the information;",
      "any delay in delivering or in any manner communicating the information to the customer;",
      "any failure to deliver or in any manner communicate the information to the customer,"],
     "whether or not such loss, liability, expense and/or damage is caused as a result of the negligence of "
     "TradeApp, its employees, agents or representatives, or otherwise. The customer indemnifies TradeApp against "
     "any claim which may be made against TradeApp by any person in respect of any matter."),

    "The customer shall not be entitled to cede, assign or transfer all or any of its rights and/or obligations in "
    "terms of this agreement, save with the prior written consent of TradeApp.",

    "The terms and conditions contained herein constitute the sole record of the agreement between the customer "
    "and TradeApp. Neither party shall be bound by any representation, express or implied term, warranty, promise "
    "or the like not recorded herein or reduced to writing and signed by the parties or their representatives.",

    "No addition to, variation, or agreed cancellation of these terms and conditions shall be of any force or "
    "effect unless in writing and signed by or on behalf of the parties.",

    "No indulgence which TradeApp may grant to the customer shall constitute a waiver of any of the rights of "
    "TradeApp, which shall not thereby be precluded from exercising any rights against the customer which may have "
    "arisen in the past, or which might arise in the future.",

    "This agreement shall be governed by and construed in accordance with the laws of the Republic of South "
    "Africa. The customer agrees and consents that TradeApp shall, at its option, be entitled to institute any "
    "legal proceedings which may arise out of or in connection with this agreement in any Magistrate’s Court "
    "having jurisdiction, notwithstanding that the claim or value of the matter in dispute might exceed the "
    "jurisdiction of such Magistrate’s Court.",
]

_clause = ParagraphStyle("clause", parent=body, fontSize=8, leading=11.2, leftIndent=16, firstLineIndent=-16,
                         spaceAfter=4.5, alignment=4)
_sub = ParagraphStyle("subclause", parent=_clause, leftIndent=32, spaceAfter=2)
_after = ParagraphStyle("clauseAfter", parent=_clause, firstLineIndent=0)


def add_terms(ctx: PdfContext) -> None:
    story = ctx.story
    story.append(PageBreak())
    story.append(page_title("TERMS AND CONDITIONS"))
    story.append(Spacer(1, 4))
    story.append(Paragraph(INTRO, ParagraphStyle("termsIntro", parent=body, fontName="Helvetica-Bold", fontSize=8.5,
                                                 textColor=MUTED, spaceAfter=8)))
    for n, clause in enumerate(CLAUSES, start=1):
        text, subs, after = clause if isinstance(clause, tuple) else (clause, [], "")
        story.append(Paragraph(f"{n}.&nbsp;&nbsp;{text}", _clause))
        for letter, sub in zip("abcdefgh", subs):
            story.append(Paragraph(f"{letter}.&nbsp;&nbsp;{sub}", _sub))
        if after:
            story.append(Paragraph(after, _after))
