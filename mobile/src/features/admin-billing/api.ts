/** The billing admin API's shapes (backend/billing/routes.py and api.py) and one read hook for the tabs. */
import { useCallback, useState } from "react";
import { apiFetch } from "@/src/api";
import type { AddressLines } from "@/src/features/dealers/addressLines";
import { useLoadOnOpen } from "@/src/hooks/useLoadOnOpen";

/** `credit_price`: whole credits that pay for the item instead of rands, 0 for never (#1479). */
export type Item = { code: string; name: string; enabled: boolean; price_cents: number; credit_price: number };
/** Prepaid credits (#1479): the bundles managers may buy, each payer's balance, and invoices asked for but not yet issued. */
export type CreditBundle = { id?: string; name: string; credits: number; price_cents: number; enabled: boolean };
export type CreditRequest = {
  id: string; payer: string; payer_name?: string; name: string; credits: number; price_cents: number; at: string;
  state: "requested" | "issuing" | "refused"; error?: string | null;
  /** It was refused, or never sent to Lago, so nothing invoices it any more (#1615). */
  cancellable?: boolean;
};
/** `move_to`: this payer no longer pays for any dealership, so its credits can't be used until they are moved to who pays
 *  now (#1499). `name` comes with it, as a deleted group is on no other list. */
export type CreditBalance = {
  payer: string; balance: number; updated_at?: string | null; name?: string; move_to?: { payer: string; name: string }[];
};
export type AdminCredits = { bundles: CreditBundle[]; balances: CreditBalance[]; requests: CreditRequest[] };
export type Items = {
  subscription_cents: number; items: Item[]; currency?: string; vat_percent?: number;
  lago_synced_at?: string | null; lago_pending?: boolean;
};
export type Client = {
  id: string; kind: "group" | "dealership"; name?: string | null; dealerships: { id: string; name?: string | null }[];
  payer_mode: "group" | "dealership"; billing_email?: string | null; vat_no?: string | null;
  overrides: Record<string, number>; active: boolean; started_at?: string | null; stopped_at?: string | null;
  payers: string[]; lago_error?: string | null;
  /** Those of its payers that are on hold (#1615). */
  on_hold?: string[];
  /** A group's billing address, for its tax invoices (#1499). A dealership's is on its own record. */
  address_lines?: Partial<AddressLines> | null;
  /** Still billed, but its dealership is in a group now or its group was deleted: it can only be stopped (#1499). */
  left_over?: boolean;
};
export type InvoiceState = "open" | "paid" | "void";
/** `payer_name`: a group payer's, as a deleted group is on no other list (#1499). */
export type Invoice = {
  id: string; number?: string; payer: string; payer_name?: string; issuing_date?: string; due_date?: string | null;
  period_from?: string | null; period_to?: string | null; subtotal_cents: number; vat_cents: number; total_cents: number;
  paid_cents?: number; state: InvoiceState; currency?: string; paid_at?: string | null;
  /** The sealed tax invoice PDF (#864): when it was stored, or why it couldn't be built. */
  pdf_at?: string | null; pdf_error?: string | null;
  /** Payments taken back (#1615). */
  reversed_payments?: ReversedPayment[];
};
export type InvoiceLine = { name: string; units: number; amount_cents: number; vat_cents: number };
export type Payment = { id: string; amount_cents: number; paid_on: string; reference: string; by?: string | null; at?: string | null };
export type ReversedPayment = Payment & { reversed_at: string; reason: string };
export type Hold = { id: string; payer_name?: string; active: boolean; reason?: string; invoice_id?: string | null; since?: string | null; by?: string | null };
export type InvoiceDetail = { invoice: Invoice & { lines?: InvoiceLine[] }; payments: Payment[]; hold: Hold | null;
  /** What reversing a payment undoes besides its amount, as the server decides it (invoices.if_reversed). */
  reversal?: Reversal };
export type Reversal = { reopens: boolean; credits: number | null; hold: boolean };
export type OverdueRow = Invoice & { days_overdue: number; hold_on?: string | null; on_hold: boolean };
export type Overdue = { invoices: OverdueRow[]; holds: Hold[] };
export type SyncStatus = {
  enabled: boolean; last_pass_at?: string | null; last_done_at?: string | null; last_pass_ok?: boolean | null; circuit?: string;
  last_error?: string | null;
  sent?: number; duplicates?: number; rejected?: number; reconciled?: number; pending?: number; rejected_now?: number;
  last_reconciled_at?: string | null;
};

export type BalanceLine = { name: string; units: number; amount_cents: number; vat_cents: number | null };
export type BalanceMonth =
  | { state: "ok"; from: string; to: string; lines: BalanceLine[]; subtotal_cents: number; vat_cents: number; total_cents: number }
  | { state: "none" | "unavailable" | "not_in_lago" | "final_invoice_due" | "loading" };
/** `total_cents` is null when the month couldn't be read, or a final invoice of an ended subscription hasn't arrived
 *  (`complete` false): never shown as a zero. */
export type Balance = {
  payer: string; name: string; open_invoices: number; unpaid_cents: number; overdue_cents: number; month: BalanceMonth;
  month_known: boolean; complete: boolean; total_cents: number | null; known_cents: number; charges_waiting: number;
  final_invoices_due: number; price_change_pending: boolean;
  /** Charges Lago can't bill any more, which the owner was asked to invoice by hand (#1499). */
  by_hand?: { id: string; name: string; at?: string | null }[];
};
export type BalancesSummary = {
  unpaid_cents: number; overdue_cents: number; month_known_cents: number; known_cents: number; complete: boolean;
  incomplete_payers: number; months_unknown: number; charges_waiting: number; final_invoices_due: number;
  last_sync_done_at?: string | null;
  last_sync_ok?: boolean | null;
};
export type Balances = {
  as_of: string; currency: string; vat_percent: string; cache_seconds: number; refreshing?: boolean; payers: Balance[]; summary: BalancesSummary;
};

export const BASE = "/api/admin/billing";

/** The client's name from the client list, else the one that came with the row, else its id. */
export const payerName = (names: Record<string, string>, r: { payer: string; payer_name?: string }) =>
  names[r.payer] || r.payer_name || r.payer;

export const dueOf = (inv: Pick<Invoice, "total_cents" | "paid_cents">) => inv.total_cents - (inv.paid_cents || 0);

/** The routes exist only while billing is switched on: a 404 means it is off on this server. */
export const billingOff = (e: any) => e?.status === 404;

export function send(path: string, method: "PUT" | "PATCH" | "POST", body?: object) {
  return apiFetch(`${BASE}${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
}

/** `error` with `data`: the last read failed and `data` is older (ReadFailed says so). `from`: the path `data` answers.
 *  `show` puts a save's own answer on screen, so a saved change never waits for, or is undone by, another read (#1499). */
export type BillingRead<T> = {
  data: T | null; from: string | null; error: { message: string; off: boolean } | null; loading: boolean;
  reload: () => Promise<void>; show: (data: T) => void;
};

/** One GET, made when the tab opens and again when `path` changes; `reload` reads it again. */
export function useBillingRead<T>(path: string | null, revision = 0): BillingRead<T> {
  const [read, setRead] = useState<{ data: T | null; from: string | null }>({ data: null, from: null });
  const [error, setError] = useState<{ message: string; off: boolean } | null>(null);
  const request = useCallback(
    () => {
      void revision; // A new revision cancels the previous read via useLoadOnOpen.
      return path ? (apiFetch(`${BASE}${path}`) as Promise<T>) : Promise.resolve(null as T);
    },
    [path, revision],
  );
  const apply = useCallback((d: T) => { setRead({ data: d, from: path }); setError(null); }, [path]);
  const fail = useCallback((e: any) => setError({ message: e?.message || "Couldn't load billing.", off: billingOff(e) }), []);
  const loading = useLoadOnOpen(request, { apply, fail });
  const reload = useCallback(() => request().then(apply, fail), [request, apply, fail]);
  return { ...read, error, loading, reload, show: apply };
}
