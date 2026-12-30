"""Billing emails (#872), queued through the notify outbox (core.notify_outbox) inside the change they report, so each is
sent once (its key) and never lost to a crash. The communication layer (#866) will take these over.

- To the client (its billing email and its dealerships' managers): invoice due, overdue, on hold, reinstated, payment
  received, payment reversed.
- To the owner (BILLING_ADMIN_EMAIL): payments received, overdue and on-hold accounts, a missed-charge check, and the
  daily summary when there is something in it.

Amounts are in rands with the VAT shown, dates and times in SAST. Plain words only: no supplier is named."""
from __future__ import annotations

import hashlib
import html
from datetime import date, datetime

from core import notify_outbox
from core.db import db
from core.util import SAST

from billing import clients, config, suspension

KINDS = {
    "issued": "Your TradeApp invoice {number}",
    "due": "Your TradeApp invoice {number} is due today",
    "overdue": "Your TradeApp invoice {number} is overdue",
    "suspended": "Your TradeApp account is on hold",
    "reinstated": "Your TradeApp account is active again",
    "paid": "Payment received for TradeApp invoice {number}",
    "reversed": "Payment reversed on TradeApp invoice {number}",
}


def rands(cents: int | None) -> str:
    return f"R{(cents or 0) / 100:,.2f}"


def sast(ts: str | None) -> str:
    """An ISO time as SAST, e.g. "11 Dec 2026, 14:05 SAST"; a plain date as "7 Dec 2026"."""
    if not ts:
        return ""
    if len(ts) == 10:
        d = date.fromisoformat(ts)
        return f"{d.day} {d:%b %Y}"
    t = datetime.fromisoformat(ts).astimezone(SAST)
    return f"{t.day} {t:%b %Y, %H:%M} SAST"


def _amount(inv: dict) -> str:
    return f"{rands(inv.get('total_cents'))} (including VAT of {rands(inv.get('vat_cents'))})"


def part_paid(inv: dict) -> str:
    """" We have received R50.00, so R65.00 is still due." once part of an open invoice is paid; empty before."""
    paid = int(inv.get("paid_cents") or 0)
    return f" We have received {rands(paid)}, so {rands(inv['total_cents'] - paid)} is still due." if paid else ""


async def client_recipients(payer: str) -> list[str]:
    """The payer's billing email and the managers of its dealerships, each once."""
    emails = [(await clients.payer_details(payer))["customer"].get("email")]
    ids = await suspension.payer_dealerships(payer)
    managers = await db.users.find({"role": "dealer", "dealership_id": {"$in": ids},
                                    "$or": [{"is_manager": True}, {"is_pricing_agent": True}]},
                                   {"_id": 0, "email": 1, "active": 1, "deleted_at": 1, "archived_at": 1}).to_list(200)
    emails += [m.get("email") for m in managers if m.get("active") is not False and not m.get("deleted_at") and not m.get("archived_at")]
    out = []
    for e in emails:
        e = (e or "").strip().lower()
        if e and clients.EMAIL.match(e) and e not in out:
            out.append(e)
    return out


def _key(kind: str, ref: str, to: str) -> str:
    return f"billing:{kind}:{ref}:{hashlib.sha256(to.encode()).hexdigest()[:12]}"  # no address in the key


def _page(*paras: str) -> str:
    return "".join(f"<p>{p}</p>" for p in paras)


def _how_to_pay() -> str:
    details = config.payment_details()
    return f"How to pay: {html.escape(details)}" if details else "Contact TradeApp for payment instructions."


async def to_client(kind: str, payer: str, inv: dict | None, ref: str) -> int:
    """Queue one client notice per recipient. `ref` makes it once only (an invoice id, a hold time)."""
    number = html.escape(str((inv or {}).get("number") or ""))
    subject = KINDS[kind].format(number=(inv or {}).get("number") or "")
    if kind == "issued":  # sent once its tax invoice PDF is stored (invoice_docs), so the download is there
        gone = payer.startswith("grp-") and (await clients.group_of(payer)).get("deleted")  # nobody can open it: see below
        body = _page(f"Your invoice {number} for {_amount(inv)} is ready. It is due on {sast(inv.get('due_date'))}.",
                     "TradeApp will send you the tax invoice." if gone else
                     "Managers can view and download the tax invoice in TradeApp, under Profile, Billing.", _how_to_pay())
        if gone:
            await to_owner("deleted-group-invoice", ref, f"Send invoice {inv.get('number')} to the client", [
                f"{payer}: this dealer group was deleted, so none of its managers can open invoice {inv.get('number')} in the "
                "app. Download it under Billing, Invoices, and send it to them."])
    elif kind == "due":
        body = _page(f"Invoice {number} for {_amount(inv)} is due today, {sast(inv.get('due_date'))}.{part_paid(inv)}", _how_to_pay())
    elif kind == "overdue":
        body = _page(f"Invoice {number} for {_amount(inv)} was due on {sast(inv.get('due_date'))} and is "
                     f"{'not paid in full yet' if inv.get('paid_cents') else 'still unpaid'}.{part_paid(inv)}",
                     f"If it is not paid within {config.SUSPEND_AFTER_DUE_DAYS - config.REMIND_AFTER_DUE_DAYS} days, your "
                     "account will be put on hold: you will still be able to view your vehicles and invoices, but not "
                     "submit vehicles, order reports, give cover or download reports.", _how_to_pay())
    elif kind == "suspended":
        why = f" for invoice {number} ({_amount(inv)})" if inv else ""
        body = _page(f"Your account is on hold{why}.{part_paid(inv or {})}", "You can still sign in and view your vehicles and invoices. You can't "
                     "submit vehicles, order reports, give cover or download reports until it is paid.", _how_to_pay())
    elif kind == "reinstated":
        body = _page("Thank you. Your account is active again, and everything is available as before.")
    elif kind == "reversed":
        owed = inv["total_cents"] - inv["paid_cents"] if inv.get("state") == "open" else 0
        taken = inv.get("_credits")
        body = _page(f"We told you that we received {rands(inv['_payment']['amount_cents'])} for invoice {number}. That payment "
                     "was recorded by mistake, so we have reversed it.",
                     *([f"{taken} {'credit' if taken == 1 else 'credits'} that came with it {'has' if taken == 1 else 'have'} "
                        "been taken off your balance."] if taken else []),
                     *([f"{rands(owed)} is due on this invoice.", _how_to_pay()] if owed else []))
    else:  # paid
        body = _page(f"We received {rands(inv.get('_paid_now'))} for invoice {number} ({_amount(inv)}).",
                     "The invoice is now paid in full." if inv.get("state") == "paid"
                     else f"{rands(inv.get('total_cents', 0) - inv.get('paid_cents', 0))} is still due.")
    n = 0
    for to in await client_recipients(payer):
        n += await notify_outbox.enqueue(_key(kind, ref, to), "email", to, {"subject": subject[:120], "html": body})
    return n


async def to_owner(kind: str, ref: str, subject: str, lines: list[str]) -> bool:
    to = config.admin_email()
    if not to:
        return False
    body = "".join(f"<p>{html.escape(line)}</p>" for line in lines)
    return await notify_outbox.enqueue(f"billing:owner:{kind}:{ref}", "email", to, {"subject": subject[:120], "html": body})
