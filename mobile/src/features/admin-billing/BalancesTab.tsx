/** Billing > Balances (#1188): what each paying client owes now. Unpaid on issued invoices (and the overdue part), plus an
 *  estimate of this month so far from what Lago has received (the subscription's days so far and each charged item, with
 *  VAT). A month that couldn't be read is never shown as a zero: its total shows as unknown and the totals say how many
 *  clients they leave out. Picking a row shows the month's lines. Lago's figures are kept a few minutes on the server;
 *  "Read Lago again" asks for fresh ones. Charges the owner had to invoice by hand are listed on the row, and leave the
 *  counts once an admin says they were (#1499). */
import React, { useEffect, useState } from "react";
import { Text, View } from "react-native";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import Wallet from "lucide-react-native/icons/wallet";
import { toast } from "@/src/components/feedback/toast";
import { ActionDialog } from "@/src/features/admin-shell/ActionDialog";
import { Badge, Button, Card, EmptyState, Table, sortRows, useAdminUi, type Column, type Sort } from "@/src/features/admin-shell/ui";
import { Field } from "@/src/features/admin-users/Field";
import { send, useBillingRead, type Balance, type Balances } from "./api";
import { day, formatCents, when } from "./money";
import { ReadFailed } from "./ReadFailed";

const MONTH_LABEL: Record<string, string> = {
  loading: "Reading Lago…",
  unavailable: "Lago didn't answer",
  not_in_lago: "Not set up in Lago yet",
  final_invoice_due: "Final invoice on its way",
};
const MONTH_DETAIL: Record<string, string> = {
  loading: "The monthly estimate is pending. Unpaid and overdue invoices are available now.",
  unavailable: "Lago didn't answer for this client, or sent something unreadable. Try Read Lago again shortly.",
  not_in_lago: "TradeApp bills this client, but Lago isn't running its subscription yet: the sync hasn't set it up, or charges were recorded that Lago hasn't received.",
  final_invoice_due: "This subscription has ended (billing stopped, or who pays changed). The final invoice for the days used hasn't arrived from Lago yet.",
  none: "No running subscription this month.",
};

const monthSort = (r: Balance) => (r.month.state === "ok" ? r.month.total_cents : -1);

function Month({ r }: { r: Balance }) {
  const { s } = useAdminUi();
  if (r.month.state === "ok") return <Text style={s.td}>{formatCents(r.month.total_cents)}</Text>;
  const label = MONTH_LABEL[r.month.state];
  return label ? <Badge label={label} tone="warn" /> : <Text style={s.td}>—</Text>;
}

/** A total that leaves something out says so: "R 70.00 + unknown" (the month couldn't be read, or a final invoice
 *  hasn't arrived), "R 70.00 + unsent charges" (charges not in Lago yet). */
const totalText = (r: Balance) =>
  r.total_cents == null ? `${formatCents(r.known_cents)} + unknown`
    : r.charges_waiting ? `${formatCents(r.total_cents)} + unsent charges` : formatCents(r.total_cents);

const finalsText = (n: number) =>
  `${n} final invoice${n === 1 ? "" : "s"} for ended subscriptions ${n === 1 ? "hasn't" : "haven't"} arrived from Lago yet`;

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  const { c } = useAdminUi();
  return (
    <View style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: 3, gap: 16 }}>
      <Text style={{ color: c.textSecondary }}>{label}</Text>
      <Text style={{ color: c.text, fontWeight: strong ? "700" : "400" }}>{value}</Text>
    </View>
  );
}

function Notes({ r }: { r: Balance }) {
  const { c } = useAdminUi();
  const notes = [
    r.price_change_pending ? "A price change hasn't reached Lago yet. This estimate uses the price Lago has now." : null,
    r.charges_waiting ? `${r.charges_waiting} charge${r.charges_waiting === 1 ? " hasn't" : "s haven't"} reached Lago yet and ${r.charges_waiting === 1 ? "is" : "are"} not in this estimate.` : null,
    r.final_invoices_due ? `${finalsText(r.final_invoices_due)}, so this total is incomplete.` : null,
  ].filter(Boolean) as string[];
  return notes.length ? (
    <View style={{ gap: 4 }}>
      {notes.map((n) => <Text key={n} style={{ color: c.warn, fontSize: 13 }}>{n}</Text>)}
    </View>
  ) : null;
}

const chargesText = (n: number) => `${n} charge${n === 1 ? "" : "s"}`;
const SHOWN = 20; // charges listed on the row; the button is for all of them

/** What Lago can't bill any more: the owner invoices it outside Lago, then says so here. */
function ByHand({ r, onDone }: { r: Balance; onDone: () => Promise<unknown> }) {
  const { c, s } = useAdminUi();
  const [asking, setAsking] = useState<string[] | null>(null); // the charges on screen when it was pressed
  const [reference, setReference] = useState("");
  const list = r.by_hand ?? [];
  const close = () => { setAsking(null); setReference(""); };
  if (!list.length) return null;
  return (
    <View testID="billing-by-hand" style={{ gap: 6 }}>
      <Text style={s.cardTitle}>To invoice by hand</Text>
      <Text style={{ color: c.textSecondary, fontSize: 13 }}>
        {`Lago can't bill ${list.length === 1 ? "this charge" : "these charges"}, so no invoice will have ${list.length === 1 ? "it" : "them"}.`}
      </Text>
      {list.slice(0, SHOWN).map((ch) => (
        <View key={ch.id} style={[s.tr, { minHeight: 36, paddingHorizontal: 0 }]}>
          <Text style={[s.td, { flex: 3 }]}>{ch.name}</Text>
          <Text style={[s.td, { flex: 1.4, textAlign: "right" }]}>{day(ch.at)}</Text>
        </View>
      ))}
      {list.length > SHOWN ? <Text style={{ color: c.textSecondary, fontSize: 13 }}>{`and ${list.length - SHOWN} more`}</Text> : null}
      <View style={{ flexDirection: "row" }}>
        <Button testID="billing-by-hand-open" size="small" label="Invoiced by hand" onPress={() => setAsking(list.map((ch) => ch.id))} />
      </View>
      <ActionDialog visible={!!asking} testPrefix="billing-by-hand" onClose={close} confirmLabel="Mark as invoiced"
        title={`Mark ${chargesText(asking?.length ?? 0)} of ${r.name} as invoiced by hand?`}
        message="Only once you have invoiced them yourself: they leave the counts for good. No invoice is made or changed, and the client isn't told."
        confirmDisabled={reference.trim().length < 3}
        run={async () => {
          if (!asking) return;
          await send(`/payers/${encodeURIComponent(r.payer)}/charges/by-hand`, "POST", { ids: asking, reference: reference.trim() });
          toast.success("Marked as invoiced by hand", `${chargesText(asking.length)} of ${r.name}`);
          await onDone();
        }}>
        <Field label="Your invoice number, or a note" value={reference} onChangeText={setReference} maxLength={120} testID="billing-by-hand-reference" />
      </ActionDialog>
    </View>
  );
}

function BalancePanel({ r, onChanged }: { r: Balance; onChanged: () => Promise<unknown> }) {
  const { c, s } = useAdminUi();
  const m = r.month;
  return (
    <Card testID="billing-balance-panel" title={r.name}
      description={m.state === "ok" ? `Estimate of this month so far, ${day(m.from)} to today, from what Lago has received. Lago invoices it on the 1st.` : undefined}>
      <View style={{ gap: 14 }}>
        {m.state === "ok" ? (
          <View>
            <View style={s.th}>
              <Text style={[s.thText, { flex: 3 }]}>Item</Text>
              <Text style={[s.thText, { flex: 1, textAlign: "right" }]}>Units</Text>
              <Text style={[s.thText, { flex: 1.4, textAlign: "right" }]}>Amount</Text>
            </View>
            {m.lines.map((l, i) => (
              <View key={i} style={[s.tr, { minHeight: 36 }]}>
                <Text style={[s.td, { flex: 3 }]}>{l.name}</Text>
                <Text style={[s.td, { flex: 1, textAlign: "right" }]}>{l.units}</Text>
                <Text style={[s.td, { flex: 1.4, textAlign: "right" }]}>{formatCents(l.amount_cents)}</Text>
              </View>
            ))}
          </View>
        ) : (
          <Text testID="billing-balance-month-note" style={{ color: c.textSecondary, fontSize: 13 }}>{MONTH_DETAIL[m.state]}</Text>
        )}
        <Notes r={r} />
        <ByHand r={r} onDone={onChanged} />
        <View style={{ alignSelf: "flex-end", minWidth: 300 }}>
          {m.state === "ok" ? (
            <>
              <Row label="This month, excl. VAT (estimate)" value={formatCents(m.subtotal_cents)} />
              <Row label="VAT" value={formatCents(m.vat_cents)} />
              <Row label="This month so far (estimate)" value={formatCents(m.total_cents)} strong />
            </>
          ) : null}
          <Row label={`Unpaid on ${r.open_invoices} issued invoice${r.open_invoices === 1 ? "" : "s"}`} value={formatCents(r.unpaid_cents)} />
          <Row label="of which overdue" value={formatCents(r.overdue_cents)} />
          <Row label="Total" value={totalText(r)} strong />
        </View>
      </View>
    </Card>
  );
}

export function BalancesTab() {
  const { c, s } = useAdminUi();
  const [fresh, setFresh] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const read = useBillingRead<Balances>(fresh ? "/balances?fresh=true" : "/balances?defer=true", attempt);
  const { data, error, loading, reload } = read;
  const pending = data?.refreshing;
  useEffect(() => {
    if (!pending || loading || error || fresh || attempt >= 4) return;
    const timer = setTimeout(() => setAttempt(n => n + 1), 1500 * (attempt + 1));
    return () => clearTimeout(timer);
  }, [pending, loading, error, fresh, attempt]);
  const [sort, setSort] = useState<Sort | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const rows = data?.payers ?? [];

  const columns: Column<Balance>[] = [
    { key: "name", label: "Client", flex: 1.8, sortValue: (r) => r.name.toLowerCase(), render: (r) => <Text style={{ color: c.text, fontWeight: "600" }} numberOfLines={1}>{r.name}</Text> },
    { key: "unpaid", label: "Unpaid", flex: 1.2, align: "right", sortValue: (r) => r.unpaid_cents, render: (r) => <Text style={s.td}>{formatCents(r.unpaid_cents)}</Text> },
    { key: "overdue", label: "Overdue", flex: 1.2, align: "right", sortValue: (r) => r.overdue_cents, render: (r) => (
      <Text style={[s.td, r.overdue_cents ? { color: c.danger } : null]}>{formatCents(r.overdue_cents)}</Text>) },
    { key: "month", label: "This month (estimate)", flex: 1.5, align: "right", sortValue: monthSort, render: (r) => <Month r={r} /> },
    { key: "total", label: "Total", flex: 1.4, align: "right", sortValue: (r) => r.known_cents, render: (r) => (
      <Text testID={`billing-balance-total-${r.payer}`} style={{ color: c.text, fontWeight: "600" }} numberOfLines={1}>{totalText(r)}</Text>) },
  ];
  const picked = rows.find((r) => r.payer === selected);

  if (!data) {
    return <Card><EmptyState icon={Wallet} title={error ? "Couldn't load the balances" : "Loading balances…"} detail={error?.message} /></Card>;
  }
  const sum = data.summary;
  const plus = sum.months_unknown || sum.final_invoices_due ? " + unknown" : sum.charges_waiting ? " + unsent charges" : "";
  return (
    <View style={{ gap: 16 }}>
      <Card>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 32, alignItems: "center" }}>
          {([["Unpaid", formatCents(sum.unpaid_cents)], ["Overdue", formatCents(sum.overdue_cents)],
            ["This month so far (estimate)", formatCents(sum.month_known_cents) + plus],
            ["Total", formatCents(sum.known_cents) + plus]] as const).map(([label, value]) => (
            <View key={label} style={{ gap: 2 }}>
              <Text style={s.label}>{label}</Text>
              <Text testID={`billing-balances-sum-${label}`} style={{ color: c.text, fontSize: 18, fontWeight: "700" }}>{value}</Text>
            </View>
          ))}
          <View style={{ flex: 1 }} />
          <Text style={{ color: c.textSecondary, fontSize: 12 }}>Amounts include VAT. As of {day(data.as_of)}.</Text>
          <Button testID="billing-balances-refresh" icon={RefreshCw} size="small" label="Read Lago again" loading={loading}
            onPress={() => (fresh ? reload() : setFresh(true))} />
        </View>
        {pending ? null : <ReadFailed read={read} />}
        <View style={{ gap: 4, marginTop: 10 }}>
          {pending ? (
            <Text style={{ color: c.warn, fontSize: 13 }}>
              {error || (attempt >= 4 && !loading)
                ? "Estimates are still incomplete. Use Read Lago again to check for updates."
                : "Reading monthly estimates from Lago. Unpaid and overdue invoices are ready. Totals are incomplete."}
            </Text>
          ) : sum.months_unknown ? (
            <Text testID="billing-balances-incomplete" style={{ color: c.danger, fontSize: 13 }}>
              {`${sum.months_unknown} client${sum.months_unknown === 1 ? "'s month" : "s' months"} couldn't be read, so these totals are incomplete.`}
            </Text>
          ) : null}
          {sum.final_invoices_due ? (
            <Text testID="billing-balances-finals" style={{ color: c.danger, fontSize: 13 }}>
              {`${finalsText(sum.final_invoices_due)}, so these totals are incomplete.`}
            </Text>
          ) : null}
          {sum.charges_waiting ? (
            <Text testID="billing-balances-waiting" style={{ color: c.textSecondary, fontSize: 13 }}>
              {`${sum.charges_waiting} charge${sum.charges_waiting === 1 ? " hasn't" : "s haven't"} reached Lago yet and ${sum.charges_waiting === 1 ? "is" : "are"} not in the estimate.`}
            </Text>
          ) : null}
          <Text style={{ color: c.textSecondary, fontSize: 12 }}>
            {`Last sync to Lago: ${when(sum.last_sync_done_at)}${sum.last_sync_ok === false ? " (failed)" : ""}.`}
          </Text>
        </View>
      </Card>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 16, alignItems: "flex-start" }}>
        <Card flush style={{ flex: 3, minWidth: 720 }}>
          {rows.length ? (
            <Table columns={columns} rows={sortRows(rows, columns, sort)} rowKey={(r) => r.payer} sort={sort} onSort={setSort}
              onRowPress={(r) => setSelected(r.payer)} selectedKey={selected} rowTestID={(r) => `billing-balance-row-${r.payer}`} />
          ) : <EmptyState icon={Wallet} title="Nobody owes anything" detail="Clients show here once billing starts for them." />}
        </Card>
        <View style={{ flex: 2, minWidth: 380 }}>
          {picked ? <BalancePanel key={picked.payer} r={picked} onChanged={reload} /> : (
            <Card><EmptyState icon={Wallet} title="Select a client" detail="Pick one to see this month's lines so far." /></Card>
          )}
        </View>
      </View>
    </View>
  );
}
