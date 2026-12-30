/** Billing > Invoices: the list (by payer, state and issue date, newest first, a page at a time), one invoice with its
 *  lines, VAT, totals and part payments, recording a payment made outside Lago (an EFT, say), and reversing one that
 *  was recorded by mistake (#1615). */
import React, { useState } from "react";
import { Text, View } from "react-native";
import FileText from "lucide-react-native/icons/file-text";
import Plus from "lucide-react-native/icons/plus";
import Undo2 from "lucide-react-native/icons/undo-2";
import X from "lucide-react-native/icons/x";
import { toast } from "@/src/components/feedback/toast";
import { useAdminPdfOpener } from "@/src/features/admin-dashboard/hooks/useAdminPdfOpener";
import { ActionDialog } from "@/src/features/admin-shell/ActionDialog";
import { Badge, Button, Card, EmptyState, Table, sortRows, useAdminUi, type Column, type Sort, type Tone } from "@/src/features/admin-shell/ui";
import { Field } from "@/src/features/admin-users/Field";
import { dueOf, payerName, send, useBillingRead, type Invoice, type InvoiceDetail, type InvoiceState, type Payment, type Reversal } from "./api";
import { day, formatCents, paymentProblem, randsToCents, todaySast, when } from "./money";
import { ReadFailed } from "./ReadFailed";

export const PAGE = 50;
const MAX_LIMIT = 500; // the API's own cap

export const STATE_BADGE: Record<InvoiceState, [string, Tone]> = { open: ["Open", "warn"], paid: ["Paid", "ok"], void: ["Void", "neutral"] };
const stateBadge = (state: string): [string, Tone] => STATE_BADGE[state as InvoiceState] ?? [state, "neutral"];
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The list's address for these filters. */
export function invoicesPath(f: { payer: string | null; state: InvoiceState | "all"; from: string; to: string; limit: number }) {
  const q = new URLSearchParams();
  if (f.payer) q.set("payer", f.payer);
  if (f.state !== "all") q.set("state", f.state);
  if (DATE.test(f.from)) q.set("issued_from", f.from);
  if (DATE.test(f.to)) q.set("issued_to", f.to);
  q.set("limit", String(f.limit));
  return `/invoices?${q.toString()}`;
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  const { c } = useAdminUi();
  return (
    <View style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: 3 }}>
      <Text style={{ color: c.textSecondary, fontSize: 14 }}>{label}</Text>
      <Text style={{ color: c.text, fontSize: 14, fontWeight: strong ? "700" : "500", fontVariant: ["tabular-nums"] }}>{value}</Text>
    </View>
  );
}

function PaymentDialog({ inv, visible, onClose, onPaid }: { inv: Invoice; visible: boolean; onClose: () => void; onPaid: () => Promise<unknown> }) {
  const { c } = useAdminUi();
  const due = dueOf(inv);
  const [amount, setAmount] = useState("");
  const [paidOn, setPaidOn] = useState(todaySast());
  const [reference, setReference] = useState("");
  const problem = paymentProblem(amount, paidOn, reference, due);
  const close = () => { setAmount(""); setPaidOn(todaySast()); setReference(""); onClose(); };
  return (
    <ActionDialog visible={visible} testPrefix="billing-payment" title={`Record a payment on ${inv.number || "this invoice"}`}
      confirmLabel="Record payment" confirmDisabled={!!problem} onClose={close}
      message={`${formatCents(due)} is still due. The client is told, and paid in full the invoice is marked paid in Lago.`}
      run={async () => {
        await send(`/invoices/${encodeURIComponent(inv.id)}/payments`, "POST",
          { amount_cents: randsToCents(amount), paid_on: paidOn.trim(), reference: reference.trim() });
        toast.success("Payment recorded", `${formatCents(randsToCents(amount))} on ${inv.number || inv.id}`);
        await onPaid();
      }}>
      <Field label="Amount (rands)" value={amount} onChangeText={setAmount} keyboardType="decimal-pad" placeholder="1 234.56"
        testID="billing-payment-amount" />
      <Field label="Paid on (SAST)" value={paidOn} onChangeText={setPaidOn} placeholder="YYYY-MM-DD" testID="billing-payment-date" />
      <Field label="Reference" value={reference} onChangeText={setReference} placeholder="The bank reference" maxLength={120}
        testID="billing-payment-reference" />
      {problem && amount ? <Text testID="billing-payment-problem" style={{ color: c.danger, fontSize: 13 }}>{problem}</Text> : null}
    </ActionDialog>
  );
}

function ReverseDialog({ inv, undoes, pay, onClose, onDone }: { inv: Invoice; undoes?: Reversal; pay: Payment | null; onClose: () => void; onDone: () => Promise<unknown> }) {
  const [reason, setReason] = useState("");
  const close = () => { setReason(""); onClose(); };
  return (
    <ActionDialog visible={!!pay} testPrefix="billing-reverse" title={`Reverse the payment of ${formatCents(pay?.amount_cents)}?`}
      confirmLabel="Reverse payment" confirmDisabled={reason.trim().length < 3} onClose={close}
      message={[`It is taken off invoice ${inv.number || inv.id}, and the client is told it was recorded by mistake.`,
        undoes?.reopens ? "The invoice is owed again in TradeApp. Lago may still show it as paid." : inv.state === "paid" ? "The invoice stays paid, because Lago reported it paid." : "",
        undoes?.credits ? "The credits it added are taken back, except any already used." : "",
        undoes?.hold ? "If the invoice is still unpaid at the next daily check, the account goes on hold." : "",
      ].filter(Boolean).join(" ")}
      run={async () => {
        if (!pay) return;
        await send(`/invoices/${encodeURIComponent(inv.id)}/payments/${encodeURIComponent(pay.id)}/reverse`, "POST", { reason: reason.trim() });
        toast.success("Payment reversed", `${formatCents(pay.amount_cents)} on ${inv.number || inv.id}`);
        await onDone();
      }}>
      <Field label="Reason" value={reason} onChangeText={setReason} placeholder="Recorded on the wrong invoice" maxLength={200}
        hint="Kept with the payment. The client doesn't see it." testID="billing-reverse-reason" />
    </ActionDialog>
  );
}

function InvoicePanel({ id, names, onChanged }: { id: string; names: Record<string, string>; onChanged: () => Promise<unknown> }) {
  const { c, s } = useAdminUi();
  const read = useBillingRead<InvoiceDetail>(`/invoices/${encodeURIComponent(id)}`);
  const { data, error, reload } = read;
  const [paying, setPaying] = useState(false);
  const [reversing, setReversing] = useState<Payment | null>(null);
  const pdf = useAdminPdfOpener(id);
  if (!data) {
    return <Card><EmptyState icon={FileText} title={error ? "Couldn't load the invoice" : "Loading invoice…"} detail={error?.message} /></Card>;
  }
  const { invoice: inv, payments, hold } = data;
  const [label, tone] = stateBadge(inv.state);
  return (
    <Card testID="billing-invoice-panel" title={`Invoice ${inv.number || inv.id}`} description={payerName(names, inv)}
      actions={(
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          {inv.pdf_at ? (
            // Called in the click itself: the new tab is reserved before anything is awaited.
            <Button testID="billing-invoice-pdf" icon={FileText} size="small" label={pdf.opening ? "Opening…" : "Tax invoice PDF"}
              disabled={!!pdf.opening}
              onPress={() => pdf.open("invoice", `/api/admin/billing/invoices/${encodeURIComponent(inv.id)}/pdf`, "Couldn't open the tax invoice")} />
          ) : null}
          <Badge label={label} tone={tone} />
        </View>
      )}>
      <ReadFailed read={read} testID="billing-invoice-read-failed" />
      {inv.pdf_error ? (
        <Text testID="billing-invoice-pdf-error" style={{ color: c.danger, fontSize: 13, marginBottom: 10 }}>
          {`The tax invoice PDF couldn't be built: ${inv.pdf_error}`}
        </Text>
      ) : null}
      <View style={{ gap: 14 }}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 24 }}>
          <View><Text style={s.label}>Issued</Text><Text style={{ color: c.text }}>{day(inv.issuing_date)}</Text></View>
          <View><Text style={s.label}>Due</Text><Text style={{ color: c.text }}>{day(inv.due_date)}</Text></View>
          <View><Text style={s.label}>Period</Text><Text style={{ color: c.text }}>{day(inv.period_from)} to {day(inv.period_to)}</Text></View>
          {hold?.active ? <View><Text style={s.label}>Account</Text><Badge label={`On hold since ${day(hold.since)}`} tone="danger" /></View> : null}
        </View>
        <View>
          <View style={s.th}>
            <Text style={[s.thText, { flex: 3 }]}>Item</Text>
            <Text style={[s.thText, { flex: 1, textAlign: "right" }]}>Units</Text>
            <Text style={[s.thText, { flex: 1.4, textAlign: "right" }]}>Amount</Text>
            <Text style={[s.thText, { flex: 1.2, textAlign: "right" }]}>VAT</Text>
          </View>
          {(inv.lines ?? []).map((l, i) => (
            <View key={i} style={[s.tr, { minHeight: 36 }]}>
              <Text style={[s.td, { flex: 3 }]}>{l.name}</Text>
              <Text style={[s.td, { flex: 1, textAlign: "right" }]}>{l.units}</Text>
              <Text style={[s.td, { flex: 1.4, textAlign: "right" }]}>{formatCents(l.amount_cents)}</Text>
              <Text style={[s.td, { flex: 1.2, textAlign: "right" }]}>{formatCents(l.vat_cents)}</Text>
            </View>
          ))}
        </View>
        <View style={{ alignSelf: "flex-end", minWidth: 260 }}>
          <Row label="Subtotal" value={formatCents(inv.subtotal_cents)} />
          <Row label="VAT" value={formatCents(inv.vat_cents)} />
          <Row label="Total" value={formatCents(inv.total_cents)} strong />
          <Row label="Paid" value={formatCents(inv.paid_cents ?? 0)} />
          <Row label="Still due" value={formatCents(inv.state === "open" ? dueOf(inv) : 0)} strong />
        </View>
        <View style={{ gap: 6 }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <Text style={s.cardTitle}>Payments</Text>
            {inv.state === "open" ? (
              <Button testID="billing-payment-add" icon={Plus} size="small" variant="primary" label="Record payment" onPress={() => setPaying(true)} />
            ) : null}
          </View>
          {payments.length ? payments.map((p) => (
            <View key={p.id} testID={`billing-payment-${p.id}`} style={[s.tr, { minHeight: 40, paddingHorizontal: 0, paddingVertical: 6 }]}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={{ color: c.text, fontSize: 14 }}>{p.reference}</Text>
                <Text style={{ color: c.textSecondary, fontSize: 12 }}>{`Paid ${day(p.paid_on)} · Recorded ${when(p.at)}`}</Text>
              </View>
              <Text style={{ color: c.text, fontSize: 14, marginLeft: 10 }}>{formatCents(p.amount_cents)}</Text>
              <View style={{ marginLeft: 10 }}>
                <Button testID={`billing-payment-reverse-${p.id}`} icon={Undo2} size="small" label="Reverse"
                  accessibilityLabel={`Reverse the payment of ${formatCents(p.amount_cents)}`} onPress={() => setReversing(p)} />
              </View>
            </View>
          )) : <Text style={{ color: c.textSecondary, fontSize: 13 }}>No payments recorded.</Text>}
          {(inv.reversed_payments ?? []).map((p) => (
            <Text key={p.id + p.reversed_at} testID={`billing-reversed-${p.id}`} style={{ color: c.textSecondary, fontSize: 13 }}>
              {`Reversed ${when(p.reversed_at)}: ${formatCents(p.amount_cents)}, ${p.reference}. ${p.reason}`}
            </Text>
          ))}
        </View>
      </View>
      <PaymentDialog inv={inv} visible={paying} onClose={() => setPaying(false)}
        onPaid={async () => { await Promise.all([reload(), onChanged()]); }} />
      <ReverseDialog inv={inv} undoes={data.reversal} pay={reversing} onClose={() => setReversing(null)}
        onDone={async () => { await Promise.all([reload(), onChanged()]); }} />
    </Card>
  );
}

export function InvoicesTab({ names, payer, onPayer }: { names: Record<string, string>; payer: string | null; onPayer: (p: string | null) => void }) {
  const { c, s } = useAdminUi();
  const [state, setState] = useState<InvoiceState | "all">("all");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const [sort, setSort] = useState<Sort | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const path = invoicesPath({ payer, state, from, to, limit });
  const list = useBillingRead<{ invoices: Invoice[] }>(path);
  // Rows read for another filter are never shown under this one, while it loads or after it failed; "Show more" keeps them.
  const filters = (p: string | null) => p?.split("limit=")[0];
  const data = filters(list.from) === filters(path) ? list.data : null;
  const rows = data?.invoices ?? [];

  const columns: Column<Invoice>[] = [
    { key: "number", label: "Invoice", flex: 1.7, sortValue: (r) => r.number || "", render: (r) => <Text style={{ color: c.text, fontWeight: "600" }} numberOfLines={1}>{r.number || r.id}</Text> },
    { key: "payer", label: "Payer", flex: 1.2, sortValue: (r) => payerName(names, r).toLowerCase(), render: (r) => (
      <Text style={{ color: c.text }} numberOfLines={1}>{payerName(names, r)}</Text>) },
    { key: "issued", label: "Issued", flex: 1, sortValue: (r) => r.issuing_date || "", render: (r) => <Text style={s.td} numberOfLines={1}>{day(r.issuing_date)}</Text> },
    { key: "due", label: "Due", flex: 1, sortValue: (r) => r.due_date || "", render: (r) => <Text style={s.td} numberOfLines={1}>{day(r.due_date)}</Text> },
    { key: "total", label: "Total", flex: 1.2, align: "right", sortValue: (r) => r.total_cents, render: (r) => <Text style={s.td}>{formatCents(r.total_cents)}</Text> },
    { key: "owing", label: "Still due", flex: 1.2, align: "right", sortValue: (r) => (r.state === "open" ? dueOf(r) : 0),
      render: (r) => <Text style={s.td}>{formatCents(r.state === "open" ? dueOf(r) : 0)}</Text> },
    { key: "state", label: "State", flex: 0.9, sortValue: (r) => r.state, render: (r) => {
      const [label, tone] = stateBadge(r.state);
      return <Badge label={label} tone={tone} />;
    } },
  ];
  const badDate = (v: string) => !!v && !DATE.test(v);

  return (
    <View style={{ gap: 16 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12, alignItems: "flex-end" }}>
        <View style={{ gap: 4 }}>
          <Text style={s.label}>State</Text>
          <View style={{ flexDirection: "row", gap: 6 }}>
            {(["all", "open", "paid", "void"] as const).map((v) => (
              <Button key={v} testID={`billing-invoices-state-${v}`} size="small" label={v === "all" ? "All" : STATE_BADGE[v][0]}
                variant={state === v ? "primary" : "secondary"} onPress={() => { setState(v); setLimit(PAGE); }} />
            ))}
          </View>
        </View>
        <View style={{ width: 160 }}>
          <Field label="Issued from" value={from} onChangeText={(v) => { setFrom(v); setLimit(PAGE); }} placeholder="YYYY-MM-DD" testID="billing-invoices-from" />
        </View>
        <View style={{ width: 160 }}>
          <Field label="Issued to" value={to} onChangeText={(v) => { setTo(v); setLimit(PAGE); }} placeholder="YYYY-MM-DD" testID="billing-invoices-to" />
        </View>
        {payer ? (
          <Button testID="billing-invoices-payer-clear" icon={X} size="small" label={`Payer: ${payerName(names, rows[0]?.payer === payer ? rows[0] : { payer })}`} onPress={() => onPayer(null)} />
        ) : null}
        {badDate(from) || badDate(to) ? <Text style={{ color: c.danger, fontSize: 13 }}>Enter dates as YYYY-MM-DD.</Text> : null}
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 16, alignItems: "flex-start" }}>
        <Card flush style={{ flex: 3, minWidth: 720 }}>
          {data ? <ReadFailed read={list} /> : null}
          {!data ? (
            <EmptyState icon={FileText} title={list.error && !list.loading ? "Couldn't load the invoices" : "Loading invoices…"} detail={list.loading ? undefined : list.error?.message} />
          ) : rows.length ? (
            <>
              <Table columns={columns} rows={sortRows(rows, columns, sort)} rowKey={(r) => r.id} sort={sort} onSort={setSort}
                onRowPress={(r) => setSelected(r.id)} selectedKey={selected} rowTestID={(r) => `billing-invoice-row-${r.id}`} />
              {rows.length >= limit && limit < MAX_LIMIT ? (
                <View style={{ padding: 12 }}>
                  <Button testID="billing-invoices-more" label="Show more" onPress={() => setLimit(Math.min(limit + PAGE, MAX_LIMIT))} />
                </View>
              ) : null}
            </>
          ) : <EmptyState icon={FileText} title="No invoices" detail="None match these filters. Lago sends each invoice here once it is final." />}
        </Card>
        <View style={{ flex: 2, minWidth: 380 }}>
          {selected ? <InvoicePanel key={selected} id={selected} names={names} onChanged={list.reload} /> : (
            <Card><EmptyState icon={FileText} title="Select an invoice" detail="Pick one to see its lines, VAT, totals and payments." /></Card>
          )}
        </View>
      </View>
    </View>
  );
}
