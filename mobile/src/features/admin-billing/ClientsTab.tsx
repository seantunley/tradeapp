/** Billing > Clients and payers: every dealer group and lone dealership, who pays, the billing email and VAT number,
 *  a group's billing address, the client's own prices, starting or stopping billing, and
 *  putting any of its payers on hold (#1615). The list is shown a page at a time. */
import React, { useState } from "react";
import { Text, View } from "react-native";
import Building2 from "lucide-react-native/icons/building-2";
import Play from "lucide-react-native/icons/play";
import Save from "lucide-react-native/icons/save";
import Square from "lucide-react-native/icons/square";
import { toast } from "@/src/components/feedback/toast";
import { ActionDialog } from "@/src/features/admin-shell/ActionDialog";
import { Badge, Button, Card, EmptyState, Table, sortRows, useAdminUi, type Column, type Sort } from "@/src/features/admin-shell/ui";
import { Field } from "@/src/features/admin-users/Field";
import { ADDRESS_LINES, addressLinesOf, type AddressLines } from "@/src/features/dealers/addressLines";
import { send, useBillingRead, type BillingRead, type Client, type Items } from "./api";
import { HoldDialog, type HoldAsk } from "./HoldDialog";
import { MAX_CENTS, centsToInput, formatCents, randsToCents, when } from "./money";
import { ReadFailed } from "./ReadFailed";

export const PAGE = 50;

type Clients = BillingRead<{ clients: Client[] }>;

/** A client that is still billed though it no longer applies (`left_over`). */
const LEFT_OVER = { group: "Deleted dealer group, still billed", dealership: "In a dealer group now, still billed on its own" };

/** The payers a client's invoices go to. */
export function payersOf(cl: Client): { id: string; name: string }[] {
  if (cl.kind === "dealership" || cl.payer_mode === "group") return [{ id: cl.id, name: cl.name || cl.id }];
  return cl.dealerships.map((d) => ({ id: `dlr-${d.id}`, name: d.name || d.id }));
}

/** The payers whose account can go on hold: those its invoices go to, and any that is on hold though it no longer pays. */
export function holdable(cl: Client): { id: string; name: string }[] {
  const pays = payersOf(cl);
  const others = [{ id: cl.id, name: cl.name || cl.id }, ...cl.dealerships.map((d) => ({ id: `dlr-${d.id}`, name: d.name || d.id }))];
  return [...pays, ...others.filter((o) => cl.on_hold?.includes(o.id) && !pays.some((p) => p.id === o.id))];
}

/** A group that pays has its own billing address: a full tax invoice needs the client's (#1499). */
const noAddress = (cl: Client) => cl.kind === "group" && cl.payer_mode === "group" && !Object.values(addressLinesOf(cl)).some(Boolean);

type Draft = {
  payer_mode: Client["payer_mode"]; billing_email: string; vat_no: string; address: AddressLines; overrides: Record<string, string>;
};

/** The PATCH body for what changed, or a problem to show. */
export function clientChange(cl: Client, d: Draft, codes: string[]): { body: Record<string, unknown> | null; problem: string | null } {
  const body: Record<string, unknown> = {};
  if (d.payer_mode !== cl.payer_mode) body.payer_mode = d.payer_mode;
  const email = d.billing_email.trim();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { body: null, problem: "Enter a valid billing email." };
  if (email !== (cl.billing_email || "")) body.billing_email = email;
  if (d.vat_no.trim() !== (cl.vat_no || "")) body.vat_no = d.vat_no.trim();
  const saved = addressLinesOf(cl);
  if (ADDRESS_LINES.some(([k]) => d.address[k].trim() !== saved[k])) {
    body.address_lines = Object.fromEntries(ADDRESS_LINES.map(([k]) => [k, d.address[k].trim()]));
  }
  const overrides: Record<string, number | null> = {};
  for (const code of codes) {
    const text = (d.overrides[code] ?? "").trim();
    const cents = text ? randsToCents(text) : null;
    if (text && (cents == null || cents < 0 || cents > MAX_CENTS)) return { body: null, problem: "Enter each own price in rands, from 0 up to R 1 000 000." };
    if (cents !== (cl.overrides[code] ?? null)) overrides[code] = cents;
  }
  if (Object.keys(overrides).length) body.overrides = overrides;
  return { body: Object.keys(body).length ? body : null, problem: null };
}

/** `onSaved` starts the form again from the saved values; `onChanged` (billing started or stopped) keeps what is typed. */
function ClientPanel({ cl, items, notes, onSaved, onChanged, onInvoices }: {
  cl: Client; items: BillingRead<Items>; notes: string[]; onSaved: (notes: string[]) => Promise<unknown>; onChanged: () => Promise<unknown>;
  onInvoices: (payer: string) => void;
}) {
  const { c, s } = useAdminUi();
  const lines = [{ code: "subscription", name: "Monthly subscription", cents: items.data?.subscription_cents },
    ...(items.data?.items ?? []).map((i) => ({ code: i.code, name: i.name, cents: i.price_cents }))];
  const [draft, setDraft] = useState<Draft>({
    payer_mode: cl.payer_mode, billing_email: cl.billing_email || "", vat_no: cl.vat_no || "", address: addressLinesOf(cl),
    overrides: Object.fromEntries(Object.entries(cl.overrides).map(([k, v]) => [k, centsToInput(v)])),
  });
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState<"start" | "stop" | null>(null);
  const [ask, setAsk] = useState<HoldAsk | null>(null);
  const { body, problem } = clientChange(cl, draft, lines.map((l) => l.code));
  const unsaved = !!body || !!problem; // billing starts with what is saved, so never while something else is on screen

  const save = async () => {
    if (!body) return;
    setSaving(true);
    try {
      const got = (await send(`/clients/${encodeURIComponent(cl.id)}`, "PATCH", body)) as { notes?: string[] };
      toast.success("Client saved", cl.active ? "The change is sent to Lago with the next sync." : cl.name || cl.id);
      await onSaved(got.notes ?? []);
    } catch (e) {
      toast.error("Couldn't save the client", e);
    } finally {
      setSaving(false);
    }
  };
  const name = cl.name || cl.id;

  return (
    <Card testID="billing-client-panel" title={name}
      description={cl.left_over ? LEFT_OVER[cl.kind]
        : cl.kind === "group" ? `Dealer group, ${cl.dealerships.length} dealership${cl.dealerships.length === 1 ? "" : "s"}` : "Dealership in no group"}
      actions={cl.active
        ? <Button testID="billing-client-stop" icon={Square} label="Stop billing" variant="danger" size="small" onPress={() => setConfirm("stop")} />
        : <Button testID="billing-client-start" icon={Play} label="Start billing" variant="primary" size="small" disabled={unsaved} onPress={() => setConfirm("start")} />}>
      <View style={{ gap: 12 }}>
        <Text style={{ color: c.textSecondary, fontSize: 13 }}>
          {cl.active ? `Billed since ${when(cl.started_at)}.` : cl.stopped_at ? `Stopped ${when(cl.stopped_at)}.` : "Not billed yet."}
        </Text>
        {notes.length ? (
          <View testID="billing-client-notes" role="alert" style={{ gap: 4 }}>
            {notes.map((n) => <Text key={n} style={{ color: c.warn, fontSize: 13 }}>{n}</Text>)}
          </View>
        ) : null}
        {!cl.active && unsaved ? (
          <Text testID="billing-client-unsaved" style={s.label}>Save your changes before you start billing.</Text>
        ) : null}
        {cl.lago_error ? <Text testID="billing-client-lago-error" style={{ color: c.danger, fontSize: 13 }}>Lago: {cl.lago_error}</Text> : null}
        {cl.left_over ? (
          <Text testID="billing-client-left-over" style={{ color: c.text, fontSize: 13 }}>
            {cl.kind === "group" ? "This group was deleted" : "This dealership is in a dealer group now"}, but its own billing is
            still on. Stop it: its last charges are billed with a final invoice.
          </Text>
        ) : <>
        {cl.kind === "group" ? (
          <View style={{ gap: 6 }}>
            <Text style={s.label}>Who pays</Text>
            <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
              <Button testID="billing-client-mode-group" size="small" label="The group" disabled={cl.active}
                variant={draft.payer_mode === "group" ? "primary" : "secondary"} onPress={() => setDraft({ ...draft, payer_mode: "group" })} />
              <Button testID="billing-client-mode-dealership" size="small" label="Each dealership" disabled={cl.active}
                variant={draft.payer_mode === "dealership" ? "primary" : "secondary"} onPress={() => setDraft({ ...draft, payer_mode: "dealership" })} />
            </View>
            {cl.active ? <Text style={s.label}>Stop billing this client before changing who pays.</Text> : null}
          </View>
        ) : null}
        <View style={{ flexDirection: "row", gap: 12, flexWrap: "wrap" }}>
          <View style={{ flex: 1, minWidth: 220 }}>
            <Field label="Billing email" value={draft.billing_email} autoCapitalize="none" keyboardType="email-address"
              testID="billing-client-email" onChangeText={(v) => setDraft({ ...draft, billing_email: v })} />
          </View>
          <View style={{ flex: 1, minWidth: 160 }}>
            <Field label="VAT number" value={draft.vat_no} testID="billing-client-vat"
              onChangeText={(v) => setDraft({ ...draft, vat_no: v })} />
          </View>
        </View>
        {cl.kind === "group" ? (
          <View style={{ gap: 6 }}>
            <Text style={[s.label, { marginTop: 4 }]}>Billing address, on the tax invoices when the group pays.</Text>
            {noAddress(cl) ? (
              <Text testID="billing-client-no-address" style={{ color: c.warn, fontSize: 13 }}>
                No billing address yet, so this group&apos;s tax invoices would go out without one.
              </Text>
            ) : null}
            <View style={{ flexDirection: "row", gap: 12, flexWrap: "wrap" }}>
              {ADDRESS_LINES.map(([k, label, hint]) => (
                <View key={k} style={{ flex: 1, minWidth: 200 }}>
                  <Field label={label} value={draft.address[k]} placeholder={hint} testID={`billing-client-${k}`}
                    keyboardType={k === "postal_code" ? "number-pad" : "default"}
                    onChangeText={(v) => setDraft({ ...draft, address: { ...draft.address, [k]: v } })} />
                </View>
              ))}
            </View>
          </View>
        ) : null}
        <Text style={[s.label, { marginTop: 4 }]}>Own prices (rands, excluding VAT). Leave empty for the standard price.</Text>
        {items.data ? null : <ReadFailed read={items} testID="billing-client-items-failed"
          text={`Couldn't load the items (${items.error?.message}), so their own prices aren't shown.`} />}
        <View style={{ flexDirection: "row", gap: 12, flexWrap: "wrap" }}>
          {lines.map((l) => (
            <View key={l.code} style={{ flex: 1, minWidth: 200 }}>
              <Field label={l.name} value={draft.overrides[l.code] ?? ""} keyboardType="decimal-pad" testID={`billing-client-override-${l.code}`}
                placeholder={`Standard ${formatCents(l.cents)}`}
                onChangeText={(v) => setDraft({ ...draft, overrides: { ...draft.overrides, [l.code]: v } })} />
            </View>
          ))}
        </View>
        <View style={{ flexDirection: "row", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
          <Button testID="billing-client-save" icon={Save} label="Save" variant="primary" loading={saving}
            disabled={!body || !!problem} onPress={save} />
          {problem ? <Text testID="billing-client-problem" style={{ color: c.danger, fontSize: 13 }}>{problem}</Text> : null}
        </View>
        </>}
        <View style={{ gap: 6 }}>
          <Text style={s.label}>Account</Text>
          {holdable(cl).map((p) => {
            const held = !!cl.on_hold?.includes(p.id);
            return (
              <View key={p.id} testID={`billing-client-account-${p.id}`} style={{ flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                <Text style={{ color: c.text, fontSize: 14, flex: 1, minWidth: 140 }}>{p.name}</Text>
                <View><Badge label={held ? "On hold" : "Not on hold"} tone={held ? "danger" : "neutral"} /></View>
                <Button testID={`billing-client-${held ? "reinstate" : "suspend"}-${p.id}`} size="small" variant={held ? "secondary" : "danger"}
                  label={held ? "Reinstate" : "Put on hold"}
                  onPress={() => setAsk({ payer: p.id, name: p.name, action: held ? "reinstate" : "suspend" })} />
              </View>
            );
          })}
        </View>
        <View style={{ gap: 6 }}>
          <Text style={s.label}>Invoices</Text>
          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
            {payersOf(cl).map((p) => (
              <Button key={p.id} testID={`billing-client-invoices-${p.id}`} size="small" label={p.name} onPress={() => onInvoices(p.id)} />
            ))}
          </View>
        </View>
      </View>
      <ActionDialog visible={!!confirm} testPrefix="billing-client" onClose={() => setConfirm(null)}
        title={confirm === "start" ? `Start billing ${name}?` : `Stop billing ${name}?`}
        confirmLabel={confirm === "start" ? "Start billing" : "Stop billing"}
        message={confirm === "start"
          ? `${noAddress(cl) ? "This group has no billing address yet, so its tax invoices would go out without one. " : ""}Its payers are set up in Lago and charged the subscription and the items that are on, from now.`
          : "No new charges are recorded for it. Invoices already issued stay as they are."}
        run={async () => {
          await send(`/clients/${encodeURIComponent(cl.id)}/${confirm}`, "POST");
          toast.success(confirm === "start" ? "Billing started" : "Billing stopped", name);
          await onChanged();
        }} />
      <HoldDialog ask={ask} onClose={() => setAsk(null)} onDone={onChanged} />
    </Card>
  );
}

export function ClientsTab({ clients, onInvoices }: { clients: Clients; onInvoices: (payer: string) => void }) {
  const { c } = useAdminUi();
  const items = useBillingRead<Items>("/items");
  const [sort, setSort] = useState<Sort | null>(null);
  const [shown, setShown] = useState(PAGE);
  const [selected, setSelected] = useState<string | null>(null);
  const [version, setVersion] = useState(0); // a fresh panel (its form from the saved values) after each save
  const [notes, setNotes] = useState<string[]>([]); // what the last save left for the admin to do (credits to move, #1499)
  const rows = clients.data?.clients ?? [];
  const open = rows.find((r) => r.id === selected) ?? null;

  const columns: Column<Client>[] = [
    { key: "name", label: "Client", flex: 2, sortValue: (r) => (r.name || "").toLowerCase(), render: (r) => (
      <View>
        <Text style={{ color: c.text, fontWeight: "600" }}>{r.name || r.id}</Text>
        <Text style={{ color: c.textSecondary, fontSize: 12 }}>{r.left_over ? LEFT_OVER[r.kind] : r.kind === "group" ? `Group, ${r.dealerships.length} dealership${r.dealerships.length === 1 ? "" : "s"}` : "Dealership"}</Text>
      </View>) },
    { key: "pays", label: "Who pays", flex: 1.2, render: (r) => (
      <Text style={{ color: c.text }}>{r.kind === "dealership" ? "The dealership" : r.payer_mode === "group" ? "The group" : "Each dealership"}</Text>) },
    { key: "email", label: "Billing email", flex: 1.6, render: (r) => <Text style={{ color: r.billing_email ? c.text : c.textSecondary }}>{r.billing_email || "Not set"}</Text> },
    { key: "status", label: "Billing", flex: 1, sortValue: (r) => (r.active ? 0 : 1), render: (r) => (
      <View style={{ gap: 4 }}>
        <Badge label={r.active ? "On" : "Off"} tone={r.active ? "ok" : "neutral"} />
        {r.lago_error ? <Badge label="Lago error" tone="danger" /> : null}
      </View>) },
  ];

  if (!clients.data) {
    return <Card><EmptyState icon={Building2} title={clients.error ? "Couldn't load the clients" : "Loading clients…"} detail={clients.error?.message} /></Card>;
  }
  const sorted = sortRows(rows, columns, sort);
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 16, alignItems: "flex-start" }}>
      <Card flush style={{ flex: 3, minWidth: 480 }}>
        <ReadFailed read={clients} />
        {rows.length ? (
          <>
            <Table columns={columns} rows={sorted.slice(0, shown)} rowKey={(r) => r.id} sort={sort} onSort={setSort}
              onRowPress={(r) => { setSelected(r.id); setNotes([]); }} selectedKey={selected} rowTestID={(r) => `billing-client-row-${r.id}`} />
            {sorted.length > shown ? (
              <View style={{ padding: 12 }}>
                <Button testID="billing-clients-more" label={`Show more (${sorted.length - shown} left)`} onPress={() => setShown(shown + PAGE)} />
              </View>
            ) : null}
          </>
        ) : <EmptyState icon={Building2} title="No dealer groups or dealerships yet" />}
      </Card>
      <View style={{ flex: 2, minWidth: 360 }}>
        {open ? (
          <ClientPanel key={`${open.id}:${version}`} cl={open} items={items} notes={notes} onInvoices={onInvoices} onChanged={clients.reload}
            onSaved={async (said) => { await clients.reload(); setNotes(said); setVersion((v) => v + 1); }} />
        ) : (
          <Card><EmptyState icon={Building2} title="Select a client" detail="Pick one from the list to set who pays, its billing email and its own prices." /></Card>
        )}
      </View>
    </View>
  );
}
