"""The sealed South African tax invoice (#864, part of the billing module #862), in the Trust Report's design.

`build_tax_invoice_pdf` is a pure renderer: CPU only, no database, no network, no settings. Callers run it in a thread
(`render_tax_invoice_pdf` does, and seals the result). It is rendered once per invoice, off the request path, then
stored; viewing an invoice never re-renders it. Money is whole cents (ints); the document shows "R 1 234.56".
Every time is shown in SAST. A later PR maps Lago's invoice webhook to this shape.

invoice (dict)
    number            "INV-2026-000123"                      required; also the EFT payment reference
    issue_date        "2026-12-01" or a stored time          required
    due_date          "2026-12-07" or a stored time          required
    period_from       "2026-12-01"                           required (the billing period)
    period_to         "2026-12-31"                           required
    currency          "ZAR"                                  optional, ZAR is the only one drawn
    lines             list of dicts                          required, at least one:
        description       plain wording, never a supplier's name
        quantity          int, float or str ("1", "12", "0.5161")
        unit_price_cents  price excl. VAT, int cents
        amount_cents      amount excl. VAT, int cents
        period_from, period_to   optional; shown under the description (the pro-rated subscription line)
    subtotal_cents    excl. VAT; must equal the lines' total
    vat_rate_percent  optional, default 15
    vat_cents         VAT amount; subtotal + VAT must equal the total
    total_cents       incl. VAT
    paid_cents        optional, default 0
    due_cents         optional, default total - paid; must equal total - paid
    payment_status    "paid" | "part_paid" | "unpaid" | "overdue"   optional, worked out from the amounts

seller (dict) TradeAPP's own details, read from settings by the caller (nothing is hard-coded here)
    legal_name, vat_number, registration_number    required
    address           a string (newlines allowed) or a list of lines
    email, phone      optional
    bank              optional dict: bank_name, account_holder, account_number, branch_code, account_type
    payment_note      optional extra instruction line

client (dict)
    name, vat_number (may be empty for a client not registered for VAT), address, billing_email
    dealerships       optional list of names: for a group payer, the dealerships this invoice covers

A document whose numbers do not add up raises InvoiceError: a wrong tax invoice is never issued."""
from __future__ import annotations

import asyncio
from decimal import Decimal, InvalidOperation
from io import BytesIO

import pdf_safety  # noqa: F401  installs the paragraph that survives stray markup: import before Paragraph is bound

from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import CondPageBreak, KeepTogether, Paragraph, Spacer, Table, TableStyle

from core import pdf_seal
from core.util import now_utc
from pdf_safety import white_label
from pdf_valuation.render import SealPanel, page_canvas, page_doc
from pdf_valuation.theme import (
    BORDER, CARD_BG, CONTENT_W_MM, DANGER, HALF_W_MM, HEADER_BG, HEADER_TEXT, INK, LINE, MUTED, OK,
    SECTION_GAP, WARN, data_table, esc, fmt_date, fmt_datetime, kv_table, page_title, section, side_by_side, small,
    styles, val_style,
)

DOCUMENT_NAME = "Tax Invoice"
_STATUS = {"paid": ("PAID", OK), "part_paid": ("PART PAID", WARN), "unpaid": ("UNPAID", INK),
           "overdue": ("OVERDUE", DANGER)}


class InvoiceError(ValueError):
    """The invoice cannot be drawn: a field is missing or the amounts do not add up. Nothing is built."""


def money(cents: int) -> str:
    """12345678 -> 'R 123 456.78'; -500 -> '-R 5.00'."""
    sign, cents = ("-", -cents) if cents < 0 else ("", cents)
    return f"{sign}R {cents // 100:,}.{cents % 100:02d}".replace(",", " ")


def _cents(source: dict, key: str, where: str) -> int:
    v = source.get(key)
    if isinstance(v, bool) or not isinstance(v, int):
        raise InvoiceError(f"{where} {key} must be whole cents.")
    return v


def _text(source: dict, key: str, where: str, required: bool = True) -> str:
    v = str(source.get(key) or "").strip()
    if required and not v:
        raise InvoiceError(f"{where} {key} is missing.")
    return v


def _quantity(q) -> str:
    try:
        d = Decimal(str(q))
    except InvalidOperation:
        raise InvoiceError(f"Quantity {q!r} is not a number.") from None
    return str(int(d)) if d == d.to_integral() else f"{d.normalize():f}"


def _para(text, style=val_style) -> Paragraph:
    """Our text from a caller: markup-safe, newlines kept."""
    lines = text if isinstance(text, (list, tuple)) else str(text or "").splitlines()
    return Paragraph("<br/>".join(esc(x.strip()) for x in lines if str(x).strip()) or "—", style)


def _period(a, b) -> str:
    return f"{fmt_date(a)} to {fmt_date(b)}"


def _check(invoice: dict, seller: dict, client: dict) -> dict:
    """Validate and normalise. Returns the numbers the document prints."""
    if str(invoice.get("currency") or "ZAR").upper() != "ZAR":
        raise InvoiceError("Only rand (ZAR) invoices can be drawn.")
    number = _text(invoice, "number", "Invoice")
    for k in ("issue_date", "due_date", "period_from", "period_to"):
        _text(invoice, k, "Invoice")
    for k in ("legal_name", "vat_number", "registration_number"):
        _text(seller, k, "Seller")
    _text(client, "name", "Client")
    lines = invoice.get("lines") or []
    if not lines:
        raise InvoiceError("An invoice needs at least one line.")
    total_lines = 0
    for i, ln in enumerate(lines, 1):
        _text(ln, "description", f"Line {i}")
        _quantity(ln.get("quantity"))
        _cents(ln, "unit_price_cents", f"Line {i}")
        total_lines += _cents(ln, "amount_cents", f"Line {i}")
    subtotal, vat, total = (_cents(invoice, k, "Invoice") for k in ("subtotal_cents", "vat_cents", "total_cents"))
    paid = _cents(invoice, "paid_cents", "Invoice") if "paid_cents" in invoice else 0
    due = _cents(invoice, "due_cents", "Invoice") if "due_cents" in invoice else total - paid
    if total_lines != subtotal:
        raise InvoiceError("The lines do not add up to the subtotal.")
    if subtotal + vat != total:
        raise InvoiceError("Subtotal plus VAT does not equal the total.")
    if total - paid != due:
        raise InvoiceError("Total less amount paid does not equal the amount due.")
    status = str(invoice.get("payment_status") or "").lower() or (
        "paid" if due <= 0 else "part_paid" if paid > 0 else "unpaid")
    return {"number": number, "subtotal": subtotal, "vat": vat, "total": total, "paid": paid, "due": due,
            "status": status, "rate": invoice.get("vat_rate_percent", 15)}


# ---- the sections ----

def _style(size, leading, colour=INK, bold=False, align=0) -> ParagraphStyle:
    return ParagraphStyle("inv", parent=styles["Normal"], fontName="Helvetica-Bold" if bold else "Helvetica",
                          fontSize=size, leading=leading, textColor=colour, alignment=align, wordWrap="CJK")


def _summary_card(invoice: dict, n: dict):
    """The opening card: invoice number and dates on the left, the amount due and its status on the right."""
    label = _style(7, 11, MUTED, bold=True)
    status_text, status_colour = _STATUS.get(n["status"], (n["status"].replace("_", " ").upper(), INK))
    left = [Paragraph("TAX INVOICE", label), Paragraph(esc(n["number"]), _style(17, 22, bold=True)),
            Paragraph(f"Issued <b>{esc(fmt_date(invoice['issue_date']))}</b>", _style(8.5, 13, MUTED)),
            Paragraph(f"Due <b>{esc(fmt_date(invoice['due_date']))}</b>", _style(8.5, 13, MUTED)),
            Paragraph(f"Billing period {esc(_period(invoice['period_from'], invoice['period_to']))}",
                      _style(8.5, 13, MUTED))]
    right = [Paragraph("AMOUNT DUE", _style(7, 11, MUTED, bold=True, align=2)),
             Paragraph(esc(money(n["due"])), _style(17, 22, bold=True, align=2)),
             Paragraph(status_text, _style(8.5, 13, status_colour, bold=True, align=2)),
             Paragraph(f"Total incl. VAT {esc(money(n['total']))}", _style(8.5, 13, MUTED, align=2))]
    t = Table([[left, right]], colWidths=[(CONTENT_W_MM - 62) * mm, 62 * mm])
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), CARD_BG), ("BOX", (0, 0), (-1, -1), 0.6, BORDER),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 12), ("RIGHTPADDING", (0, 0), (-1, -1), 12),
        ("TOPPADDING", (0, 0), (-1, -1), 11), ("BOTTOMPADDING", (0, 0), (-1, -1), 12),
    ]))
    return t


def _parties(seller: dict, client: dict):
    srows = [("Name", seller["legal_name"].strip()), ("Address", _para(seller.get("address"))),
             ("VAT number", seller["vat_number"].strip()), ("Registration no.", seller["registration_number"].strip())]
    srows += [(k, seller[key].strip()) for k, key in (("Email", "email"), ("Phone", "phone"))
              if str(seller.get(key) or "").strip()]
    crows = [("Name", client["name"].strip()), ("Address", _para(client.get("address"))),
             ("VAT number", str(client.get("vat_number") or "").strip() or "Not a VAT vendor"),
             ("Email", str(client.get("billing_email") or "").strip())]
    w = HALF_W_MM
    return side_by_side([section("From", w), kv_table(srows, w, 30)],
                        [section("Bill to", w), kv_table([r for r in crows if r[1] != ""], w, 30)])


def _lines_table(lines: list):
    rows = []
    for ln in lines:
        desc = esc(white_label(ln["description"]))  # a line never names a data supplier, whatever it was sent
        if ln.get("period_from") and ln.get("period_to"):
            desc += f'<br/><font size="7" color="#888888">{esc(_period(ln["period_from"], ln["period_to"]))}</font>'
        rows.append([Paragraph(desc, val_style), _quantity(ln["quantity"]), money(ln["unit_price_cents"]),
                     money(ln["amount_cents"])])
    return data_table(["Description", "Qty", "Unit price excl. VAT", "Amount excl. VAT"], rows,
                      [86, 18, 39, 39], right=(1, 2, 3))


def _totals(n: dict):
    w, label_w = HALF_W_MM, 46
    def right(text, bold=False, size=8.5, colour=INK):
        return Paragraph(esc(text), _style(size, size + 3, colour, bold=bold, align=2))
    rows = [[Paragraph("Subtotal excl. VAT", _style(8.5, 11.5, MUTED)), right(money(n["subtotal"]))],
            [Paragraph(f"VAT {n['rate']}% on {esc(money(n['subtotal']))}", _style(8.5, 11.5, MUTED)),
             right(money(n["vat"]))],
            [Paragraph("Total incl. VAT", _style(8.5, 11.5, bold=True)), right(money(n["total"]), bold=True)],
            [Paragraph("Amount paid", _style(8.5, 11.5, MUTED)), right(money(-n["paid"] if n["paid"] else 0))],
            [Paragraph("AMOUNT DUE", _style(9, 12, HEADER_TEXT, bold=True)),
             right(money(n["due"]), bold=True, size=11, colour=HEADER_TEXT)]]
    t = Table(rows, colWidths=[label_w * mm, (w - label_w) * mm], hAlign="LEFT")
    t.setStyle(TableStyle([
        ("LINEBELOW", (0, 0), (-1, 3), 0.4, LINE), ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("TOPPADDING", (0, 0), (-1, -1), 4.5), ("BOTTOMPADDING", (0, 0), (-1, -1), 4.5),
        ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0),
        ("BACKGROUND", (0, 4), (-1, 4), HEADER_BG), ("LEFTPADDING", (0, 4), (0, 4), 8), ("RIGHTPADDING", (1, 4), (1, 4), 8),
        ("TOPPADDING", (0, 4), (-1, 4), 7), ("BOTTOMPADDING", (0, 4), (-1, 4), 7),
    ]))
    return t


def _payment_and_totals(seller: dict, n: dict) -> list:
    """How to pay (left) beside the totals (right): the VAT rate and the taxable amount are in the VAT line."""
    w = HALF_W_MM
    if n["due"] <= 0:
        left, note = [Paragraph("This invoice is paid in full. Thank you.", val_style)], ""
    else:
        bank = seller.get("bank") or {}
        rows = [(label, str(bank[k]).strip()) for label, k in (
            ("Bank", "bank_name"), ("Account holder", "account_holder"), ("Account number", "account_number"),
            ("Branch code", "branch_code"), ("Account type", "account_type")) if str(bank.get(k) or "").strip()]
        rows.append(("Payment reference", Paragraph(f"<b>{esc(n['number'])}</b>", val_style)))
        left = [kv_table(rows, w, 34)]
        note = (f"Pay {esc(money(n['due']))} by EFT and use the invoice number as the payment reference, so that "
                "your payment can be matched to this invoice. " + esc(str(seller.get("payment_note") or "").strip()))
    out = [KeepTogether([side_by_side([section("How to pay", w), *left], [section("Totals", w), _totals(n)])])]
    return out + ([Spacer(1, 8), Paragraph(note.strip(), small)] if note else [])


def _story(invoice: dict, seller: dict, client: dict, n: dict) -> list:
    count = len(invoice["lines"])
    charges = section("Charges", note=f"{count} line{'s' if count != 1 else ''}")
    charges.keepWithNext = 0  # a long table may start on this page; CondPageBreak keeps the heading with its first rows
    story = [page_title(DOCUMENT_NAME), _summary_card(invoice, n), _parties(seller, client),
             CondPageBreak(35 * mm), charges, _lines_table(invoice["lines"]), *_payment_and_totals(seller, n)]
    covered = [str(d).strip() for d in client.get("dealerships") or [] if str(d).strip()]
    if covered:
        story += [section("Dealerships covered", note=f"{len(covered)}"),
                  Paragraph("  ·  ".join(esc(d) for d in covered), val_style)]
    return story


def _build(invoice: dict, seller: dict, client: dict, sealed: bool):
    n = _check(invoice, seller, client)
    buf = BytesIO()
    doc = page_doc(buf, f"{DOCUMENT_NAME} {n['number']}", DOCUMENT_NAME)
    story = _story(invoice, seller, client, n)
    panel = SealPanel(n["number"], fmt_datetime(now_utc())) if sealed else None
    story[-1:] = [KeepTogether([story[-1], Spacer(1, SECTION_GAP), *([panel] if panel else [])])]
    footer = (f"{seller['legal_name'].strip()}  ·  VAT {seller['vat_number'].strip()}  ·  Reg. "
              f"{seller['registration_number'].strip()}" + ("  ·  Digitally sealed" if sealed else ""))
    canvas = page_canvas(f"TAX INVOICE  ·  {n['number']}", client["name"].strip()[:60], footer)
    doc.build(story, canvasmaker=canvas)
    return buf.getvalue(), panel


def build_tax_invoice_pdf(invoice: dict, seller: dict, client: dict) -> bytes:
    """The unsealed invoice (no seal panel on it). Sync and CPU-only: run it in a thread."""
    return _build(invoice, seller, client, sealed=False)[0]


async def render_tax_invoice_pdf(invoice: dict, seller: dict, client: dict) -> bytes:
    """The invoice as it is stored: built off the event loop and certified, like the Trust Report. Fails closed: a
    server that must seal never builds an unsealed invoice, and an unusable certificate raises SealError. Where
    sealing is allowed to be off (local development, tests), the invoice is unsealed and says nothing of a seal."""
    if pdf_seal.required():
        raise pdf_seal.SealError("This server must seal its invoices and no sealing certificate is configured.")
    pdf, panel = await asyncio.to_thread(_build, invoice, seller, client, pdf_seal.signer() is not None)
    if panel is None:
        return pdf
    if panel.box is None:
        raise pdf_seal.SealError("The seal panel was not drawn.")
    return await pdf_seal.seal(pdf, page=panel.page or 0, box=panel.box)
