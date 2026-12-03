/**
 * Rewards 2d (docs/design/README.md): the metallic balance card, Earned / Spent / Refunded, the referral code with
 * Share, redeeming the voucher (delivery email + "Redeem · N pts"), and the points activity and redemptions lists.
 * Same data and calls as today's Rewards (`/api/rewards/me`, `/api/rewards/redeem`). The server offers one voucher
 * (provider, value, points), so that is the one tile.
 */
import React, { useCallback, useState } from "react";
import { ScrollView, Text, View, useWindowDimensions } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { LinearGradient } from "expo-linear-gradient";
import { useFocusEffect } from "expo-router";
import { useThemeColors } from "@/src/theme";
import { apiFetch } from "@/src/api";
import { useAuth } from "@/src/context/AuthContext";
import { toast } from "@/src/components/feedback/toast";
import { useLoadOnOpen } from "@/src/hooks/useLoadOnOpen";
import { useBottomTabBarHeight } from "@/src/utils/useSafeTabBarHeight";
import { shareReferral } from "@/src/features/profile/shareReferral";
import { PrimaryButton, SecondaryButton, TradeInput, useTradeStyles } from "@/src/features/vehicle/trade/TradeParts";

type Ledger = { id: string; type: string; delta: number; note?: string; at: string; referral_of_reference?: string | null };
type Redemption = { id: string; points_cost: number; voucher_value_zar: number; voucher_provider: string; status: string; voucher_code?: string | null; requested_at: string };
export type Rewards = {
  balance: number; points_per_voucher: number; voucher_value_zar: number; voucher_provider: string; can_redeem: boolean;
  points_to_next_voucher: number; totals: { earned: number; spent: number; refunded: number }; ledger: Ledger[];
  redemptions: Redemption[]; referral_code?: string | null; referred_dealers?: unknown[];
};

const pts = (n: number) => Math.abs(n).toLocaleString("en-ZA");
const day = (iso: string) => new Date(iso).toLocaleDateString("en-ZA", { day: "numeric", month: "short", year: "numeric" });
export const ledgerLine = (e: Ledger) => ({
  title: e.type === "referral_earn" ? `Referral · ${e.referral_of_reference || "—"}` : e.note || e.type,
  points: `${e.delta >= 0 ? "+" : "−"}${pts(e.delta)}`,
});
export const redemptionLine = (r: Redemption) => ({
  title: `${r.voucher_provider} R${pts(r.voucher_value_zar)} · ${r.status === "fulfilled" ? r.voucher_code || "sent" : r.status}`,
  points: `−${pts(r.points_cost)}`,
});
export const redeemLabel = (d: Rewards) => (d.can_redeem ? `Redeem · ${pts(d.points_per_voucher)} pts` : `${pts(d.points_to_next_voucher)} pts to go`);

export function TradeRewards() {
  const c = useThemeColors();
  const s = useTradeStyles();
  const wide = useWindowDimensions().width >= 1024;
  const tabBar = useBottomTabBarHeight();
  const { user } = useAuth();
  const [d, setD] = useState<Rewards | null>(null);
  const [email, setEmail] = useState(user?.email ?? "");
  const [busy, setBusy] = useState(false);
  const [visits, setVisits] = useState(0);
  useFocusEffect(useCallback(() => { setVisits((n) => n + 1); }, []));
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `visits` reloads on each return and after a redemption
  const request = useCallback(async () => (await apiFetch("/api/rewards/me")) as Rewards, [visits]);
  useLoadOnOpen(request, { apply: setD, fail: (e) => toast.error("Couldn't load your rewards", e) });
  const redeem = async () => {
    if (!email.trim()) { toast.warning("Delivery email needed", "Enter the email the voucher should go to."); return; }
    setBusy(true);
    try {
      await apiFetch("/api/rewards/redeem", { method: "POST", body: JSON.stringify({ desired_email: email.trim().toLowerCase() }) });
      toast.success("Redemption submitted", "Your points have been deducted and TradeAPP will action your voucher shortly.");
      setVisits((n) => n + 1);
    } catch (e: any) {
      toast.error("Couldn't redeem", e);
    } finally { setBusy(false); }
  };
  if (!d) return <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }}><Text style={[s.muted, { padding: 24 }]}>Loading…</Text></SafeAreaView>;

  const row = { flexDirection: wide ? ("row" as const) : ("column" as const), gap: wide ? 20 : 12 };

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={wide ? [] : ["top"]} testID="trade-rewards">
      <ScrollView contentContainerStyle={{ padding: wide ? 40 : 16, paddingBottom: tabBar + 32, gap: 20 }}>
        <Text style={[s.h2, { fontSize: wide ? 34 : 26 }]}>Rewards</Text>
        <View style={row}>
          <LinearGradient colors={["#d9d9d6", "#9c9c98", "#ececea", "#a9a9a5"]} locations={[0, 0.45, 0.6, 1]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
            style={{ width: wide ? 420 : undefined, minHeight: 200, borderRadius: 16, padding: 26, gap: 20 }}>
            <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
              <Text style={{ color: "#0a0a0a", fontSize: 11, fontWeight: "700", letterSpacing: 1.5 }}>YOUR BALANCE</Text>
              <Text style={{ color: "#0a0a0a", fontSize: 11, fontWeight: "700", letterSpacing: 1.5 }}>TRADEAPP</Text>
            </View>
            <Text style={{ color: "#0a0a0a", fontSize: 52, lineHeight: 54, fontWeight: "800" }} testID="rewards-balance">{`${pts(d.balance)} pts`}</Text>
            <Text style={{ color: "#0a0a0a", fontWeight: "700", marginTop: "auto" }}>{user?.dealership?.name || ""}</Text>
          </LinearGradient>
          <View style={{ flex: wide ? 1 : undefined, gap: 14 }}>
            <View style={{ flexDirection: "row", gap: 12 }}>
              {([["Earned", d.totals.earned], ["Spent", d.totals.spent], ["Refunded", d.totals.refunded]] as const).map(([k, v]) => (
                <View key={k} style={[s.card, { flex: 1, padding: 16, borderRadius: 12 }]}>
                  <Text style={s.eyebrow}>{k}</Text>
                  <Text style={[s.money, { fontSize: wide ? 28 : 22 }]}>{pts(v)}</Text>
                </View>
              ))}
            </View>
            {d.referral_code ? (
              <View style={[s.card, { flexDirection: "row", alignItems: "center", gap: 14, padding: 16, borderRadius: 12 }]}>
                <View style={{ flex: 1 }}>
                  <Text style={s.eyebrow}>Referral code</Text>
                  <Text style={{ color: c.text, fontSize: 20, fontWeight: "700", fontFamily: "monospace" }}>{d.referral_code}</Text>
                  <Text style={[s.muted, { fontSize: 13 }]}>{`Dealers you've referred · ${d.referred_dealers?.length ?? 0}`}</Text>
                </View>
                <SecondaryButton label="Share" onPress={() => shareReferral(d.referral_code!)} testID="rewards-share" />
              </View>
            ) : null}
          </View>
        </View>
        <View style={[s.card, { padding: 22, gap: 12, borderRadius: 14 }]}>
          <Text style={{ color: c.text, fontSize: 22, fontWeight: "700" }}>Redeem a voucher</Text>
          <View style={{ alignSelf: "flex-start", padding: 14, borderRadius: 10, borderWidth: 1, borderColor: c.text, backgroundColor: c.limeTint }}>
            <Text style={{ color: c.text, fontSize: 16, fontWeight: "700" }}>{`${d.voucher_provider} R${pts(d.voucher_value_zar)}`}</Text>
            <Text style={[s.muted, { fontSize: 13 }]}>{`${pts(d.points_per_voucher)} pts`}</Text>
          </View>
          <View style={{ flexDirection: wide ? "row" : "column", gap: 10, alignItems: wide ? "flex-end" : "stretch" }}>
            <TradeInput label="Delivery email" value={email} onChangeText={setEmail} autoCapitalize="none" keyboardType="email-address" style={{ flex: wide ? 1 : undefined }} testID="rewards-email" />
            <PrimaryButton label={redeemLabel(d)} onPress={redeem} disabled={!d.can_redeem} loading={busy} testID="rewards-redeem" />
          </View>
        </View>
        <View style={row}>
          <ListCard title="Points activity" items={d.ledger.map((e) => ({ key: e.id, date: day(e.at), ...ledgerLine(e) }))} />
          <ListCard title="Redemptions" items={d.redemptions.map((r) => ({ key: r.id, date: day(r.requested_at), ...redemptionLine(r) }))} />
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

function ListCard({ title, items }: { title: string; items: { key: string; title: string; date: string; points: string }[] }) {
  const c = useThemeColors();
  const s = useTradeStyles();
  return (
    <View style={[s.card, { flex: 1, paddingHorizontal: 22, paddingVertical: 8, borderRadius: 14 }]}>
      <Text style={[s.eyebrow, { paddingVertical: 10 }]}>{title}</Text>
      {items.length ? items.map((i) => (
        <View key={i.key} style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: c.border, gap: 12 }}>
          <View style={{ flex: 1 }}><Text style={{ color: c.text }}>{i.title}</Text><Text style={[s.muted, { fontSize: 12 }]}>{i.date}</Text></View>
          <Text style={[s.money, { fontSize: 17 }]}>{i.points}</Text>
        </View>
      )) : <Text style={[s.muted, { paddingVertical: 10 }]}>Nothing yet.</Text>}
    </View>
  );
}
