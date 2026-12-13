/**
 * Rewards (13, prototype #2d): the balance card, earned / spent / refunded, the referral code, Redeem a voucher, points
 * activity and redemptions. Today's rules: one voucher, at the points it costs (owner's decision).
 */
import React, { useEffect, useState } from "react";
import { Platform, Pressable, ScrollView, Share, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import * as Clipboard from "expo-clipboard";

import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { useAuth } from "@/src/context/AuthContext";
import { useActingDealership } from "@/src/features/groups/DealershipSwitcher";
import { body, heading, mono, TYPE } from "../fonts";
import { Grid } from "../submit/controls";
import { COLUMN, useTokens } from "../tokens";
import { Page, PageHead } from "../Page";
import { Btn, Field, Panel, Row, Rows } from "../ui";
import { useScopedLoad } from "../useScopedLoad";
import type { MoneyAttempt } from "@/src/utils/moneyAttempt";
import { activityLine, attemptStore, dayMonthYear, group, makeRedeemer, type RedeemBody, redeemLabel, type Redemption, redemptionLine,
  referralMessage, type Rewards, signedPts, voucherName } from "./model";

const REDEEM_TIMEOUT_MS = 20000; // then the request counts as unanswered: look for it before a retry

const loadRewards = (signal: AbortSignal) => apiFetch("/api/rewards/me", { signal }) as Promise<Rewards>;

/** Everything here belongs to one user and dealership (`scope`): the page is remounted on a switch (RewardsRedesign),
 * so the typed email and any answer still on its way stay with the session that made them. An attempt without a
 * definite answer is kept on the device for the user (the points are theirs, whichever dealership is acting), and
 * comes back after a switch or a restart (#243). Redeem waits until that attempt has been looked up. */
function useRewards(email: string, userId: string) {
  const { data, error, reload } = useScopedLoad(loadRewards);
  const [typed, setTo] = useState<string | null>(null);
  const to = typed ?? email; // the sign-in email until the dealer types another
  const [chosen, setChosen] = useState(false);
  const [made, setMade] = useState<Redemption | null>(null);
  const [unanswered, setUnanswered] = useState<MoneyAttempt<RedeemBody> | null>(null);
  const [busy, setBusy] = useState(false);
  // A plain object, not a ref: the redeemer's request closure (made once, at mount) reads it when it runs.
  const [alive] = useState(() => ({ current: true }));
  useEffect(() => () => { alive.current = false; }, [alive]);
  const [redeemer] = useState(() => makeRedeemer(
    async (key, body) => {
      // Gone (signed out, or another account): this attempt stays stored for its own user and is not sent with
      // whatever sign-in is current now. The server also refuses it for any other account (expected_user_id).
      if (!alive.current) throw new Error("Signed out before the request was sent");
      const c = new AbortController();
      const timer = setTimeout(() => c.abort(), REDEEM_TIMEOUT_MS);
      try {
        const res = await apiFetch("/api/rewards/redeem", { method: "POST", signal: c.signal, headers: { "Idempotency-Key": key },
          body: JSON.stringify({ ...body, expected_user_id: userId }) });
        return res.redemption as Redemption;
      } finally {
        clearTimeout(timer);
      }
    },
    async (key) => !alive.current ? null : (await loadRewards(new AbortController().signal)).redemptions.find((x) => x.idempotency_key === key) ?? null,
    attemptStore(userId),
  ));
  const [ready, setReady] = useState(false);
  useEffect(() => {
    redeemer.resume().then(({ made: m, pending }) => {
      if (!alive.current) return;
      if (m) setMade(m);
      setUnanswered(pending);
    }, () => undefined).finally(() => { if (alive.current) setReady(true); });
  }, [redeemer, alive]);
  const redeem = () => {
    if (!ready) return; // the last unanswered attempt is still being looked up
    const flight = redeemer.redeem({ desired_email: to.trim().toLowerCase() });
    if (!flight) return; // already on its way
    setBusy(true);
    flight.then(
      (r) => { if (alive.current) { setMade(r); setUnanswered(null); } },
      async (e) => {
        const pending = await redeemer.pending();
        if (!alive.current) return;
        setUnanswered(pending);
        toast.error("Couldn't redeem", e);
      },
    ).finally(() => { if (alive.current) { setBusy(false); reload(); } });
  };
  // The request as the server has it now: pending until an admin issues the voucher.
  const request = made ? data?.redemptions.find((x) => x.id === made.id) ?? made : null;
  return { data, error, reload, to, setTo, chosen, choose: () => { setChosen(true); setMade(null); }, request, unanswered, busy, ready, redeem };
}

/** The prototype leaves the voucher tile's points line in its button's own font (the browser's Arial). */
const ARIAL = Platform.OS === "web" ? { fontFamily: "Arial, sans-serif" } : body(400);

function ReferralShare({ code, url, small }: { code: string; url?: string | null; small?: boolean }) {
  const [failure, setFailure] = useState<string | null>(null);
  const share = async () => {
    setFailure(null);
    const message = referralMessage(code, url);
    try {
      if (Platform.OS !== "web" || (typeof navigator !== "undefined" && "share" in navigator)) {
        await Share.share({ message }); // A native dismissal resolves quietly.
      } else {
        if (!await Clipboard.setStringAsync(message)) throw new Error("Copy denied");
        toast.success("Link copied", "Paste it to a dealer you know.");
      }
    } catch (e) {
      if (!(e instanceof Error && e.name === "AbortError")) setFailure("Couldn’t share the referral. You can copy the code instead.");
    }
  };
  const copy = async () => {
    try {
      if (!await Clipboard.setStringAsync(code)) throw new Error("Copy denied");
      setFailure(null);
      toast.success("Referral code copied");
    } catch { setFailure("Couldn’t copy. Select the code and copy it manually."); }
  };
  const t = useTokens();
  return <View style={{ flexShrink: 1, alignItems: "flex-start", gap: 6 }}>
    <Btn small={small} label={small ? "Share code" : "Share"} onPress={share} testID="rewards-share" />
    {failure ? <>
      <Text role="status" style={[TYPE.textSm, { color: t.muted }]}>{failure}</Text>
      <Text selectable style={[mono, { color: t.text }]}>{code}</Text>
      <Btn small label="Copy code" onPress={copy} testID="rewards-copy-code" />
    </> : null}
  </View>;
}

function RewardsPage() {
  const t = useTokens();
  const { user } = useAuth();
  const { width } = useWindowDimensions();
  const wide = Platform.OS === "web" && width >= COLUMN.wideFrom;
  const r = useRewards(user?.email ?? "", user?.id ?? "");
  const d = r.data;
  const [redeeming, setRedeeming] = useState(false);
  const box = [s.box, { borderColor: t.divider }];
  const small = [body(600), s.small, { color: t.muted }];
  const loadError = r.error ? (
    <View testID="rewards-load-error" style={[s.error, { borderColor: t.danger }]}>
      <Text style={[body(400), { flex: 1, fontSize: 14, color: t.text }]}>{`Couldn't load your rewards (${r.error}).`}</Text>
      <Btn label="Retry" onPress={r.reload} testID="rewards-retry" />
    </View>
  ) : null;
  if (!d) return <View style={[{ flex: 1, backgroundColor: t.bg }, wide ? s.page : s.phone]}>{loadError}</View>;
  const status = r.request?.status;
  const retry = status ? null : r.unanswered; // an earlier attempt still without an answer: resent as it was
  const cost = d.points_per_voucher;
  const list = (title: string, rows: { key: string; text: string; date: string; pts: string }[], empty: string) => (
    <View style={[s.list, { borderColor: t.divider }, wide && { flex: 1, flexBasis: 0, minWidth: 0 }]}>
      <Text style={[...small, { fontSize: 11, paddingTop: 12, paddingBottom: 4 }]}>{title}</Text>
      {rows.length ? rows.map((x) => (
        <View key={x.key} style={[s.row, { borderBottomColor: t.divider }]}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={[body(400), { fontSize: 14, lineHeight: 21.7, color: t.text }]}>{x.text}</Text>
            <Text style={[body(400), { fontSize: 12, lineHeight: 18.6, color: t.muted }]}>{x.date}</Text>
          </View>
          <Text style={[heading(600), { fontSize: 17, color: t.text }]}>{x.pts}</Text>
        </View>
      )) : <Text style={[body(400), { fontSize: 14, paddingVertical: 10, color: t.muted }]}>{empty}</Text>}
    </View>
  );
  const voucher = (
    <>
        {wide ? <Rows><Row label="Available points" value={group(d.balance)} /><Row label="Points required" value={group(cost)} /></Rows>
          : <Text style={[heading(600), { fontSize: 22, color: t.text }]}>Redeem a voucher</Text>}
        <Grid cols={wide ? 4 : 2} gap={10}>
          <Pressable onPress={r.choose} testID="voucher-0" accessibilityRole="button" accessibilityState={{ selected: r.chosen }}
            style={[s.voucher, { borderColor: r.chosen ? t.text : t.divider, backgroundColor: r.chosen ? t.selected : "transparent" }]}>
            <Text style={[heading(600), { fontSize: 16, color: t.text }]}>{voucherName(d.voucher_provider, d.voucher_value_zar)}</Text>
            <Text style={[ARIAL, { fontSize: 13, color: t.muted }]}>{`${group(cost)} pts`}</Text>
          </Pressable>
        </Grid>
        <View style={{ flexDirection: wide ? "row" : "column", gap: 10 }}>
          <Field value={r.to} onChangeText={r.setTo} placeholder="Delivery email" autoCapitalize="none" keyboardType="email-address"
            style={[{ minWidth: 0, borderRadius: 8 }, wide && { flex: 1 }]} testID="voucher-email" />
          <Btn kind="primary" label={r.busy ? "Requesting…" : redeemLabel(r.chosen, status, cost, !!retry)} onPress={r.redeem} testID="voucher-redeem"
            disabled={status === "pending" || status === "fulfilled" || r.busy || !r.ready
              || (!retry && (!r.chosen || d.balance < cost || !r.to.trim()))}
            style={{ paddingVertical: 10, paddingHorizontal: 24 }} />
        </View>
        {status === "pending" ? (
          <Text style={[body(400), { fontSize: 13, color: t.muted }]} testID="voucher-pending">
            {`Request received for ${r.request?.requested_email || r.to.trim()}. Once it's issued, the code is emailed there and shows here.`}</Text>
        ) : retry ? (
          <Text style={[body(400), { fontSize: 13, color: t.muted }]} testID="voucher-unanswered">
            {`Your request for ${retry.body.desired_email} got no answer. Try again sends the same request; it can't be made twice.`}</Text>
        ) : r.chosen && d.balance < cost && !status ? (
          <Text style={[body(400), { fontSize: 13, color: t.muted }]}>{`${group(cost - d.balance)} more points to go.`}</Text>
        ) : null}
    </>
  );
  if (wide) {
    return (
      <Page testID="rewards-desktop">
        <PageHead title={redeeming ? "Redeem voucher" : "Rewards"}
          sub={redeeming ? "Choose the delivery email and review your points." : "Your points, referrals and redemptions."}
          right={redeeming ? <Btn small label="Back to Rewards" onPress={() => setRedeeming(false)} disabled={r.busy} /> : null} />
        {loadError}
        {redeeming ? <Panel title="Voucher request" style={{ maxWidth: 720 }}>{voucher}</Panel> : (
          <>
            <View style={s.dashboard}>
              <Panel title="Points balance" style={s.dashboardCard}>
                <Text style={[TYPE.displayMd, { color: t.text }]} testID="rewards-balance">{group(d.balance)}</Text>
                <Text style={[TYPE.textSm, { color: t.muted }]}>Available points</Text>
                <Btn small kind="primary" label="Redeem voucher" onPress={() => setRedeeming(true)} style={{ alignSelf: "flex-start" }} />
              </Panel>
              <Panel title="Refer a dealer" style={s.dashboardCard}>
                <Text selectable style={[mono, { fontSize: 23, color: t.text }]}>{d.referral_code || "—"}</Text>
                <Text style={[TYPE.textSm, { color: t.muted }]}>{`Dealers referred · ${d.referred_dealers?.length ?? 0}`}</Text>
                {d.referral_code ? <ReferralShare small code={d.referral_code} url={d.referral_url} /> : null}
              </Panel>
            </View>
            <View style={s.dashboard}>
              {list("Points activity", d.ledger.filter(e => e.type !== "spend").slice(0, 30).map(e => ({ key: e.id, text: activityLine(e), date: dayMonthYear(e.at), pts: signedPts(e.delta) })), "No points yet.")}
              {list("Redemptions", d.redemptions.map(x => ({ key: x.id, text: redemptionLine(x, d), date: dayMonthYear(x.requested_at), pts: signedPts(-x.points_cost) })), "No vouchers yet.")}
            </View>
          </>
        )}
      </Page>
    );
  }
  return (
    <ScrollView style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={s.phone}>
      <Text style={[heading(600), { fontSize: 42, lineHeight: 47.04, letterSpacing: -0.63, color: t.text }]}>Rewards</Text>
      {loadError}
      <View style={{ flexDirection: "column", gap: 14 }}>
        <LinearGradient colors={["#D9D9D6", "#9C9C98", "#ECECEA", "#A9A9A5"]} locations={[0, 0.45, 0.6, 1]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
          style={s.card}>
          <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
            <Text style={[body(600), s.cardK]}>Your balance</Text><Text style={[body(600), s.cardK]}>TradeApp</Text>
          </View>
          <Text style={[heading(600), { fontSize: 52, lineHeight: 52, color: "#0A0A0A" }]} testID="rewards-balance">{`${group(d.balance)} pts`}</Text>
          <Text style={[body(600), { fontSize: 13, marginTop: "auto", color: "#0A0A0A" }]}>{user?.dealership?.name || user?.company_info?.company_name || ""}</Text>
        </LinearGradient>
        <View style={{ minWidth: 0, gap: 14 }}>
          <Grid cols={3} gap={12}>
            {([["Earned", d.totals.earned], ["Spent", d.totals.spent], ["Refunded", d.totals.refunded]] as const).map(([k, v]) => (
              <View key={k} style={[box, { padding: 16, borderRadius: 12 }]}>
                <Text style={small}>{k}</Text>
                <Text style={[heading(600), { fontSize: 28, color: t.text }]}>{group(v)}</Text>
              </View>
            ))}
          </Grid>
          <View style={[box, s.referral]}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={small}>Referral code</Text>
              <Text selectable style={[mono, { fontSize: 20, fontWeight: "600", color: t.text }]}>{d.referral_code || "—"}</Text>
              <Text style={[body(400), { fontSize: 13, color: t.muted }]}>{`Dealers you've referred · ${d.referred_dealers?.length ?? 0}`}</Text>
            </View>
            {d.referral_code ? <ReferralShare code={d.referral_code} url={d.referral_url} /> : null}
          </View>
        </View>
      </View>
      <View style={[box, { padding: 22, borderRadius: 14, gap: 12 }]}>{voucher}</View>
      <View style={{ flexDirection: "column", gap: 20 }}>
        {list("Points activity", d.ledger.filter((e) => e.type !== "spend").slice(0, 30).map((e) => ({ key: e.id, text: activityLine(e), date: dayMonthYear(e.at), pts: signedPts(e.delta) })), "No points yet.")}
        {list("Redemptions", d.redemptions.map((x) => ({ key: x.id, text: redemptionLine(x, d), date: dayMonthYear(x.requested_at), pts: signedPts(-x.points_cost) })), "No vouchers yet.")}
      </View>
    </ScrollView>
  );
}

export function RewardsRedesign() {
  const { user } = useAuth();
  const acting = useActingDealership();
  const scope = `${user?.id ?? ""}|${acting ?? ""}`;
  return <RewardsPage key={scope} />; // a new session starts with nothing of the last one's
}

const s = StyleSheet.create({
  dashboard: { flexDirection: "row", flexWrap: "wrap", gap: 14 },
  dashboardCard: { flex: 1, minWidth: 250 },
  page: { paddingTop: 36, paddingHorizontal: 40, paddingBottom: 44, gap: 20 },
  phone: { padding: 16, paddingBottom: 32, gap: 16 },
  card: { padding: 26, borderRadius: 16, gap: 20, minHeight: 220, shadowColor: "#000", shadowOpacity: 0.35, shadowRadius: 24, shadowOffset: { width: 0, height: 12 }, elevation: 8 },
  cardK: { fontSize: 11, letterSpacing: 1.54, textTransform: "uppercase", color: "#0A0A0A" },
  box: { borderWidth: 1 },
  small: { fontSize: 10, letterSpacing: 1.2, textTransform: "uppercase" },
  referral: { padding: 16, borderRadius: 12, flexDirection: "row", alignItems: "center", gap: 14 },
  voucher: { padding: 14, borderRadius: 10, borderWidth: 1 },
  list: { borderWidth: 1, borderRadius: 14, paddingTop: 8, paddingHorizontal: 22, paddingBottom: 12 },
  row: { flexDirection: "row", justifyContent: "space-between", gap: 12, paddingVertical: 10, borderBottomWidth: 1 },
  error: { flexDirection: "row", alignItems: "center", gap: 12, borderWidth: 1, borderRadius: 10, paddingVertical: 10, paddingHorizontal: 14 },
});
