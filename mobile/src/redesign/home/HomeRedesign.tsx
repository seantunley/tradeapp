/** Home (01): the two doors and two counters on the desktop (#3a), three big buttons on the phone (#3c). */
import React from "react";
import { Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { apiFetch } from "@/src/api";
import { useAuth, type User } from "@/src/context/AuthContext";
import { useActingDealership } from "@/src/features/groups/DealershipSwitcher";
import { body, heading } from "../fonts";
import { NavIcon } from "../NavIcon";
import { HeaderActions, Logo } from "../TopBar";
import { COLUMN, useTokens } from "../tokens";
import { Btn, Label } from "../ui";
import { useScopedLoad } from "../useScopedLoad";
import { stageOf } from "../vehicle/model";

/** Giving cover needs cover-agent access; anyone else sees why instead of a queue they can't open. */
export const NO_AGENT = "Giving cover needs cover-agent access. Ask a TradeAPP admin to turn it on for your account.";

/** Whose Home this is: the acting dealership for a group manager (or the group, viewing all of it), else the user's. */
export function dealershipLabel(user: User | null, acting: string | null) {
  const group = user?.dealer_group;
  if (group) {
    const one = group.dealerships.find((d) => d.id === acting);
    if (one) return one.name;
    return group.name ? `${group.name} · All dealerships` : "All dealerships";
  }
  return user?.dealership?.name || user?.company_info?.company_name || "";
}

/**
 * The two counters (review #237). Refreshed on focus, on the foreground and per user and acting dealership
 * (useScopedLoad). No count endpoint matches these: /stats/deal-outcomes counts archived cars that My submissions
 * hides, so the lists are read and counted here, as the screens they open count them.
 */
export function useCounts() {
  const { user } = useAuth();
  const agent = !!(user?.is_cover_agent ?? user?.is_pricing_agent);
  const { data, error, loading, reload } = useScopedLoad(async (signal) => {
    const [mine, queue] = await Promise.all([
      apiFetch("/api/submissions/my", { signal }),
      agent ? apiFetch("/api/cover/submissions", { signal }) : null,
    ]);
    const need = (Array.isArray(mine) ? mine : mine?.submissions ?? []).filter((s: any) => !s.retracted && stageOf(s) === "decide").length;
    // The queue is cut at the server's limit (#218): then the count is "at least", shown as N+.
    return { need, waiting: agent ? ((queue?.submissions ?? []).length as number) : null, cut: !!queue?.truncated,
      needCut: !!mine?.truncated };
  }, { watch: true }); // the counts follow new cars and covers (#332)
  const acting = useActingDealership();
  const n = data?.need ?? null, w = data?.waiting ?? null;
  // A list cut at the server's limit gives "at least": N+, and an empty cut list is incomplete, never "none".
  const cut = !!data?.cut, needCut = !!data?.needCut;
  const ws = w == null ? null : `${w}${cut ? "+" : ""}`, ns = n == null ? null : `${n}${needCut ? "+" : ""}`;
  const cars = (k: number, more: boolean) => `car${k > 1 || more ? "s" : ""}`;
  // A failed or unfinished load is never shown as a reassuring zero.
  const unknown = error ? "Couldn't check" : "Checking…";
  return {
    dealership: dealershipLabel(user, acting),
    need: ns, waiting: ws, agent, loading, error, reload,
    decideLine: n == null ? `${unknown} outcomes`
      : n ? `${ns} ${cars(n, needCut)} need${n > 1 || needCut ? "" : "s"} an outcome`
      : needCut ? "Outcomes incomplete — open to check" : "No outcomes outstanding",
    giveLine: !agent ? NO_AGENT : w == null ? `${unknown} the cover queue`
      : w ? `${ws} ${cars(w, cut)} waiting for your cover`
      : cut ? "Queue incomplete — open to check" : "No cars waiting for cover",
  };
}

/** The counters failed to load: say so, with Retry. */
function CountsError({ c }: { c: ReturnType<typeof useCounts> }) {
  const t = useTokens();
  if (!c.error) return null;
  return (
    <View testID="home-counts-error" style={[s.error, { borderColor: t.danger }]}>
      <Text style={[body(400), { flex: 1, fontSize: 14, color: t.text }]}>{`Couldn't load your counts (${c.error}).`}</Text>
      <Btn label="Retry" onPress={c.reload} testID="home-counts-retry" />
    </View>
  );
}

function Desktop() {
  const t = useTokens();
  const router = useRouter();
  const c = useCounts();
  const door = (icon: "up" | "downArrow", title: string, line: string, action: React.ReactNode, to: string, off?: boolean) => (
    <Pressable onPress={() => router.push(to as never)} disabled={off} testID={`home-door-${to.slice(1)}`}
      style={({ hovered }: any) => [s.door, { borderColor: hovered && !off ? t.text : t.divider }]}>
      <View style={[s.icon, { borderColor: t.divider }]}><NavIcon name={icon} size={20} color={t.text} /></View>
      <Text style={[heading(600), { fontSize: 40, lineHeight: 40, color: t.text }]}>{title}</Text>
      <Text style={[body(400), { fontSize: 15, lineHeight: 23.25, color: t.text70 }]}>{line}</Text>
      <View style={{ marginTop: "auto" }}>{action}</View>
    </Pressable>
  );
  const counter = (n: number | string | null, line: string, to: string, last?: boolean) => (
    <Pressable onPress={() => router.push(to as never)} style={[s.counter, !last && { borderRightWidth: 1, borderRightColor: t.divider }]}>
      <Text style={[heading(600), { fontSize: 36, lineHeight: 36, minWidth: 36, color: t.text }]}>{n ?? "–"}</Text>
      <Text style={[body(400), { flex: 1, fontSize: 15, color: t.text }]}>{line}</Text>
      <NavIcon name="chevron" size={16} color={t.text} />
    </Pressable>
  );
  return (
    <ScrollView style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={s.page}>
      <View>
        <Label style={{ letterSpacing: 1.54 }}>{c.dealership}</Label>
        <Text style={[heading(600), { fontSize: 64, lineHeight: 64, marginTop: 8, letterSpacing: -0.96, color: t.text }]}>Get cover. Give cover.</Text>
      </View>
      <View style={{ flexDirection: "row", gap: 24 }}>
        {door("up", "Get cover", "Scan the licence disc or upload a photo of it. The car is valued at its TransUnion trade value and dealers place blind covers.",
          <Btn kind="primary" size={18} label="Scan licence disc" onPress={() => router.push("/get-cover" as never)} style={{ paddingVertical: 14, paddingHorizontal: 14 }} />, "/get-cover")}
        {c.agent ? door("downArrow", "Give cover", "See cars waiting for cover and place your blind number.",
          <Btn size={18} label="Open cover queue" onPress={() => router.push("/cover" as never)} style={{ paddingVertical: 14, paddingHorizontal: 14 }} />, "/cover")
          : door("downArrow", "Give cover", NO_AGENT, null, "/cover", true)}
      </View>
      <View style={[s.counters, { borderColor: t.divider }]}>
        {counter(c.need, c.decideLine, "/submissions", !c.agent)}
        {c.agent ? counter(c.waiting, c.giveLine, "/cover", true) : null}
      </View>
      <CountsError c={c} />
    </ScrollView>
  );
}

function Mobile() {
  const t = useTokens();
  const router = useRouter();
  const c = useCounts();
  const big = (title: string, line: string, right: React.ReactNode, to: string, primary?: boolean, off?: boolean) => (
    <Pressable onPress={() => router.push(to as never)} disabled={off} testID={`home-${to.slice(1)}`}
      style={[s.big, primary ? { backgroundColor: t.accent, borderColor: t.accent } : { borderColor: t.divider }]}>
      <View style={{ gap: 2, flexShrink: 1, paddingVertical: 12 }}>
        <Text style={[heading(600), { fontSize: 24, color: primary ? t.onAccent : t.text }]}>{title}</Text>
        <Text style={[body(500), { fontSize: 13, flexShrink: 1, color: primary ? t.onAccent : t.text65 }]}>{line}</Text>
      </View>
      {right}
    </Pressable>
  );
  const n = (v: number | string | null) => <Text style={[heading(600), { fontSize: 32, color: t.text }]}>{v ?? "–"}</Text>;
  return (
    <SafeAreaView edges={["top"]} style={{ flex: 1, backgroundColor: t.bg }}>
      <View style={s.mhead}><Logo height={22} /><HeaderActions /></View>
      <ScrollView contentContainerStyle={s.mbody}>
        <View>
          <Label size={10} style={{ letterSpacing: 1.4 }}>{c.dealership}</Label>
          <Text style={[heading(600), { fontSize: 38, lineHeight: 38, marginTop: 4, letterSpacing: -0.57, color: t.text }]}>{"Get cover.\nGive cover."}</Text>
        </View>
        {big("Get cover", "Scan or upload a photo", <NavIcon name="getCover" size={26} color={t.onAccent} />, "/scan", true)}
        {c.agent ? big("Give cover", c.giveLine, n(c.waiting), "/cover") : big("Give cover", NO_AGENT, null, "/cover", false, true)}
        {big("My submissions", c.decideLine, n(c.need), "/submissions")}
        <CountsError c={c} />
      </ScrollView>
    </SafeAreaView>
  );
}

export function HomeRedesign() {
  const { width } = useWindowDimensions();
  return Platform.OS === "web" && width >= COLUMN.wideFrom ? <Desktop /> : <Mobile />;
}

const s = StyleSheet.create({
  page: { paddingTop: 56, paddingHorizontal: 64, paddingBottom: 64, gap: 28 },
  door: { flex: 1, padding: 32, gap: 12, minHeight: 240, borderWidth: 1, borderRadius: 12 },
  icon: { width: 44, height: 44, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  counters: { flexDirection: "row", borderWidth: 1 },
  counter: { flex: 1, flexDirection: "row", alignItems: "center", gap: 16, paddingVertical: 18, paddingHorizontal: 22 },
  mhead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingTop: 8, paddingHorizontal: 16, paddingBottom: 12 },
  mbody: { paddingTop: 12, paddingHorizontal: 16, paddingBottom: 20, gap: 14 },
  error: { flexDirection: "row", alignItems: "center", gap: 12, borderWidth: 1, borderRadius: 10, paddingVertical: 10, paddingHorizontal: 14 },
  big: { minHeight: 96, flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 20, borderWidth: 1, borderRadius: 10 },
});
