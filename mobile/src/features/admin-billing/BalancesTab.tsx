/** Billing > Balances (#1188): what each paying client owes now. Unpaid on issued invoices (and the overdue part), plus
 *  this month so far as Lago will invoice it (the subscription's days so far and each charged item, with VAT). Picking a
 *  row shows the month's lines. Lago's figures are kept a few minutes on the server; "Read Lago again" asks for fresh ones. */
import React, { useState } from "react";
import { Text, View } from "react-native";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import Wallet from "lucide-react-native/icons/wallet";
import { Badge, Button, Card, EmptyState, Table, sortRows, useAdminUi, type Column, type Sort } from "@/src/features/admin-shell/ui";
import { useBillingRead, type Balance, type Balances } from "./api";
import { day, formatCents } from "./money";

const monthCents = (r: Balance) => (r.month.state === "ok" ? r.month.total_cents : 0);

function Month({ r }: { r: Balance }) {
  const { s } = useAdminUi();
  if (r.month.state === "ok") return <Text style={s.td}>{formatCents(r.month.total_cents)}</Text>;
  return r.month.state === "unavailable" ? <Badge label="Lago didn't answer" tone="warn" /> : <Text style={s.td}>—</Text>;
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  const { c } = useAdminUi();
  return (
    <View style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: 3 }}>
      <Text style={{ color: c.textSecondary }}>{label}</Text>
      <Text style={{ color: c.text, fontWeight: strong ? "700" : "400" }}>{value}</Text>
    </View>
  );
}

function BalancePanel({ r }: { r: Balance }) {
  const { c, s } = useAdminUi();
  const m = r.month;
  return (
    <Card testID="billing-balance-panel" title={r.name}
      description={m.state === "ok" ? `This month so far: ${day(m.from)} to today. Lago invoices it on the 1st.` : undefined}>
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
          <Text style={{ color: c.textSecondary, fontSize: 13 }}>
            {m.state === "unavailable" ? "Lago didn't answer for this client. Try Read Lago again shortly."
              : "No running subscription this month."}
          </Text>
        )}
        <View style={{ alignSelf: "flex-end", minWidth: 280 }}>
          {m.state === "ok" ? (
            <>
              <Row label="This month, excl. VAT" value={formatCents(m.subtotal_cents)} />
              <Row label="VAT" value={formatCents(m.vat_cents)} />
              <Row label="This month so far" value={formatCents(m.total_cents)} strong />
            </>
          ) : null}
          <Row label={`Unpaid on ${r.open_invoices} issued invoice${r.open_invoices === 1 ? "" : "s"}`} value={formatCents(r.unpaid_cents)} />
          <Row label="of which overdue" value={formatCents(r.overdue_cents)} />
          <Row label="Total" value={formatCents(r.total_cents)} strong />
        </View>
      </View>
    </Card>
  );
}

export function BalancesTab() {
  const { c, s } = useAdminUi();
  const [fresh, setFresh] = useState(false);
  const { data, error, loading, reload } = useBillingRead<Balances>(fresh ? "/balances?fresh=true" : "/balances");
  const [sort, setSort] = useState<Sort | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const rows = data?.payers ?? [];
  const sum = (f: (r: Balance) => number) => rows.reduce((t, r) => t + f(r), 0);

  const columns: Column<Balance>[] = [
    { key: "name", label: "Client", flex: 1.8, sortValue: (r) => r.name.toLowerCase(), render: (r) => <Text style={{ color: c.text, fontWeight: "600" }} numberOfLines={1}>{r.name}</Text> },
    { key: "unpaid", label: "Unpaid", flex: 1.2, align: "right", sortValue: (r) => r.unpaid_cents, render: (r) => <Text style={s.td}>{formatCents(r.unpaid_cents)}</Text> },
    { key: "overdue", label: "Overdue", flex: 1.2, align: "right", sortValue: (r) => r.overdue_cents, render: (r) => (
      <Text style={[s.td, r.overdue_cents ? { color: c.danger } : null]}>{formatCents(r.overdue_cents)}</Text>) },
    { key: "month", label: "This month so far", flex: 1.4, align: "right", sortValue: monthCents, render: (r) => <Month r={r} /> },
    { key: "total", label: "Total", flex: 1.2, align: "right", sortValue: (r) => r.total_cents, render: (r) => <Text style={{ color: c.text, fontWeight: "600" }}>{formatCents(r.total_cents)}</Text> },
  ];
  const picked = rows.find((r) => r.payer === selected);

  if (!data) {
    return <Card><EmptyState icon={Wallet} title={error ? "Couldn't load the balances" : "Loading balances…"} detail={error?.message} /></Card>;
  }
  return (
    <View style={{ gap: 16 }}>
      <Card>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 32, alignItems: "center" }}>
          {([["Unpaid", sum((r) => r.unpaid_cents)], ["Overdue", sum((r) => r.overdue_cents)],
            ["This month so far", sum(monthCents)], ["Total", sum((r) => r.total_cents)]] as const).map(([label, cents]) => (
            <View key={label} style={{ gap: 2 }}>
              <Text style={s.label}>{label}</Text>
              <Text testID={`billing-balances-sum-${label}`} style={{ color: c.text, fontSize: 18, fontWeight: "700" }}>{formatCents(cents)}</Text>
            </View>
          ))}
          <View style={{ flex: 1 }} />
          <Text style={{ color: c.textSecondary, fontSize: 12 }}>Amounts include VAT. As of {day(data.as_of)}.</Text>
          <Button testID="billing-balances-refresh" icon={RefreshCw} size="small" label="Read Lago again" loading={loading}
            onPress={() => (fresh ? reload() : setFresh(true))} />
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
          {picked ? <BalancePanel r={picked} /> : (
            <Card><EmptyState icon={Wallet} title="Select a client" detail="Pick one to see this month's lines so far." /></Card>
          )}
        </View>
      </View>
    </View>
  );
}
