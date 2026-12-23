/** Billing > Overdue and holds: open invoices past their due date (oldest first) with the day each payer goes on hold,
 *  the accounts on hold, and putting a payer on hold or taking it off by hand. Suspending is confirmed first. */
import React, { useState } from "react";
import { Text, View } from "react-native";
import CircleAlert from "lucide-react-native/icons/circle-alert";
import Lock from "lucide-react-native/icons/lock";
import { toast } from "@/src/components/feedback/toast";
import { ActionDialog } from "@/src/features/admin-shell/ActionDialog";
import { Badge, Button, Card, EmptyState, Table, sortRows, useAdminUi, type Column, type Sort } from "@/src/features/admin-shell/ui";
import { dueOf, payerName, send, useBillingRead, type Overdue, type OverdueRow } from "./api";
import { day, formatCents } from "./money";
import { ReadFailed } from "./ReadFailed";

type Ask = { payer: string; action: "suspend" | "reinstate" };

export function OverdueTab({ names }: { names: Record<string, string> }) {
  const { c, s } = useAdminUi();
  const read = useBillingRead<Overdue>("/overdue");
  const { data, error, reload } = read;
  const [sort, setSort] = useState<Sort | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const given = new Map([...(data?.invoices ?? []).map((r) => [r.payer, r.payer_name] as const),
    ...(data?.holds ?? []).map((h) => [h.id, h.payer_name] as const)]);
  const name = (payer: string) => payerName(names, { payer, payer_name: given.get(payer) });
  const held = new Set((data?.holds ?? []).map((h) => h.id));

  const columns: Column<OverdueRow>[] = [
    { key: "number", label: "Invoice", flex: 1.6, sortValue: (r) => r.number || "", render: (r) => <Text style={{ color: c.text, fontWeight: "600" }} numberOfLines={1}>{r.number || r.id}</Text> },
    { key: "payer", label: "Payer", flex: 1.3, sortValue: (r) => name(r.payer).toLowerCase(), render: (r) => <Text style={s.td} numberOfLines={1}>{name(r.payer)}</Text> },
    { key: "due", label: "Due", flex: 1, sortValue: (r) => r.due_date || "", render: (r) => <Text style={s.td} numberOfLines={1}>{day(r.due_date)}</Text> },
    { key: "late", label: "Late", flex: 0.8, align: "right", sortValue: (r) => r.days_overdue, render: (r) => <Text style={s.td} numberOfLines={1}>{`${r.days_overdue} d`}</Text> },
    { key: "owing", label: "Still due", flex: 1.2, align: "right", sortValue: (r) => dueOf(r), render: (r) => <Text style={s.td}>{formatCents(dueOf(r))}</Text> },
    { key: "hold", label: "Hold from", flex: 1.3, sortValue: (r) => r.hold_on || "", render: (r) => r.on_hold
      ? <Badge label="On hold" tone="danger" />
      : <Text style={{ color: c.textSecondary, fontSize: 13 }} numberOfLines={1}>{day(r.hold_on)}</Text> },
    { key: "action", label: "", flex: 1, align: "right", render: (r) => held.has(r.payer) ? null : (
      <Button testID={`billing-suspend-${r.id}`} size="small" variant="danger" label="Suspend" onPress={() => setAsk({ payer: r.payer, action: "suspend" })} />) },
  ];

  if (!data) {
    return <Card><EmptyState icon={CircleAlert} title={error ? "Couldn't load overdue invoices" : "Loading overdue invoices…"} detail={error?.message} /></Card>;
  }
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 16, alignItems: "flex-start" }}>
      <Card flush title="Overdue invoices" description="Open invoices past their due date, oldest first." style={{ flex: 3, minWidth: 720 }}>
        <ReadFailed read={read} />
        {data.invoices.length ? (
          <Table columns={columns} rows={sortRows(data.invoices, columns, sort)} rowKey={(r) => r.id} sort={sort} onSort={setSort}
            rowTestID={(r) => `billing-overdue-row-${r.id}`} />
        ) : <EmptyState icon={CircleAlert} title="Nothing overdue" />}
      </Card>
      <Card flush title="On hold" description="Held accounts can sign in and see everything, but can't submit cars, order reports or download PDFs."
        style={{ flex: 2, minWidth: 360 }}>
        {data.holds.length ? data.holds.map((h) => (
          <View key={h.id} testID={`billing-hold-${h.id}`} style={[s.tr, { gap: 12, paddingVertical: 8 }]}>
            <View style={{ flex: 1 }}>
              <Text style={{ color: c.text, fontWeight: "600" }}>{name(h.id)}</Text>
              <Text style={{ color: c.textSecondary, fontSize: 12 }}>
                {h.reason === "admin" ? "Put on hold by an admin" : "Unpaid invoice"}, since {day(h.since)}
              </Text>
            </View>
            <Button testID={`billing-reinstate-${h.id}`} size="small" label="Reinstate" onPress={() => setAsk({ payer: h.id, action: "reinstate" })} />
          </View>
        )) : <EmptyState icon={Lock} title="No account is on hold" />}
      </Card>
      <ActionDialog visible={!!ask} testPrefix="billing-hold" onClose={() => setAsk(null)}
        title={ask?.action === "suspend" ? `Put ${name(ask.payer)} on hold?` : `Reinstate ${ask ? name(ask.payer) : ""}?`}
        confirmLabel={ask?.action === "suspend" ? "Put on hold" : "Reinstate"}
        message={ask?.action === "suspend"
          ? "Its dealerships can still sign in and see everything, but can't submit or change cars, order reports, give covers or download PDFs until it is reinstated. The client is told."
          : "Its dealerships can work as normal again. The client is told."}
        run={async () => {
          if (!ask) return;
          await send(`/payers/${encodeURIComponent(ask.payer)}/${ask.action}`, "POST");
          toast.success(ask.action === "suspend" ? "Account put on hold" : "Account reinstated", name(ask.payer));
          await reload();
        }} />
    </View>
  );
}
