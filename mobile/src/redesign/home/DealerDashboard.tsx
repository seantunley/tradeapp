import React, { useState } from "react";
import { Pressable, StyleSheet, Text, useWindowDimensions, View, type ViewStyle } from "react-native";
import { useRouter } from "expo-router";
import { LinearGradient } from "expo-linear-gradient";
import Layers from "lucide-react-native/icons/layers";
import CalendarDays from "lucide-react-native/icons/calendar-days";
import CarFront from "lucide-react-native/icons/car-front";
import ShieldCheck from "lucide-react-native/icons/shield-check";
import { sastLocaleDateString, sastMonth, sastMonthStart } from "@/src/utils/sast";
import { AccountHold } from "../billing/Billing";
import { body } from "../fonts";
import { NavIcon } from "../NavIcon";
import { Page } from "../Page";
import { Sheet } from "../Sheet";
import { C, useDesk } from "../tokens";
import { useNow } from "../useNow";
import { ActionArt, DealRing } from "./DashboardArt";
import { DashboardDetails } from "./DashboardDetails";
import { dashboardCars, dealBreakdown, type Filter } from "./dashboardModel";
import { PlatformActivity } from "./PlatformActivity";
import { NO_AGENT, type Home } from "./useHome";

const Lookup = React.lazy(() => import("@/src/components/home/TuValuesGuideModal"));
const mint = "#7ce6af";
const metrics = [
  { key: "mine", icon: Layers, label: "Submissions in progress" },
  { key: "available", icon: CarFront, label: "Cars available for cover" },
  { key: "today", icon: CalendarDays, label: "New to cover today" },
  { key: "covered", icon: ShieldCheck, label: "Cars I’ve covered" },
] as const;
const tasks = [
  { key: "get", title: "Get cover", caption: "Request cover on a vehicle." },
  { key: "give", title: "Give cover", caption: "Place cover on a vehicle." },
  { key: "tu", title: "TransUnion value lookup", caption: "Check trade and retail values." },
] as const;
const surfaces = {
  normal: ["#202327", "#181a1e", "#121416"],
  action: ["#23282a", "#181c1d", "#121416"],
  dark: ["#36393e", "#25282c", "#202225"],
  mint: ["#96f4c5", "#5bde9c"],
} as const;
const clamp = (min: number, n: number, max: number) => Math.round(Math.max(min, Math.min(n, max)));
const monthName = (n: number) => sastLocaleDateString(sastMonthStart(n), "en-GB", { month: "long", year: "numeric" });

function Surface({ tone = "normal" }: { tone?: keyof typeof surfaces }) {
  return <LinearGradient pointerEvents="none" style={StyleSheet.absoluteFill} colors={surfaces[tone]}
    start={{ x: 0, y: 0 }} end={{ x: tone === "normal" || tone === "action" ? 0.55 : 0, y: 1 }} />;
}

function Card({ children, style, onPress, label, id, tone, disabled = false }: {
  children: React.ReactNode; style: ViewStyle; onPress: () => void; label: string; id: string;
  tone?: keyof typeof surfaces; disabled?: boolean;
}) {
  const [hover, setHover] = useState(false);
  const { flexDirection, alignItems, justifyContent, gap, ...frame } = style;
  return <Pressable testID={id} accessibilityRole="button" accessibilityLabel={label} disabled={disabled}
    onPress={onPress} onHoverIn={() => setHover(true)} onHoverOut={() => setHover(false)}
    style={({ pressed }) => [s.panel, frame, hover && !disabled && s.hover, pressed && s.pressed]}>
    <Surface tone={tone} />
    <View style={{ flexGrow: 1, minWidth: 0, flexDirection, alignItems, justifyContent, gap }}>{children}</View>
  </Pressable>;
}

export function DealerDashboard({ h, worklist }: { h: Home; worklist: () => void }) {
  const router = useRouter();
  const desk = useDesk();
  const { width: w, height: height } = useWindowDimensions();
  const now = useNow();
  const [filter, open] = useState<Filter | null>(null);
  const [lookup, showLookup] = useState(false);
  const [period, showPeriod] = useState(false);
  const [offset, select] = useState(0);
  const month = sastMonth(new Date(now)) - offset;
  const { data, agent } = h;
  const cars = dashboardCars(h.items, data?.given ?? null, now);
  const breakdown = dealBreakdown(data?.mine ?? [], month);
  const short = desk && height <= 760;
  const narrow = desk && w <= 1170;
  const small = w <= 390;
  const gap = desk ? short || narrow ? 12 : clamp(12, w * .0115, 22) : 10;
  const pad = desk ? short ? 15 : narrow ? 18 : clamp(20, w * .021, 40) : 12;
  const side = desk ? clamp(285, (Math.min(w, 1600) - 200 - pad * 2 - gap) / 3.6, 420) : undefined;
  const dial = desk ? Math.min((side ?? 285) - 66, clamp(142, height * (short ? .22 : .27), 320)) : clamp(78, w * .28, 146);
  const titleSize = desk ? narrow ? 18 : clamp(22, w * .0185, 34) : clamp(12, w * .036, 18);
  const iconSize = desk ? short ? 90 : clamp(86, Math.min(height * .15, (w - 600) * .16), 168) : clamp(48, w * .15, 80);
  const count = (n: number, cut?: boolean) => !data ? (h.error ? "—" : "…") : `${n}${cut ? "+" : ""}`;
  const cut = { mine: !!data?.mineCut, available: !!data?.queueCut, today: !!data?.queueCut,
    covered: !!(data?.standingCut || data?.givenCut || data?.hasOlder || !data?.given) };
  const metric = metrics.find(m => m.key === filter);
  const group = breakdown.groups.find(g => g.key === filter);
  const give = () => router.push("/cover" as never);
  const get = () => router.push("/get-cover" as never);
  const total = count(breakdown.deals.length, data?.mineCut);
  const buttons = { get, give, tu: () => showLookup(true) };

  function stats(list: readonly typeof metrics[number][]) {
    return <View style={[s.row, desk && s.flex, { gap }]}>{list.map(({ key, icon: Icon, label }) => {
      const pending = key === "covered" && data?.detailsPending;
      const value = pending ? "…" : count(cars[key].length, cut[key]);
      const size = desk ? clamp(22, w * .02, 35) : 20;
      const space = desk ? narrow ? 8 : clamp(10, w * .01, 18) : 7;
      return <Card key={key} id={"dashboard-" + key} disabled={!data || pending} onPress={() => open(key)}
        label={label + ", " + value} style={{ flex: 1, justifyContent: "center", minHeight: desk ? Math.max(106, height * (short ? .15 : .16)) : 91,
          paddingHorizontal: desk ? narrow ? 12 : clamp(13, w * .014, 25) : 11, paddingVertical: 9, gap: desk ? 6 : 4 }}>
        <View style={[s.inline, { gap: space, minHeight: desk ? 44 : 34 }]}>
          <Icon size={size} color="#dfe3e8" strokeWidth={1.65} />
          <Text style={[s.label, s.flex, { fontSize: desk ? narrow ? 14 : clamp(15, w * .0125, 22) : small ? 13 : 14 }]}>{label}</Text>
          {!small && <NavIcon name="chevron" size={16} color="#a7acb1" />}
        </View>
        <Text style={[s.number, { marginLeft: size + space, fontSize: desk ? short ? 35 : clamp(35, Math.min(w * .035, height * .054), 64) : 28 }]}>{value}</Text>
      </Card>;
    })}</View>;
  }

  return <Page testID="home-page" style={{ paddingHorizontal: pad, paddingTop: desk ? pad : 0,
    paddingBottom: desk ? pad : 0, gap, backgroundColor: "#0b0c0e", ...(desk ? { minHeight: height } : {}) }}>
    <View style={[s.inline, { gap: 12, paddingBottom: desk && !short ? 8 : 0 }]}>
      <Text accessibilityRole="header" style={[s.bold, s.flex, { fontSize: desk ? clamp(34, w * .0305, 52) : 21 }]}>Home</Text>
      <Pressable testID="dashboard-worklist" accessibilityRole="button" onPress={worklist} style={s.work}>
        <NavIcon name="submissions" size={18} color={mint} /><Text style={s.muted}>Worklist</Text>
      </Pressable>
      {desk && tasks.slice(0, 2).reverse().map(({ key, title }) => key === "give" && !agent ? null :
        <Card key={key} tone={key === "get" ? "mint" : "dark"} id={"home-" + key + "-cover"} label={title}
          style={{ ...s.button, minWidth: clamp(150, w * .11, 194), minHeight: clamp(45, height * .056, 58),
            ...(key === "get" ? s.green : {}) }} onPress={buttons[key]}>
          <NavIcon name="plus" size={22} color={key === "get" ? C.void : C.white} />
          <Text style={[s.bold, { fontSize: clamp(16, w * .012, 21), color: key === "get" ? C.void : C.white }]}>{title}</Text>
        </Card>)}
    </View>
    <AccountHold />
    {h.error && <Pressable accessibilityRole="button" onPress={h.reload} testID="home-counts-retry" style={s.work}>
      <Text style={s.warning} testID="home-counts-error">{data ? "Couldn’t refresh Home. Showing earlier data." : "Couldn’t load Home."} Tap to retry.</Text>
    </Pressable>}
    {agent && data && !data.detailsPending && !data.given && <Pressable accessibilityRole="button" onPress={h.reload} style={s.work}>
      <Text style={s.warning}>Cover history unavailable. Showing standing covers only. Tap to retry.</Text>
    </Pressable>}
    <View style={{ flexDirection: desk ? "row" : "column", gap }}>
      {desk || !agent ? stats(agent ? metrics : metrics.slice(0, 1)) : <>
        {stats(metrics.slice(0, 2))}{stats(metrics.slice(2))}
      </>}
    </View>
    {!agent && <Text style={s.muted}>{NO_AGENT}</Text>}
    <View style={{ flexDirection: desk ? "row" : "column", gap, flexGrow: desk ? 1 : 0 }}>
      <View style={{ flex: desk ? 1 : undefined, minWidth: 0, gap }}>
        <View style={[s.row, { gap, flexGrow: desk ? 1 : 0 }]}>
          {tasks.map(({ key, title, caption }) => key === "give" && !agent ? null :
            <Card key={key} tone="action" label={title} id={"dashboard-action-" + key} onPress={buttons[key]}
              style={{ flex: 1, justifyContent: "center", alignItems: "center", paddingHorizontal: desk ? 9 : 4, paddingVertical: desk && !short ? 20 : 14 }}>
              <View style={s.art}><ActionArt name={key} size={iconSize} /></View>
              <View style={{ minHeight: titleSize * 2.3, justifyContent: "center", marginTop: desk && !short ? height * .025 : 9 }}>
                <Text style={[s.bold, s.center, { fontSize: titleSize, lineHeight: Math.ceil(titleSize * 1.14) }]}>{key === "tu" ? "TransUnion\nvalue lookup" : title}</Text>
              </View>
              {desk && <>
                <Text style={[s.muted, s.center, { marginTop: short ? 6 : 9, fontSize: clamp(14, w * .0112, 20), minHeight: 42, maxWidth: 180 }]}>{caption}</Text>
                <View style={[s.round, { marginTop: short ? 9 : height * .032, width: clamp(34, height * .047, 50) }]}>
                  <Surface tone="dark" /><View><NavIcon name={key === "tu" ? "search" : "plus"} size={23} color={mint} /></View>
                </View>
              </>}
            </Card>)}
        </View>
        <View style={[s.row, { gap }]}>
          {[{ id: "submissions", name: "My submissions", icon: Layers, go: () => router.push("/submissions" as never) },
            ...(agent ? [{ id: "cover", name: "My cover", icon: ShieldCheck, go: () => open("covered") }] : [])].map(({ id, name, icon: Icon, go }) =>
            <Card key={id} label={name} id={"dashboard-link-" + id} onPress={go} disabled={id === "cover" && (!data || data.detailsPending)}
              style={{ ...s.inline, flex: 1, gap: desk ? 12 : 7, paddingHorizontal: desk ? clamp(14, w * .0165, 36) : 8, minHeight: desk ? short ? 65 : clamp(68, height * .103, 145) : 56 }}>
              <Icon size={desk ? 25 : 17} color={C.white} strokeWidth={1.7} />
              <Text style={[s.bold, s.flex, { fontSize: desk ? clamp(17, w * .014, 26) : 14 }]}>{name}</Text>
              {!small && <NavIcon name="proceed" size={desk ? 26 : 17} color={mint} />}
            </Card>)}
        </View>
      </View>
      <View style={[s.panel, { width: side, padding: desk && !narrow ? 17 : 12, paddingBottom: 5 }]}>
        <Surface />
        <View style={[s.inline, { gap: 6, flexWrap: "wrap" }]}>
          <Text accessibilityRole="header" style={[s.bold, { marginRight: "auto", fontSize: desk ? clamp(20, w * .016, 27) : 19 }]}>Deals done</Text>
          <Card id="dashboard-month" tone="dark" label={"Change deal month, " + monthName(month)} onPress={() => showPeriod(true)}
            style={{ ...s.button, paddingHorizontal: 9, minHeight: desk ? 36 : 42 }}>
            <Text style={s.label}>{offset ? monthName(month) : "This month"}</Text>
            <NavIcon name="down" size={16} color={C.white} />
          </Card>
        </View>
        {data?.mineCut && <Text style={s.warning}>Partial results · loaded submissions only</Text>}
        <View style={{ flexGrow: 1, flexDirection: desk ? "column" : "row", gap: desk ? 0 : 12, marginTop: desk ? 0 : 6 }}>
          <View style={{ flexGrow: desk ? 1 : 0, alignItems: "center", justifyContent: "center", paddingVertical: short ? 6 : 12 }}>
            <Pressable testID="dashboard-deals" accessibilityRole="button" accessibilityLabel={`Deals done, ${monthName(month)}, ${total}`}
              disabled={!data} onPress={() => open("deals")} style={({ pressed }) => [s.dial, { width: dial }, pressed && s.pressed]}>
              <DealRing {...breakdown} size={dial} />
              <View style={[StyleSheet.absoluteFill, s.centre]}>
                <Text style={[s.number, { fontSize: Math.round(dial * (total.length > 3 ? .16 : .24)) }]}>{total}</Text>
                {!small && <Text style={[s.muted, { fontSize: desk ? clamp(13, w * .0105, 18) : 11 }]}>Total deals</Text>}
              </View>
            </Pressable>
          </View>
          <View style={desk ? undefined : s.flex}>
            {breakdown.groups.map(({ key, label, color, rows }) =>
              <Pressable key={key} accessibilityRole="button" testID={"dashboard-" + key} disabled={!data}
                onPress={() => open(key)} style={({ pressed }) => [s.segment, { gap: small ? 5 : 9, minHeight: desk ? short ? 41 : clamp(45, height * .0665, 88) : 44 }, pressed && s.pressed]}>
                <View style={[s.swatch, { backgroundColor: color }]} />
                <Text style={[s.label, s.flex, { fontSize: desk ? clamp(14, w * .0103, 19) : small ? 13 : 14 }]}>{label}</Text>
                <Text style={[s.number, { fontSize: desk ? clamp(19, w * .0155, 30) : 17 }]}>{count(rows.length, data?.mineCut)}</Text>
                {!small && <NavIcon name="chevron" size={16} color="#a7acb1" />}
              </Pressable>)}
          </View>
        </View>
      </View>
    </View>
    <PlatformActivity />
    {period && <Sheet open title="Deal month" onClose={() => showPeriod(false)}>
      {Array.from({ length: 6 }, (_, i) => <Pressable key={i} accessibilityRole="button" testID={"dashboard-period-" + i}
        accessibilityState={{ selected: offset === i }} style={[s.segment, { minHeight: 46 }]} onPress={() => { select(i); showPeriod(false); }}>
        <Text style={[s.label, s.flex]}>{i === 0 ? "This month" : monthName(month + offset - i)}</Text>
        {offset === i && <NavIcon name="check" size={18} color={mint} />}
      </Pressable>)}
    </Sheet>}
    {lookup && <React.Suspense fallback={<Text style={s.muted}>Opening lookup…</Text>}>
      <Lookup visible onClose={() => showLookup(false)} />
    </React.Suspense>}
    {data && filter && <DashboardDetails key={filter} filter={filter} onClose={() => open(null)}
      title={metric?.label ?? `${group?.label ?? "Deals done"} · ${monthName(month)}`}
      rows={metric ? cars[metric.key] : filter === "deals" ? breakdown.deals : group?.rows ?? []}
      active={cars.active} standingCut={data.standingCut} partial={metric ? cut[metric.key] : data.mineCut} />}
  </Page>;
}

const s = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  row: { flexDirection: "row" },
  inline: { flexDirection: "row", alignItems: "center" },
  centre: { alignItems: "center", justifyContent: "center" },
  center: { textAlign: "center" },
  work: { flexDirection: "row", alignItems: "center", gap: 7, minHeight: 42, paddingHorizontal: 4 },
  panel: { backgroundColor: "#181a1e", borderWidth: 1, borderColor: "#3a3e42", borderTopColor: "#505459",
    borderBottomColor: "#292c30", borderRadius: 13, minWidth: 0, overflow: "hidden", boxShadow: "0 3px 7px #0005" },
  button: { flexDirection: "row", alignItems: "center", justifyContent: "center", borderRadius: 8, gap: 8,
    borderColor: "#4a4d53", borderTopColor: "#73777c", borderBottomColor: "#303339" },
  green: { backgroundColor: mint, borderColor: "#77e9a9", borderTopColor: "#ceffe3" },
  pressed: { opacity: .78, transform: [{ translateY: 1 }] },
  hover: { borderColor: "#688378", borderTopColor: "#81a092" },
  label: { ...body(500), color: "#e8e9eb", fontSize: 14, letterSpacing: -.25 },
  bold: { ...body(700), color: "#f7f8fa", letterSpacing: -.65 },
  number: { ...body(700), color: "#f7f8fa", letterSpacing: -.8, fontVariant: ["tabular-nums"] },
  muted: { ...body(400), color: "#cdd1d4", fontSize: 14 },
  warning: { ...body(500), color: C.amber, fontSize: 14, flexShrink: 1 },
  art: { filter: "drop-shadow(0 2px 0 #24583e) drop-shadow(0 4px 5px #0009)" },
  round: { overflow: "hidden", aspectRatio: 1, alignItems: "center", justifyContent: "center", borderRadius: 50,
    borderWidth: 1, borderColor: "#475053", borderTopColor: "#676f73", boxShadow: "0 2px 4px #0009" },
  dial: { aspectRatio: 1, borderRadius: 200, boxShadow: "0 4px 12px #000b" },
  segment: { flexDirection: "row", alignItems: "center", paddingVertical: 6, borderTopWidth: 1, borderColor: "#383c42" },
  swatch: { width: 10, height: 10, borderRadius: 3, borderTopWidth: 1, borderTopColor: "#ffffff77" },
});
