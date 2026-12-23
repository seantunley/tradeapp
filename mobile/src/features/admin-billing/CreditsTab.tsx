/** Billing > Credits (#1479): the bundles managers may buy (name, credits, price excluding VAT, on or off), each payer's
 *  credit balance with an adjustment (credits and a reason, on the ledger and the audit trail), and credit invoices asked
 *  for but not yet issued. Credits are added when an admin records the invoice's payment, never before. */
import React, { useState } from "react";
import { Switch, Text, View } from "react-native";
import HandCoins from "lucide-react-native/icons/hand-coins";
import Plus from "lucide-react-native/icons/plus";
import Save from "lucide-react-native/icons/save";
import Trash2 from "lucide-react-native/icons/trash-2";
import { toast } from "@/src/components/feedback/toast";
import { ActionDialog } from "@/src/features/admin-shell/ActionDialog";
import { Badge, Button, Card, EmptyState, useAdminUi } from "@/src/features/admin-shell/ui";
import { Field } from "@/src/features/admin-users/Field";
import { newAttemptKey } from "@/src/utils/moneyAttempt";
import { send, useBillingRead, type AdminCredits, type CreditBundle } from "./api";
import { MAX_CENTS, centsToInput, creditsOf, day, formatCents, randsToCents } from "./money";

const MAX_BUNDLES = 20; // the server's limit
type BundleDraft = { id?: string; name: string; credits: string; price: string; enabled: boolean };

const draftOf = (b: CreditBundle): BundleDraft =>
  ({ id: b.id, name: b.name, credits: String(b.credits), price: centsToInput(b.price_cents), enabled: b.enabled });

/** The PUT body for the bundles, or a problem to show. */
export function bundlesChange(drafts: BundleDraft[]): { body: { bundles: CreditBundle[] } | null; problem: string | null } {
  const bundles: CreditBundle[] = [];
  for (const [n, d] of drafts.entries()) {
    const name = d.name.trim();
    const credits = creditsOf(d.credits);
    const cents = randsToCents(d.price);
    if (!name || name.length > 60) return { body: null, problem: `Give bundle ${n + 1} a name of up to 60 characters.` };
    if (!credits) return { body: null, problem: `Enter the credits in ${name} as a whole number from 1.` };
    if (cents == null || cents < 1 || cents > MAX_CENTS) return { body: null, problem: `Enter the price of ${name} in rands, more than 0.` };
    bundles.push({ ...(d.id ? { id: d.id } : {}), name, credits, price_cents: cents, enabled: d.enabled });
  }
  return { body: { bundles }, problem: null };
}

type Adjust = { payer: string; key: string; credits: string; reason: string };

export function CreditsTab({ names, payers }: { names: Record<string, string>; payers: string[] }) {
  const { c, s } = useAdminUi();
  const { data, error, reload } = useBillingRead<AdminCredits>("/credits");
  const [drafts, setDrafts] = useState<BundleDraft[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [adjust, setAdjust] = useState<Adjust | null>(null);
  const name = (payer: string) => names[payer] || payer;

  if (!data) {
    return <Card><EmptyState icon={HandCoins} title={error ? "Couldn't load credits" : "Loading credits…"} detail={error?.message} /></Card>;
  }
  const form = drafts ?? data.bundles.map(draftOf);
  const { body, problem } = bundlesChange(form);
  const setRow = (n: number, patch: Partial<BundleDraft>) => setDrafts(form.map((d, i) => (i === n ? { ...d, ...patch } : d)));
  const balance = new Map(data.balances.map((b) => [b.payer, b.balance]));
  const rows = [...new Set([...payers, ...balance.keys()])].sort((a, b) => name(a).localeCompare(name(b)));
  const change = adjust ? creditsOf(adjust.credits, true) : null;

  const save = async () => {
    if (!body) return;
    setSaving(true);
    try {
      await send("/credits/bundles", "PUT", body);
      toast.success("Bundles saved", "Managers see the bundles that are on in their profile.");
      await reload();
      setDrafts(null);
    } catch (e) {
      toast.error("Couldn't save the bundles", e);
    } finally {
      setSaving(false);
    }
  };

  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 16, alignItems: "flex-start" }}>
      <Card title="Credit bundles" style={{ flex: 3, minWidth: 560 }}
        description="Managers request a bundle from their profile. Each request is a tax invoice with VAT; the credits are added when you record its payment.">
        <View style={{ gap: 8 }}>
          {form.map((d, n) => (
            <View key={d.id || `new-${n}`} testID={`billing-bundle-${n}`} style={[s.tr, { gap: 12, paddingVertical: 8, alignItems: "flex-end" }]}>
              <View style={{ flex: 2, minWidth: 160 }}>
                <Field label="Name" value={d.name} maxLength={60} testID={`billing-bundle-name-${n}`} onChangeText={(v) => setRow(n, { name: v })} />
              </View>
              <View style={{ flex: 1, minWidth: 100 }}>
                <Field label="Credits" value={d.credits} keyboardType="number-pad" testID={`billing-bundle-credits-${n}`}
                  onChangeText={(v) => setRow(n, { credits: v })} />
              </View>
              <View style={{ flex: 1, minWidth: 120 }}>
                <Field label="Price (rands)" value={d.price} keyboardType="decimal-pad" testID={`billing-bundle-price-${n}`}
                  onChangeText={(v) => setRow(n, { price: v })} />
              </View>
              <View style={{ alignItems: "center", gap: 4, width: 64 }}>
                <Text style={s.label}>{d.enabled ? "On" : "Off"}</Text>
                <Switch testID={`billing-bundle-on-${n}`} accessibilityLabel={`Offer ${d.name || "this bundle"}`} value={d.enabled}
                  onValueChange={(v) => setRow(n, { enabled: v })} />
              </View>
              <Button testID={`billing-bundle-remove-${n}`} size="small" variant="ghost" icon={Trash2} accessibilityLabel="Remove bundle"
                onPress={() => setDrafts(form.filter((_, i) => i !== n))} />
            </View>
          ))}
          {!form.length ? <Text style={{ color: c.textSecondary, fontSize: 13 }}>{"No bundles yet: managers can't buy credits."}</Text> : null}
        </View>
        <View style={{ flexDirection: "row", gap: 12, alignItems: "center", flexWrap: "wrap", marginTop: 12 }}>
          <Button testID="billing-bundle-add" icon={Plus} label="Add bundle" disabled={form.length >= MAX_BUNDLES}
            onPress={() => setDrafts([...form, { name: "", credits: "", price: "", enabled: true }])} />
          <Button testID="billing-bundles-save" icon={Save} label="Save bundles" variant="primary" loading={saving}
            disabled={!drafts || !body} onPress={save} />
          {drafts ? <Button label="Discard changes" variant="ghost" onPress={() => setDrafts(null)} /> : null}
          {drafts && problem ? <Text testID="billing-bundles-problem" style={{ color: c.danger, fontSize: 13 }}>{problem}</Text> : null}
        </View>
      </Card>
      <View style={{ flex: 2, minWidth: 360, gap: 16 }}>
        <Card flush title="Credit balances" description="Credits pay for reports and the Trust Report fee first, when the payer has enough. They never expire.">
          {rows.length ? rows.map((p) => (
            <View key={p} testID={`billing-credits-${p}`} style={[s.tr, { gap: 12, paddingVertical: 8 }]}>
              <Text style={{ flex: 1, color: c.text, fontWeight: "600" }} numberOfLines={1}>{name(p)}</Text>
              <Text style={s.td}>{`${balance.get(p) ?? 0} credits`}</Text>
              <Button testID={`billing-credits-adjust-${p}`} size="small" label="Adjust"
                onPress={() => setAdjust({ payer: p, key: newAttemptKey(), credits: "", reason: "" })} />
            </View>
          )) : <EmptyState icon={HandCoins} title="No payers yet" />}
        </Card>
        {data.requests.length ? (
          <Card flush title="Credit invoices being issued" description="Asked for by a manager, not yet issued by Lago.">
            {data.requests.map((r) => (
              <View key={r.id} testID={`billing-credit-request-${r.id}`} style={[s.tr, { gap: 12, paddingVertical: 8 }]}>
                <View style={{ flex: 1 }}>
                  <Text style={{ color: c.text, fontWeight: "600" }} numberOfLines={1}>{`${name(r.payer)}: ${r.name}`}</Text>
                  <Text style={{ color: c.textSecondary, fontSize: 12 }}>
                    {`${r.credits} credits, ${formatCents(r.price_cents)} excl. VAT, asked ${day(r.at)}`}{r.error ? `. ${r.error}` : ""}
                  </Text>
                </View>
                <Badge label={r.state === "refused" ? "Refused by Lago" : "Waiting"} tone={r.state === "refused" ? "danger" : "warn"} />
              </View>
            ))}
          </Card>
        ) : null}
      </View>
      <ActionDialog visible={!!adjust} testPrefix="billing-credits-adjust" onClose={() => setAdjust(null)}
        title={`Adjust ${adjust ? name(adjust.payer) : ""}'s credits`} confirmLabel="Save adjustment"
        message="Add credits with a number, or take them away with a minus sign. The reason is kept with the change."
        confirmDisabled={!change || !adjust || adjust.reason.trim().length < 3}
        run={async () => {
          if (!adjust || !change) return;
          const got = (await send(`/credits/${encodeURIComponent(adjust.payer)}/adjust`, "POST",
            { credits: change, reason: adjust.reason.trim(), key: adjust.key })) as { balance: number };
          toast.success("Credits adjusted", `${name(adjust.payer)} now has ${got.balance} credits.`);
          await reload();
        }}>
        {adjust ? (
          <View style={{ gap: 10 }}>
            <Field label="Credits" value={adjust.credits} keyboardType="numbers-and-punctuation" testID="billing-credits-adjust-amount"
              onChangeText={(v) => setAdjust({ ...adjust, credits: v })} hint={`Now ${balance.get(adjust.payer) ?? 0} credits`} />
            <Field label="Reason" value={adjust.reason} maxLength={200} testID="billing-credits-adjust-reason"
              onChangeText={(v) => setAdjust({ ...adjust, reason: v })} />
          </View>
        ) : null}
      </ActionDialog>
    </View>
  );
}
