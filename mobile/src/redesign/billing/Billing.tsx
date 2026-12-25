/**
 * Billing for managers (#887): the on-hold banner, and the dealership's invoices in Profile with each one's lines,
 * VAT and totals. The words about the hold and how to pay are the server's own (backend/billing/config.py).
 */
import React, { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";

import { toast } from "@/src/components/feedback/toast";
import { openGuardedPdf } from "@/src/utils/guardedPdf";

import { TYPE } from "../fonts";
import { cents, dayMonthYear } from "../format";
import { Sheet } from "../Sheet";
import { DTable, type Col } from "../Table";
import { C, useDesk } from "../tokens";
import { Btn, Callout, Empty, KV, Panel, Row, Rows, Tag } from "../ui";
import { balance, invoiceStatus, moveLabel, paidOf, type Account, type Invoice, type InvoiceDetail } from "./model";
import { useBillingAccount, useCredits, type Invoices } from "./useBilling";

/** Shown only while the account is on hold. */
export function HoldBanner({ account }: { account: Account | null | undefined }) {
  if (!account?.on_hold) return null;
  return (
    <Callout lead="Account on hold" testID="billing-hold">
      <View role="alert" style={{ gap: 6 }}>
        {account.message ? <Text style={[TYPE.textSm, { color: C.white }]}>{account.message}</Text> : null}
        {account.how_to_pay ? <Text selectable style={[TYPE.textSm, { color: C.sand }]} testID="billing-how-to-pay">{account.how_to_pay}</Text> : null}
      </View>
    </Callout>
  );
}

/** The banner reading the account itself, for screens that show nothing else of billing (Home). */
export function AccountHold() {
  return <HoldBanner account={useBillingAccount().data} />;
}

const StatusTag = ({ inv }: { inv: Invoice }) => {
  const st = invoiceStatus(inv);
  return <Tag label={st.label} tone={st.tone} />;
};

const COLUMNS: Col<Invoice>[] = [
  { key: "number", label: "Invoice", flex: 1.2, render: (i) => <Text style={[TYPE.textMd, { color: C.white }]}>{i.number || "—"}</Text> },
  { key: "issued", label: "Issued", flex: 1, sortValue: (i) => i.issuing_date, render: (i) => <Text style={[TYPE.textMd, { color: C.sand }]}>{dayMonthYear(i.issuing_date)}</Text> },
  { key: "due", label: "Due", flex: 1, sortValue: (i) => i.due_date, render: (i) => <Text style={[TYPE.textMd, { color: C.sand }]}>{dayMonthYear(i.due_date)}</Text> },
  { key: "total", label: "Total", flex: 1, align: "right", render: (i) => <Text style={[TYPE.textMd, { color: C.white }]}>{cents(i.total_cents)}</Text> },
  { key: "paid", label: "Paid", flex: 1, align: "right", render: (i) => <Text style={[TYPE.textMd, { color: C.sand }]}>{cents(paidOf(i))}</Text> },
  { key: "balance", label: "Balance", flex: 1, align: "right", render: (i) => <Text style={[TYPE.textMd, { color: C.white }]}>{cents(balance(i))}</Text> },
  { key: "status", label: "Status", width: 110, render: (i) => <StatusTag inv={i} /> },
];

const signed = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : "0");

/** Credits (#1479): the payer's balance, the bundles a manager can ask an invoice for, credit invoices to download, and
 *  the latest movements. Hidden when the server offers none of it. */
function CreditsPanel({ invoices, onOpen }: { invoices: Invoice[] | null; onOpen: (i: Invoice) => void }) {
  const credits = useCredits();
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const d = credits.data;
  const bought = (invoices ?? []).filter((i) => i.credits);
  if (credits.error && !d) {
    return (
      <Panel title="Credits" testID="billing-credits">
        <View style={{ gap: 8, alignItems: "flex-start" }}>
          <Text role="alert" style={{ color: C.sand }}>Couldn’t load your credits.</Text>
          <Btn small label="Retry" onPress={credits.retry} testID="credits-retry" />
        </View>
      </Panel>
    );
  }
  if (!d?.available || (!d.bundles.length && !d.balance && !d.history.length && !d.requests.length && !bought.length)) return null;
  const ask = async (id: string) => {
    setBusy(true);
    try {
      await credits.request(id);
      setConfirm(null);
      toast.success("Invoice requested", "Your tax invoice appears under Invoices shortly. The credits are added once it is paid.");
    } catch (e) {
      toast.error("Couldn't request the invoice", e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Panel title="Credits" testID="billing-credits">
      <KV items={[["Balance", `${d.balance} ${d.balance === 1 ? "credit" : "credits"}`]]} />
      <Text style={[TYPE.textSm, { color: C.sand }]}>
        Credits pay for reports and the Trust Report fee first. When they run out, charges go on your monthly invoice.
      </Text>
      {d.bundles.length ? (
        <Rows>
          {d.bundles.map((b) => (
            <Row key={b.id} testID={`credits-bundle-${b.id}`}
              label={`${b.name} · ${b.credits} credits`}
              value={(
                <View style={{ alignItems: "flex-end", gap: 6 }}>
                  <Text style={[TYPE.textMd, { color: C.white }]}>{`${cents(b.price_cents)} excl. VAT`}</Text>
                  {confirm === b.id ? (
                    <View style={{ flexDirection: "row", gap: 8 }}>
                      <Btn small label="Cancel" onPress={() => setConfirm(null)} disabled={busy} testID={`credits-cancel-${b.id}`} />
                      <Btn small kind="primary" label={busy ? "Requesting…" : "Confirm"} onPress={() => ask(b.id)} disabled={busy}
                        testID={`credits-confirm-${b.id}`} />
                    </View>
                  ) : (
                    <Btn small label="Request invoice" onPress={() => setConfirm(b.id)} disabled={busy} testID={`credits-request-${b.id}`} />
                  )}
                </View>
              )} />
          ))}
        </Rows>
      ) : null}
      {d.requests.length || bought.length ? (
        <Rows>
          {d.requests.map((r) => (
            <Row key={r.id} compact testID={`credits-waiting-${r.id}`} label={`${r.name} · ${r.credits} credits`} value="Invoice being prepared" />
          ))}
          {bought.map((i) => (
            <Row key={i.id} compact onPress={() => onOpen(i)} testID={`credits-invoice-${i.id}`}
              label={`Invoice ${i.number || "—"} · ${i.credits} credits`} value={<StatusTag inv={i} />} />
          ))}
        </Rows>
      ) : null}
      {d.history.length ? (
        <Rows>
          {d.history.slice(0, 8).map((m, n) => (
            <Row key={n} compact label={`${moveLabel(m)} · ${dayMonthYear(m.at)}`} value={signed(m.delta)} />
          ))}
        </Rows>
      ) : null}
    </Panel>
  );
}

/** Profile's Billing section: credits (#1479), the hold (if any), then every invoice, newest first; one opens in a sheet. */
export function BillingPanel({ account, invoices }: { account: Account; invoices: Invoices }) {
  const desk = useDesk();
  const [open, setOpen] = useState<Invoice | null>(null);
  const { show } = invoices;
  useEffect(show, [show]);
  const rows = invoices.rows;
  return (
    <>
      <CreditsPanel invoices={rows} onOpen={setOpen} />
      <Panel title="Invoices" testID="billing-invoices" style={{ flexGrow: 1 }}>
        <HoldBanner account={account} />
        {invoices.error ? (
          <View style={{ gap: 8, alignItems: "flex-start" }}>
            <Text role="alert" style={{ color: C.sand }}>Couldn’t load your invoices.</Text>
            <Btn small label="Retry" onPress={invoices.retry} testID="billing-retry" />
          </View>
        ) : null}
        {!rows ? (invoices.error ? null : <Text role="status" style={{ color: C.sand }}>Loading invoices…</Text>)
          : !rows.length ? <Empty text="No invoices yet." testID="billing-empty" />
          : desk ? <DTable flat label="Invoices" columns={COLUMNS} rows={rows} rowKey={(i) => i.id} onOpen={setOpen} testID="billing-table" />
          : (
            <Rows>
              {rows.map((i) => (
                <Row key={i.id} onPress={() => setOpen(i)} testID={`billing-row-${i.id}`}
                  label={(
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={[TYPE.textMd, { color: C.white }]}>{i.number || "Invoice"}</Text>
                      <Text style={[TYPE.textSm, { color: C.sand }]}>{`Issued ${dayMonthYear(i.issuing_date)} · Due ${dayMonthYear(i.due_date)}`}</Text>
                      <Text style={[TYPE.textSm, { color: C.sand }]}>{`Total ${cents(i.total_cents)} · Paid ${cents(paidOf(i))}`}</Text>
                    </View>
                  )}
                  value={(
                    <View style={{ alignItems: "flex-end", gap: 4 }}>
                      <Text style={[TYPE.textMd, { color: C.white }]}>{cents(balance(i))}</Text>
                      <StatusTag inv={i} />
                    </View>
                  )} />
              ))}
            </Rows>
          )}
      </Panel>
      <InvoiceSheet invoice={open} load={invoices.detail} onClose={() => setOpen(null)} />
    </>
  );
}

const units = (n?: number | null) => (n && n !== 1 ? ` × ${Number(n.toFixed(2))}` : "");

function InvoiceSheet({ invoice, load, onClose }: { invoice: Invoice | null; load: Invoices["detail"]; onClose: () => void }) {
  const [got, setGot] = useState<{ id: string; detail?: InvoiceDetail; failed?: boolean } | null>(null);
  const id = invoice?.id;
  useEffect(() => {
    if (!id) return;
    let live = true;
    load(id).then((detail) => { if (live) setGot({ id, detail }); }, () => { if (live) setGot({ id, failed: true }); });
    return () => { live = false; };
  }, [id, load]);
  const d = got?.id === id ? got?.detail : undefined;
  const inv = d ?? invoice;
  const [busy, setBusy] = useState(false);
  const open = useRef(id); // the invoice on screen now: a download for one closed or swapped meanwhile says nothing
  useEffect(() => { open.current = id; }, [id]);
  const download = () => {
    if (!inv?.id || busy) return;
    const was = inv.id;
    const isCurrent = () => open.current === was;
    setBusy(true);
    // "download" on every platform: the phone gets the share sheet with the file, with no download grant needed.
    openGuardedPdf(`/api/billing/invoices/${encodeURIComponent(was)}/pdf`, `TradeApp_Tax_Invoice_${inv.number || was}.pdf`,
      "download", { isCurrent, title: "Tax invoice" })
      .catch((e) => { if (isCurrent()) toast.error("Couldn't download the invoice", e); })
      .finally(() => setBusy(false));
  };
  return (
    <Sheet open={!!invoice} onClose={onClose} title={inv?.number ? `Invoice ${inv.number}` : "Invoice"} testID="billing-sheet"
      actions={inv?.pdf_at ? (
        <Btn kind="primary" label={busy ? "Downloading…" : "Download invoice"} onPress={download} disabled={busy} testID="billing-download" />
      ) : null}>
      {inv ? (
        <View style={{ gap: 14 }}>
          <KV items={[
            ["Issued", dayMonthYear(inv.issuing_date)],
            ["Due", dayMonthYear(inv.due_date)],
            ["Status", <StatusTag key="s" inv={inv} />],
          ]} />
          {got?.id === id && got?.failed ? <Text role="alert" style={{ color: C.sand }}>Couldn’t load this invoice’s lines. Close it and open it again.</Text>
            : !d ? <Text role="status" style={{ color: C.sand }}>Loading…</Text>
            : (
              <Rows>
                {(d.lines ?? []).map((l, n) => (
                  <Row key={n} label={`${l.name || "Item"}${units(l.units)}`} value={cents(l.amount_cents ?? 0)} />
                ))}
              </Rows>
            )}
          <Rows>
            <Row compact label="Subtotal" value={cents(inv.subtotal_cents ?? 0)} />
            <Row compact label="VAT (15%)" value={cents(inv.vat_cents ?? 0)} />
            <Row compact label="Total" value={cents(inv.total_cents ?? 0)} />
            <Row compact label="Paid" value={cents(paidOf(inv))} />
            <Row compact label="Balance" value={cents(balance(inv))} testID="billing-sheet-balance" />
          </Rows>
        </View>
      ) : null}
    </Sheet>
  );
}
