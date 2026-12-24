/** Billing > Prices: the monthly subscription and each billable item, its price (rands, excluding VAT), its credit price
 *  (whole credits that pay for it first when the payer has enough, 0 for never; #1479) and on or off.
 *  Only changed values are sent; the sync job pushes the rand prices to Lago. */
import React, { useState } from "react";
import { Switch, Text, View } from "react-native";
import Receipt from "lucide-react-native/icons/receipt";
import Save from "lucide-react-native/icons/save";
import { toast } from "@/src/components/feedback/toast";
import { Badge, Button, Card, EmptyState, useAdminUi } from "@/src/features/admin-shell/ui";
import { Field } from "@/src/features/admin-users/Field";
import { send, useBillingRead, type Items } from "./api";
import { MAX_CENTS, centsToInput, creditsOf, formatCents, randsToCents, when } from "./money";
import { ReadFailed } from "./ReadFailed";

type Draft = { subscription: string; items: Record<string, { price: string; credits: string; enabled: boolean }> };

const draftOf = (d: Items): Draft => ({
  subscription: centsToInput(d.subscription_cents),
  items: Object.fromEntries(d.items.map((i) => [i.code, { price: centsToInput(i.price_cents), credits: String(i.credit_price ?? 0), enabled: i.enabled }])),
});

const valid = (cents: number | null): cents is number => cents != null && cents >= 0 && cents <= MAX_CENTS;

/** The PUT body for what changed, or a problem to show. */
export function pricesChange(data: Items, draft: Draft): { body: object | null; problem: string | null } {
  const sub = randsToCents(draft.subscription);
  if (!valid(sub)) return { body: null, problem: "Enter the subscription in rands, from 0 up to R 1 000 000." };
  type Change = { code: string; price_cents?: number; credit_price?: number; enabled?: boolean };
  const items: Change[] = [];
  for (const i of data.items) {
    const d = draft.items[i.code];
    const cents = randsToCents(d.price);
    if (!valid(cents)) return { body: null, problem: `Enter the price of ${i.name} in rands, from 0 up to R 1 000 000.` };
    const credits = creditsOf(d.credits);
    if (credits == null) return { body: null, problem: `Enter the credit price of ${i.name} in whole credits, 0 for never.` };
    const change: Change = { code: i.code };
    if (cents !== i.price_cents) change.price_cents = cents;
    if (credits !== (i.credit_price ?? 0)) change.credit_price = credits;
    if (d.enabled !== i.enabled) change.enabled = d.enabled;
    if (Object.keys(change).length > 1) items.push(change);
  }
  const body = { ...(sub !== data.subscription_cents ? { subscription_cents: sub } : {}), ...(items.length ? { items } : {}) };
  return { body: Object.keys(body).length ? body : null, problem: null };
}

export function PricesTab() {
  const { c, s } = useAdminUi();
  const read = useBillingRead<Items>("/items");
  const { data, error } = read;
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  if (!data) {
    return <Card><EmptyState icon={Receipt} title={error ? "Couldn't load the prices" : "Loading prices…"} detail={error?.message} /></Card>;
  }
  const form = draft ?? draftOf(data);
  const { body, problem } = pricesChange(data, form);
  const setItem = (code: string, patch: Partial<Draft["items"][string]>) =>
    setDraft({ ...form, items: { ...form.items, [code]: { ...form.items[code], ...patch } } });

  const save = async () => {
    if (!body) return;
    setSaving(true);
    try {
      read.show((await send("/items", "PUT", body)) as Items); // the answer is the saved prices
      toast.success("Prices saved", "They are sent to Lago with the next sync.");
      setDraft(null);
    } catch (e) {
      toast.error("Couldn't save the prices", e);
    } finally {
      setSaving(false);
    }
  };

  return (
    <View style={{ gap: 16 }}>
      <ReadFailed read={read} />
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 16, alignItems: "flex-start" }}>
        <Card title="Monthly subscription" description={`Charged to each payer every month, excluding VAT${data.vat_percent != null ? ` (VAT ${data.vat_percent}%)` : ""}.`}
          style={{ flex: 1, minWidth: 280 }}>
          <Field label="Amount (rands)" value={form.subscription} keyboardType="decimal-pad" testID="billing-subscription"
            onChangeText={(v) => setDraft({ ...form, subscription: v })} hint={`Now ${formatCents(data.subscription_cents)}`} />
          <View style={{ marginTop: 12, gap: 4 }}>
            <Text style={s.label}>Lago</Text>
            {data.lago_pending
              ? <Badge testID="billing-prices-pending" label="Waiting to sync" tone="warn" />
              : <Badge label={`Synced ${when(data.lago_synced_at)}`} tone="ok" />}
          </View>
        </Card>
        <Card title="Billable items" description="Each item is charged per use while it is on. Prices exclude VAT. Credits pay for an item first when the payer has enough for the whole credit price; 0 means it is always charged in rands. The subscription is never paid in credits."
          style={{ flex: 2, minWidth: 420 }} flush>
          {data.items.map((i) => (
            <View key={i.code} testID={`billing-item-${i.code}`} style={[s.tr, { gap: 16, paddingVertical: 8 }]}>
              <View style={{ flex: 2, minWidth: 160 }}>
                <Text style={{ color: c.text, fontWeight: "600" }}>{i.name}</Text>
                <Text style={{ color: c.textSecondary, fontSize: 12 }}>{i.code}</Text>
              </View>
              <View style={{ flex: 1, minWidth: 140 }}>
                <Field label="Price (rands)" value={form.items[i.code].price} keyboardType="decimal-pad"
                  testID={`billing-item-price-${i.code}`} onChangeText={(v) => setItem(i.code, { price: v })} />
              </View>
              <View style={{ flex: 1, minWidth: 120 }}>
                <Field label="Credits" value={form.items[i.code].credits} keyboardType="number-pad"
                  testID={`billing-item-credits-${i.code}`} onChangeText={(v) => setItem(i.code, { credits: v })} />
              </View>
              <View style={{ alignItems: "center", gap: 4, width: 64 }}>
                <Text style={s.label}>{form.items[i.code].enabled ? "On" : "Off"}</Text>
                <Switch testID={`billing-item-on-${i.code}`} accessibilityLabel={`Charge for ${i.name}`}
                  value={form.items[i.code].enabled} onValueChange={(v) => setItem(i.code, { enabled: v })} />
              </View>
            </View>
          ))}
        </Card>
      </View>
      <View style={{ flexDirection: "row", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
        <Button testID="billing-prices-save" icon={Save} label="Save prices" variant="primary" loading={saving}
          disabled={!body || !!problem} onPress={save} />
        {draft ? <Button label="Discard changes" variant="ghost" onPress={() => setDraft(null)} /> : null}
        {problem ? <Text testID="billing-prices-problem" style={{ color: c.danger, fontSize: 13 }}>{problem}</Text> : null}
      </View>
    </View>
  );
}
