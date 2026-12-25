"""The "Ownership report" page: the records delivered with the CarTrust report, stored on the submission.

One path, and it is the dealer's ownership report's own (#492 review): services/cartrust_ownership._json_sections
reads the stored JSON's sections and returns them cleaned and bounded. Every heading, column and cell has had links
and supplier names removed and identity numbers, passport numbers, phone numbers, e-mail and street addresses
hidden; a column of identifiers or contact details is hidden whole; in a section about a person only names, kinds
and dates are kept. Nothing else in the stored JSON is printed: the loose fields beside the sections (owner and
technical blocks, the lookup's own status objects) are not on an allowlist, so they stay off the page.

Left out as noise (#489): the echo of what the search was run on, and a label/value block where every value is
"No Record Found"."""
from __future__ import annotations

from reportlab.platypus import PageBreak, Paragraph

from services.cartrust_ownership import HIDDEN, _json_sections, without_finance
from .headings import page_title, section
from .theme import CONTENT_W_MM, data_table, esc, small
from .context import PdfContext
from .history import notes_block

# Values that mean "the service returned nothing here".
_NOTHING = {"", "no record found", "no damage recorded", "r0.00", "none", "null"}
# The service's name for what the search was run on: the same details are in the vehicle confirmation's
# "Information Supplied" column.
_SEARCH_ECHO = {"USER INPUT"}


def _nothing(v) -> bool:
    return str(v or "").strip().lower() in _NOTHING


def _col_widths(n: int) -> list:
    if n == 2:
        return [62, CONTENT_W_MM - 62]
    return [CONTENT_W_MM / n] * n


def add_cartrust(ctx: PdfContext) -> None:
    sub, story = ctx.sub, ctx.story

    # The callback's data lives on the submission, not in report_orders, stored sealed (#466).
    kct = (sub.get("reports") or {}).get("kredo_cartrust") or {}
    from services.cartrust_store import payload_content
    ct_payload = payload_content(kct.get("callback_payload"))
    notes: set = set()
    sections = _json_sections(ct_payload.get("cartrust_json") if ct_payload else None, notes)
    if not ctx.shows("finance"):  # finance history is its own pick (#1479)
        sections = without_finance(sections)

    content: list = []
    hidden_any = any(HIDDEN in str(v) for sect in sections for row in sect["rows"] for v in row)
    for sect in sections:
        heading, cols, rows = sect["heading"], sect["columns"], sect["rows"]
        if heading.upper() in _SEARCH_ECHO or not cols or not rows:
            continue
        rows = [(list(r) + [""] * len(cols))[:len(cols)] for r in rows]  # every row as wide as the header
        # A column that is hidden in every row (ID number, phone, address) is left off: ten columns of "[hidden]"
        # crowd out the names and dates a dealer may read. The note at the top of the page says details were hidden.
        keep = [i for i in range(len(cols)) if any(r[i] not in ("", HIDDEN) for r in rows)]
        if len(keep) < len(cols):
            hidden_any = True
            cols, rows = [cols[i] for i in keep], [[r[i] for i in keep] for r in rows]
        if not cols:
            continue
        # Nothing but "No Record Found": a label/value table (the label column aside) is left out; a table of
        # records (claims) says so in one line, because "none" is the finding. A hidden value is not "nothing".
        values = [v for row in rows for v in (row[1:] if len(cols) == 2 else row)]
        if all(_nothing(v) for v in values):
            if len(cols) > 2:
                content += [section(esc(heading).upper()), Paragraph("No records found.", small)]
            continue
        content.append(section(esc(heading).upper()))
        content.append(data_table(cols, rows, _col_widths(len(cols))))
    if not content and not notes:
        return

    story.append(PageBreak())
    story.append(page_title("OWNERSHIP REPORT"))
    story += notes_block(notes)
    if hidden_any:
        story.append(Paragraph(f"Personal identifiers and contact details are not shown: they are left out, or appear "
                               f"as {HIDDEN}.", small))
    story += content
