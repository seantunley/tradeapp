/** Billing for dealers (#887): what the server's /api/billing routes send (backend/billing/api.py), and who sees it. */
import type { User } from "@/src/context/AuthContext";
import { sastDate } from "@/src/utils/sast";

export type Invoice = {
  id: string; number?: string | null; issuing_date?: string | null; due_date?: string | null;
  subtotal_cents?: number; vat_cents?: number; total_cents?: number; paid_cents?: number;
  state?: "open" | "paid" | "void"; paid_at?: string | null;
  /** Set once the sealed tax invoice PDF is stored (#864): only then is it offered for download. */
  pdf_at?: string | null;
  /** A credit invoice (#1479): the credits it adds once it is paid. */
  credits?: number | null;
};

/** Prepaid credits (#1479): the payer's balance, the bundles on offer, and the latest movements. */
export type CreditBundle = { id: string; name: string; credits: number; price_cents: number };
export type CreditMove = { kind: "purchase" | "use" | "adjust"; delta: number; balance: number; at: string; name?: string | null };
export type CreditRequest = { id: string; name: string; credits: number; price_cents: number; at: string; state: string };
export type Credits = { available: boolean; balance: number; bundles: CreditBundle[]; history: CreditMove[]; requests: CreditRequest[] };

/** What a movement was, in plain words: "Bought", "Adjusted by TradeAPP", or the report it paid for. */
export const moveLabel = (m: CreditMove) =>
  m.kind === "purchase" ? "Bought" : m.kind === "adjust" ? "Adjusted by TradeApp" : m.name || "Report";
export type InvoiceLine = { name?: string | null; units?: number | null; amount_cents?: number | null; vat_cents?: number | null };
export type InvoiceDetail = Invoice & { lines?: InvoiceLine[] };
export type Account = {
  on_hold: boolean; message: string | null; how_to_pay: string | null;
  outstanding: { id: string; number?: string | null; due_date?: string | null; total_cents: number; paid_cents?: number; due_cents: number }[];
};

/** Managers and group managers only (owner, 11 Dec 2026); the server refuses everyone else (403). */
export const canSeeBilling = (u: User | null | undefined) =>
  u?.role === "dealer" && !!((u.is_manager ?? u.is_pricing_agent) || (u as User & { dealer_group_id?: string | null }).dealer_group_id || u.dealer_group);

/** What has been paid: all of it once the invoice is marked paid (in Lago, perhaps before every payment is recorded). */
export const paidOf = (i: Invoice) => (i.state === "paid" ? Math.max(i.total_cents ?? 0, i.paid_cents ?? 0) : (i.paid_cents ?? 0));
export const balance = (i: Invoice) => Math.max(0, (i.total_cents ?? 0) - paidOf(i));

/** Paid, Overdue (open past its due date, the 7th, in SAST), Part paid, or Unpaid. */
export function invoiceStatus(i: Invoice, today = sastDate(new Date())): { label: string; tone: "green" | "red" | "amber" | "dim" } {
  if (i.state === "paid" || balance(i) === 0) return { label: "Paid", tone: "green" };
  if (i.due_date && i.due_date < today) return { label: "Overdue", tone: "red" };
  if ((i.paid_cents ?? 0) > 0) return { label: "Part paid", tone: "amber" };
  return { label: "Unpaid", tone: "dim" };
}

/** What the account's outstanding invoices are now: the invoice list is read again only when this changes. */
export const outstandingStamp = (a: Account | null | undefined) =>
  a ? `${a.on_hold}|${(a.outstanding ?? []).map((o) => `${o.id}:${o.due_cents}`).join(",")}` : null;
