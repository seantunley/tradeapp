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
import { body, TYPE } from "../fonts";
import { NavIcon } from "../NavIcon";
import { Page } from "../Page";
import { Sheet } from "../Sheet";
import { C, HOME, useDesk } from "../tokens";
import { useNow } from "../useNow";
import { ActionArt, DealRing } from "./DashboardArt";
import { DashboardDetails } from "./DashboardDetails";
import { dashboardCars, dealBreakdown, type Filter } from "./dashboardModel";
import { PlatformActivity } from "./PlatformActivity";
import { HomeAnalytics } from "./HomeAnalytics";
import { useHomeAnalytics } from "./dashboardAnalytics";
import { NO_AGENT, type Home } from "./useHome";

const Lookup = React.lazy(() => import("./TuLookupSheet"));
const mint = C.green;
const metrics = [
  { key: "mine", icon: Layers, label: "Valuations in progress" },
  { key: "available", icon: CarFront, label: "Cars available for cover" },
  { key: "today", icon: CalendarDays, label: "New to cover today" },
  { key: "covered", icon: ShieldCheck, label: "Cars covered this month" },
] as const;
const tasks = [
  { key: "get", title: "Get cover", caption: "Request cover on a vehicle." },
  { key: "give", title: "Give cover", caption: "Place cover on a vehicle." },
  { key: "tu", title: "TransUnion value lookup", caption: "Check trade and retail values." },
] as const;
const surfaces = HOME.surfaces;
const clamp = (min: number, n: number, max: number) => Math.round(Math.max(min, Math.min(n, max)));
const monthName = (n: number) => sastLocaleDateString(sastMonthStart(n), "en-GB", { month: "long", year: "numeric" });

type Action = keyof typeof HOME.actions;
function Surface({ tone = "normal", action }: { tone?: keyof typeof surfaces; action?: Action }) {
  return <LinearGradient pointerEvents="none" style={StyleSheet.absoluteFill}
    colors={action ? HOME.actions[action].surface : surfaces[tone]}
    start={{ x: 0, y: 0 }} end={{ x: action ? 0.24 : tone === "normal" ? 0.55 : 0, y: 1 }} />;
}

function Card({ children, style, onPress, label, id, tone, action, disabled = false }: {
  children: React.ReactNode; style: ViewStyle; onPress: () => void; label: string; id: string;
  tone?: keyof typeof surfaces; action?: Action; disabled?: boolean;
}) {
  const [hover, setHover] = useState(false);
  const [focused, setFocused] = useState(false);
  const accent = action && HOME.actions[action];
  const { flexDirection, alignItems, justifyContent, gap, ...frame } = style;
  return <Pressable testID={id} accessibilityRole="button" accessibilityLabel={label} disabled={disabled}
    onPress={onPress} onHoverIn={() => setHover(true)} onHoverOut={() => setHover(false)}
    onFocus={accent ? () => setFocused(true) : undefined} onBlur={accent ? () => setFocused(false) : undefined}
    style={({ pressed }) => [s.panel, frame,
      accent && { borderColor: accent.edge, borderTopColor: accent.rim, borderBottomColor: accent.edge },
      (hover || focused) && !disabled && (accent
        ? { borderColor: accent.icon[2], borderTopColor: accent.icon[1], borderBottomColor: accent.icon[2] }
        : s.hover), pressed && s.pressed]}>
    <Surface tone={tone} action={action} />
    <View style={{ flexGrow: 1, minWidth: 0, flexDirection, alignItems, justifyContent, gap }}>{children}</View>
  </Pressable>;
}

export function DealerDashboard({ h, worklist }: { h: Home; worklist: () => void }) {
  const router = useRouter();
  const desk = useDesk();
  const { width: w, height } = useWindowDimensions();
  const now = useNow();
  const [filter, open] = useState<Filter | null>(null);
  const [lookup, showLookup] = useState(false);
  const [period, showPeriod] = useState(false);
  const [offset, select] = useState(0);
  const month = sastMonth(new Date(now)) - offset;
  const { data, agent } = h;
  const cars = dashboardCars(h.items, data?.given ?? null, now);
  const analytics = useHomeAnalytics(now, month, offset, h.scope);
  const full = analytics.snapshot && !analytics.snapshot.partial ? analytics.snapshot.current : null;
  const breakdown = dealBreakdown(full?.deals ?? data?.mine ?? [], month);
  const dealsCut = !full && !!data?.mineCut;
  const short = desk && height <= 760;
  const narrow = desk && w <= 1170;
  const small = w <= 390;
  const gap = desk && !short ? 14 : 10;
  const pad = desk ? short || narrow ? 14 : 22 : 12;
  const side = desk ? clamp(320, w * .29, 470) : undefined;
  const dial = desk ? clamp(98, w * .092, 142) : clamp(78, w * .28, 146);
  const titleSize = desk ? narrow ? 16 : 19 : clamp(12, w * .036, 18);
  const iconSize = desk ? short || narrow ? 52 : 64 : clamp(48, w * .15, 80);
  const count = (n: number, cut?: boolean) => !data ? (h.error ? "—" : "…") : `${n}${cut ? "+" : ""}`;
  const cut = { mine: !!data?.mineCut, available: !!data?.queueCut, today: !!data?.queueCut,
    covered: !!(data?.givenCut || !data?.given) };
  const metric = metrics.find(m => m.key === filter);
  const summaries = agent ? cars.summaries : cars.summaries.slice(0, 1);
  const selected = summaries.flatMap(part => [part.first, part.second, part.due].map(item => ({
    ...item, partial: cut[part.source] || (item !== part.due && part.first.rows.length + part.second.rows.length !== part.total),
  }))).find(item => item.key === filter);
  const group = breakdown.groups.find(g => g.key === filter);
  const give = () => router.push("/cover" as never);
  const get = () => router.push("/get-cover" as never);
  const total = count(breakdown.deals.length, dealsCut);
  const buttons = { get, give, tu: () => showLookup(true) };

  function stats(list: readonly typeof metrics[number][]) {
    return <View style={[s.row, desk && s.flex, { gap }]}>{list.map(({ key, icon: Icon, label }) => {
      const pending = key === "covered" && data?.detailsPending;
      const value = pending ? "…" : count(cars[key].length, cut[key]);
      const size = desk ? 22 : 20;
      const space = desk ? narrow ? 8 : 10 : 7;
      return <Card key={key} id={"dashboard-" + key} disabled={!data || pending} onPress={() => open(key)}
        label={label + ", " + value + (key === "mine" && h.calls ? ", " + h.reviewLine : "")} style={{ flex: 1, justifyContent: "center", minHeight: desk ? short ? 82 : 94 : 91,
          paddingHorizontal: desk ? narrow ? 12 : 16 : 11, paddingVertical: desk ? 7 : 9, gap: desk ? 2 : 4 }}>
        <View style={[s.inline, { gap: space, minHeight: desk ? 32 : 34 }]}>
          <Icon size={size} color={C.paper} strokeWidth={1.65} />
          <Text style={[s.label, s.flex, { fontSize: desk ? narrow ? 14 : 15 : small ? 13 : 14 }]}>{label}</Text>
          {!small && <NavIcon name="chevron" size={16} color={HOME.hint} />}
        </View>
        <View style={[s.inline, { marginLeft: size + space, gap: 9 }]}>
          <Text style={[s.number, { fontSize: desk ? 32 : 28 }]}>{value}</Text>
          {key === "mine" && h.calls > 0 && <Text style={[s.label, s.flex, { fontSize: 13, color: C.green }]}>
            {desk && !narrow ? h.reviewLine : `${h.calls}${cut.mine ? "+" : ""} to review`}
          </Text>}
        </View>
      </Card>;
    })}</View>;
  }

  return <Page testID="home-page" style={{ paddingHorizontal: pad, paddingTop: desk ? pad : 0,
    paddingBottom: desk ? pad : 0, gap, backgroundColor: HOME.canvas }}>
    <View style={[s.inline, { gap: 12 }]}>
      <Text accessibilityRole="header" style={[s.flex, desk ? TYPE.displayMd : { ...body(700), fontSize: 21 }, { color: C.white }]}>Home</Text>
      <Pressable testID="dashboard-worklist" accessibilityRole="button" onPress={worklist} style={s.work}>
        <NavIcon name="submissions" size={18} color={mint} /><Text style={s.muted}>Worklist</Text>
      </Pressable>
      {desk && tasks.slice(0, 2).reverse().map(({ key, title }) => key === "give" && !agent ? null :
        <Card key={key} tone={key === "get" ? "mint" : "dark"} id={"home-" + key + "-cover"} label={title}
          style={{ ...s.button, minWidth: 134, minHeight: 41,
            ...(key === "get" ? s.green : {}) }} onPress={buttons[key]}>
          <NavIcon name="plus" size={22} color={key === "get" ? C.void : C.white} />
          <Text style={[s.bold, { fontSize: 15, color: key === "get" ? C.void : C.white }]}>{title}</Text>
        </Card>)}
    </View>
    <AccountHold />
    {h.error && <Pressable accessibilityRole="button" onPress={h.reload} testID="home-counts-retry" style={s.work}>
      <Text style={s.warning} testID="home-counts-error">{data ? "Couldn’t refresh Home. Showing earlier data." : "Couldn’t load Home."} Tap to retry.</Text>
    </Pressable>}
    {agent && data && !data.detailsPending && !data.given && <Pressable accessibilityRole="button" onPress={h.reload} style={s.work}>
      <Text style={s.warning}>Cover history unavailable. Showing active covers from this month only. Tap to retry.</Text>
    </Pressable>}
    <View style={{ flexDirection: desk ? "row" : "column", gap }}>
      {desk || !agent ? stats(agent ? metrics : metrics.slice(0, 1)) : <>
        {stats(metrics.slice(0, 2))}{stats(metrics.slice(2))}
      </>}
    </View>
    {!agent && <Text style={s.muted}>{NO_AGENT}</Text>}
    <View style={{ flexDirection: desk ? "row" : "column", gap }}>
      <View style={{ flex: desk ? 1 : undefined, minWidth: 0, gap }}>
        <View style={[s.row, { gap, flexGrow: desk ? 1 : 0 }]}>
          {tasks.map(({ key, title, caption }) => key === "give" && !agent ? null :
            <Card key={key} action={key} label={title} id={"dashboard-action-" + key} onPress={buttons[key]}
              style={{ flex: 1, justifyContent: "center", alignItems: "center", paddingHorizontal: desk ? 9 : 4, paddingVertical: desk ? 10 : 14 }}>
              <View style={{ filter: HOME.artShadow(HOME.actions[key].depth) }}>
                <ActionArt name={key} size={iconSize} />
              </View>
              <View style={{ minHeight: titleSize * 2.3, justifyContent: "center", marginTop: desk ? 5 : 9 }}>
                <Text style={[s.bold, s.center, { fontSize: titleSize, lineHeight: Math.ceil(titleSize * 1.14) }]}>{key === "tu" ? "TransUnion\nvalue lookup" : title}</Text>
              </View>
              {desk && !narrow && !short && <Text style={[s.caption, s.center]}>{caption}</Text>}
            </Card>)}
        </View>
        <View style={[s.row, { gap }]}>
          {[{ id: "submissions", name: "My Valuations", icon: Layers, go: () => router.push("/submissions" as never) },
            ...(agent ? [{ id: "cover", name: "My cover", icon: ShieldCheck, go: () => open("covered") }] : [])].map(({ id, name, icon: Icon, go }) =>
            <Card key={id} label={name} id={"dashboard-link-" + id} onPress={go} disabled={id === "cover" && (!data || data.detailsPending)}
              style={{ ...s.inline, flex: 1, gap: desk ? 12 : 7, paddingHorizontal: desk ? 14 : 8, minHeight: desk ? 50 : 56 }}>
              <Icon size={desk ? 20 : 17} color={C.white} strokeWidth={1.7} />
              <Text style={[s.bold, s.flex, { fontSize: desk ? 16 : 14 }]}>{name}</Text>
              {!small && <NavIcon name="proceed" size={desk ? 20 : 17} color={mint} />}
            </Card>)}
        </View>
      </View>
      <View style={[s.panel, { width: side, padding: 12, paddingBottom: 5 }]}>
        <Surface />
        <View style={[s.inline, { gap: 6, flexWrap: "wrap" }]}>
          <Text accessibilityRole="header" style={[s.bold, { marginRight: "auto", fontSize: 19 }]}>Deals done</Text>
          <Card id="dashboard-month" tone="dark" label={"Change deal month, " + monthName(month)} onPress={() => showPeriod(true)}
            style={{ ...s.button, paddingHorizontal: 9, minHeight: desk ? 36 : 42 }}>
            <Text style={s.label}>{offset ? monthName(month) : "This month"}</Text>
            <NavIcon name="down" size={16} color={C.white} />
          </Card>
        </View>
        {!full && data && <Text style={s.warning}>Partial results · loaded valuations only</Text>}
        <View style={{ flexGrow: 1, flexDirection: "row", gap: 12, marginTop: 6, alignItems: "center" }}>
          <View style={{ alignItems: "center", justifyContent: "center", paddingVertical: desk ? 4 : 12 }}>
            <Pressable testID="dashboard-deals" accessibilityRole="button" accessibilityLabel={`Deals done, ${monthName(month)}, ${total}`}
              disabled={!data} onPress={() => open("deals")} style={({ pressed }) => [s.dial, { width: dial }, pressed && s.pressed]}>
              <DealRing {...breakdown} size={dial} />
              <View style={[StyleSheet.absoluteFill, s.centre]}>
                <Text style={[s.number, { fontSize: Math.round(dial * (total.length > 3 ? .16 : .24)) }]}>{total}</Text>
                {!small && dial >= 108 && <Text style={[s.muted, { fontSize: 11 }]}>Total deals</Text>}
              </View>
            </Pressable>
          </View>
          <View style={s.flex}>
            {breakdown.groups.map(({ key, label, color, rows }) =>
              <Pressable key={key} accessibilityRole="button" testID={"dashboard-" + key} disabled={!data}
                onPress={() => open(key)} style={({ pressed }) => [s.segment, { gap: small ? 5 : 9, minHeight: 44 }, pressed && s.pressed]}>
                <View style={[s.swatch, { backgroundColor: color }]} />
                <Text style={[s.label, s.flex, { fontSize: small ? 13 : 14 }]}>{label}</Text>
                <Text style={[s.number, { fontSize: 17 }]}>{count(rows.length, dealsCut)}</Text>
                {!small && <NavIcon name="chevron" size={16} color={HOME.hint} />}
              </Pressable>)}
          </View>
        </View>
      </View>
    </View>
    {desk && <View style={[s.row, { gap }]}>
      {summaries.map(({ title, source, first, second, total: vehicles, unit, color, due }) => {
        const incomplete = vehicles !== first.rows.length + second.rows.length;
        const partial = incomplete || cut[source];
        const percentage = data && vehicles && !partial ? Math.round(first.rows.length * 100 / vehicles) : null;
        return <View key={source} style={[s.panel, s.flex, { paddingHorizontal: 18, paddingTop: 14, gap: 12 }]}>
          <Surface />
          <View style={[s.inline, { gap: 10 }]}>
            <Text accessibilityRole="header" style={[s.bold, s.flex, { fontSize: 18 }]}>{title}</Text>
            <Text style={[s.label, { color }]}>{percentage != null ? percentage + "% " + unit
              : !data ? count(0) : partial ? "Partial results" : source === "mine" ? "No open valuations" : "Queue clear"}</Text>
          </View>
          <View style={s.track} aria-hidden>
            {percentage != null && <View style={{ backgroundColor: color, width: `${percentage}%`, borderRadius: 5 }} />}
          </View>
          <View style={s.row}>
            {[first, second].map(item =>
              <Pressable key={item.key} testID={"dashboard-" + item.key} accessibilityRole="button"
                disabled={!data} onPress={() => open(item.key)}
                style={({ pressed, hovered }) => [s.flex, s.summaryCell, item === second && s.split, (pressed || hovered) && s.tint]}>
                <View style={s.flex}>
                  <Text style={s.muted}>{item.label}</Text>
                  <Text style={[s.number, { fontSize: 25 }]}>{count(item.rows.length, partial)}</Text>
                </View>
                <NavIcon name="chevron" size={16} color={HOME.hint} />
              </Pressable>)}
          </View>
          <Pressable testID={"dashboard-" + due.key} accessibilityRole="button" disabled={!data} onPress={() => open(due.key)}
            style={({ pressed, hovered }) => [s.segment, { gap: 9, minHeight: 45 }, (pressed || hovered) && s.tint]}>
            <NavIcon name="clock" size={17} color={due.rows.length ? C.amber : C.paper} />
            <Text style={[s.label, s.flex]}>Leaving the feed within 24h</Text>
            <Text style={[s.number, { fontSize: 17, color: due.rows.length ? C.amber : C.white }]}>{count(due.rows.length, cut[source])}</Text>
            <NavIcon name="chevron" size={16} color={HOME.hint} />
          </Pressable>
        </View>;
      })}
    </View>}
    <HomeAnalytics key={h.scope} now={now} month={month} mine={cars.mine} ready={!!data}
      cut={cut.mine} gap={gap} {...analytics} />
    <PlatformActivity />
    {period && <Sheet open title="Deal month" onClose={() => showPeriod(false)}>
      {Array.from({ length: 6 }, (_, i) => <Pressable key={i} accessibilityRole="button" testID={"dashboard-period-" + i}
        accessibilityState={{ selected: offset === i }} style={[s.segment, { minHeight: 46 }]} onPress={() => { select(i); showPeriod(false); }}>
        <Text style={[s.label, s.flex]}>{i === 0 ? "This month" : monthName(month + offset - i)}</Text>
        {offset === i && <NavIcon name="check" size={18} color={mint} />}
      </Pressable>)}
    </Sheet>}
    {lookup && <React.Suspense fallback={<Text style={s.muted}>Opening lookup…</Text>}>
      <Lookup onClose={() => showLookup(false)} />
    </React.Suspense>}
    {data && filter && <DashboardDetails key={filter} filter={filter} onClose={() => open(null)}
      title={selected?.label ?? metric?.label ?? `${group?.label ?? "Deals done"} · ${monthName(month)}`}
      rows={selected?.rows ?? (metric ? cars[metric.key] : filter === "deals" ? breakdown.deals : group?.rows ?? [])}
      active={cars.active} standingCut={data.standingCut} partial={selected?.partial ?? (metric ? cut[metric.key] : !full)} />}
  </Page>;
}

const s = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  row: { flexDirection: "row" },
  inline: { flexDirection: "row", alignItems: "center" },
  centre: { alignItems: "center", justifyContent: "center" },
  center: { textAlign: "center" },
  work: { flexDirection: "row", alignItems: "center", gap: 7, minHeight: 42, paddingHorizontal: 4 },
  panel: { backgroundColor: HOME.panel, borderWidth: 1, borderColor: HOME.edge, borderTopColor: HOME.light,
    borderBottomColor: HOME.base, borderRadius: 13, minWidth: 0, overflow: "hidden", boxShadow: HOME.panelShadow },
  button: { flexDirection: "row", alignItems: "center", justifyContent: "center", borderRadius: 8, gap: 8,
    borderColor: HOME.button, borderTopColor: HOME.buttonLight, borderBottomColor: HOME.buttonBase },
  green: { backgroundColor: mint, borderColor: C.green, borderTopColor: HOME.highlight },
  pressed: { opacity: .78, transform: [{ translateY: 1 }] },
  hover: { borderColor: HOME.hover, borderTopColor: HOME.hoverLight },
  label: { ...body(500), color: C.paper, fontSize: 14, letterSpacing: -.25 },
  bold: { ...body(700), color: C.white, letterSpacing: -.65 },
  number: { ...body(700), color: C.white, letterSpacing: -.8, fontVariant: ["tabular-nums"] },
  muted: { ...body(400), color: HOME.muted, fontSize: 14 },
  warning: { ...body(500), color: C.amber, fontSize: 14, flexShrink: 1 },
  caption: { ...body(500), color: HOME.caption, fontSize: 14, marginTop: 4 },
  track: { height: 7, borderRadius: 5, backgroundColor: HOME.track, flexDirection: "row" },
  summaryCell: { flexDirection: "row", alignItems: "center", paddingRight: 10, minHeight: 48 },
  split: { borderLeftWidth: 1, borderColor: HOME.divider, paddingLeft: 16, paddingRight: 0 },
  tint: { backgroundColor: C.wash },
  dial: { aspectRatio: 1, borderRadius: 200, boxShadow: HOME.dialShadow },
  segment: { flexDirection: "row", alignItems: "center", paddingVertical: 6, borderTopWidth: 1, borderColor: HOME.divider },
  swatch: { width: 10, height: 10, borderRadius: 3, borderTopWidth: 1, borderTopColor: HOME.swatch },
});
