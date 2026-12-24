/**
 * Cockpit > Billing (#886): prices, clients and who pays, balances (#1188), invoices with their payments, overdue invoices and holds,
 * prepaid credits (#1479), and the Lago sync's state. Built on the billing admin API (#862, #872), which exists only while billing is on.
 *
 * Speed and cost: only the open tab is mounted, so only its data is read. The sync state is read when the screen
 * opens; after "Sync now" it is re-read every POLL_MS (a small status read, never a full record) until the sync has
 * run, for at most POLL_TRIES, and never after the screen closes.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import Receipt from "lucide-react-native/icons/receipt";
import { toast } from "@/src/components/feedback/toast";
import { AdminPage, Badge, Button, Card, EmptyState, PageHeader, Tabs, useAdminUi } from "@/src/features/admin-shell/ui";
import { BASE, send, useBillingRead, type Client, type SyncStatus } from "./api";
import { apiFetch } from "@/src/api";
import { when } from "./money";
import { PricesTab } from "./PricesTab";
import { ClientsTab, payersOf } from "./ClientsTab";
import { CreditsTab } from "./CreditsTab";
import { InvoicesTab } from "./InvoicesTab";
import { OverdueTab } from "./OverdueTab";
import { BalancesTab } from "./BalancesTab";
import { ReadFailed } from "./ReadFailed";

export const POLL_MS = 3000;
export const POLL_TRIES = 10;

type Tab = "prices" | "clients" | "balances" | "invoices" | "overdue" | "credits";

function Stat({ label, value }: { label: string; value: React.ReactNode }) {
  const { c, s } = useAdminUi();
  return (
    <View style={{ minWidth: 120, gap: 2 }}>
      <Text style={s.label}>{label}</Text>
      {typeof value === "string" || typeof value === "number"
        ? <Text style={{ color: c.text, fontSize: 15, fontWeight: "600" }}>{value}</Text> : value}
    </View>
  );
}

function SyncCard({ status }: { status: SyncStatus }) {
  const { c } = useAdminUi();
  const ok = status.last_pass_ok;
  return (
    <Card testID="billing-sync" title="Lago sync"
      description="Prices, clients and charges are sent to Lago once a day at 15:00, and straight away on the last day of the month. Sync now sends them at once.">
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 24 }}>
        <Stat label="Last run" value={when(status.last_pass_at)} />
        <Stat label="Result" value={<Badge testID="billing-sync-result" label={ok == null ? "Not run yet" : ok ? "OK" : "Failed"}
          tone={ok == null ? "neutral" : ok ? "ok" : "danger"} />} />
        {/* "closed" is the circuit breaker's healthy state: say what it means, not the engineering term */}
        <Stat label="Connection to Lago" value={<Badge testID="billing-sync-connection"
          label={status.circuit === "open" ? "Paused: Lago not answering" : status.circuit === "closed" ? "Normal" : "—"}
          tone={status.circuit === "open" ? "danger" : status.circuit === "closed" ? "ok" : "neutral"} />} />
        <Stat label="Waiting to send" value={status.pending ?? 0} />
        <Stat label="Sent" value={status.sent ?? 0} />
        <Stat label="Rejected" value={status.rejected_now ?? 0} />
        <Stat label="Last reconciled" value={when(status.last_reconciled_at)} />
      </View>
      {status.last_error ? (
        <Text testID="billing-sync-error" style={{ color: c.danger, fontSize: 13, marginTop: 10 }}>Last error: {status.last_error}</Text>
      ) : null}
    </Card>
  );
}

export default function AdminBillingScreen() {
  const [tab, setTab] = useState<Tab>("prices");
  const [invoicePayer, setInvoicePayer] = useState<string | null>(null);
  const status = useBillingRead<SyncStatus>("/status");
  const [live, setLive] = useState<SyncStatus | null>(null);
  const [syncing, setSyncing] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closed = useRef(false);
  useEffect(() => () => { closed.current = true; if (timer.current) clearTimeout(timer.current); }, []);

  // Payer names for the invoice lists: read once, when a tab that needs them first opens.
  const [askedClients, setAskedClients] = useState(false);
  const openTab = (to: Tab) => { setTab(to); if (to !== "prices" && to !== "balances") setAskedClients(true); };
  const clients = useBillingRead<{ clients: Client[] }>(askedClients ? "/clients" : null);
  const names = useMemo(() => {
    const m: Record<string, string> = {};
    for (const cl of clients.data?.clients ?? []) {
      m[cl.id] = cl.name || cl.id;
      for (const d of cl.dealerships) m[`dlr-${d.id}`] = d.name || d.id;
    }
    return m;
  }, [clients.data]);
  const payers = useMemo(() => (clients.data?.clients ?? []).flatMap((cl) => payersOf(cl).map((p) => p.id)), [clients.data]);

  const syncNow = useCallback(async () => {
    setSyncing(true);
    let asked: string;
    try {
      asked = ((await send("/sync", "POST")) as { requested_at: string }).requested_at;
      toast.success("Sync started", "Lago is sent what is waiting.");
    } catch (e) {
      setSyncing(false);
      toast.error("Couldn't start the sync", e);
      return;
    }
    let tries = 0;
    const poll = async () => {
      tries += 1;
      try {
        const st = (await apiFetch(`${BASE}/status`)) as SyncStatus;
        if (closed.current) return;
        setLive(st);
        // Done only when a pass that started after the request has finished (server times, same format).
        if (st.last_pass_at && st.last_pass_at >= asked && st.last_done_at && st.last_done_at >= st.last_pass_at) {
          setSyncing(false);
          if (st.last_pass_ok === false) toast.warning("The sync failed", st.last_error || undefined);
          return;
        }
      } catch { /* silent-ok: a failed read is tried again below */ }
      if (closed.current) return;
      if (tries >= POLL_TRIES) {
        setSyncing(false);
        toast.info("The sync hasn't finished yet", "Its result shows here when you reopen Billing.");
        return;
      }
      timer.current = setTimeout(poll, POLL_MS);
    };
    timer.current = setTimeout(poll, POLL_MS);
  }, []);

  if (status.error && !status.data) {
    return (
      <AdminPage scroll testID="admin-billing">
        <PageHeader title="Billing" />
        <Card>
          <EmptyState icon={Receipt} title={status.error.off ? "Billing is switched off on this server" : "Couldn't load billing"}
            detail={status.error.off ? "Turn it on with BILLING_ENABLED and the Lago settings, then reopen this screen." : status.error.message} />
        </Card>
      </AdminPage>
    );
  }
  const st = live ?? status.data;
  return (
    <AdminPage scroll testID="admin-billing">
      <PageHeader title="Billing"
        description="The monthly subscription and item prices, who pays, what each client owes, invoices and payments, and accounts on hold. Billed through Lago."
        actions={<Button testID="billing-sync-now" icon={RefreshCw} label="Sync now" loading={syncing} onPress={syncNow} />} />
      {st ? <SyncCard status={st} /> : <Card><EmptyState icon={Receipt} title="Loading billing…" /></Card>}
      <View style={{ height: 20 }} />
      <Tabs label="Billing" value={tab} onChange={openTab} options={[
        { value: "prices", label: "Prices", testID: "billing-tab-prices" },
        { value: "clients", label: "Clients and payers", testID: "billing-tab-clients" },
        { value: "balances", label: "Balances", testID: "billing-tab-balances" },
        { value: "invoices", label: "Invoices", testID: "billing-tab-invoices" },
        { value: "overdue", label: "Overdue and holds", testID: "billing-tab-overdue" },
        { value: "credits", label: "Credits", testID: "billing-tab-credits" },
      ]} />
      {!clients.data && (tab === "invoices" || tab === "overdue" || tab === "credits") ? (
        <ReadFailed read={clients} testID="billing-names-failed" text={`Couldn't load the clients (${clients.error?.message}), so payers show by their id.${
          tab === "credits" ? " Only payers with credits are listed." : ""}`} />
      ) : null}
      {tab === "prices" ? <PricesTab /> : null}
      {tab === "clients" ? (
        <ClientsTab clients={clients} onInvoices={(payer) => { setInvoicePayer(payer); openTab("invoices"); }} />
      ) : null}
      {tab === "balances" ? <BalancesTab /> : null}
      {tab === "invoices" ? <InvoicesTab names={names} payer={invoicePayer} onPayer={setInvoicePayer} /> : null}
      {tab === "overdue" ? <OverdueTab names={names} /> : null}
      {tab === "credits" ? <CreditsTab names={names} payers={payers} clients={clients} /> : null}
    </AdminPage>
  );
}
