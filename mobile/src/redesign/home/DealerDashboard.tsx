import React, { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, useWindowDimensions, View, type ViewStyle } from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import { LinearGradient } from "expo-linear-gradient";
import Layers from "lucide-react-native/icons/layers";
import CalendarDays from "lucide-react-native/icons/calendar-days";
import CarFront from "lucide-react-native/icons/car-front";
import ShieldCheck from "lucide-react-native/icons/shield-check";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { useAuth } from "@/src/context/AuthContext";
import { authGeneration } from "@/src/context/authGeneration";
import { takeScannedDisc } from "@/src/features/scan/discScan";
import { sastLocaleDateString, sastLocaleTimeString, sastMonth, sastMonthStart } from "@/src/utils/sast";
import { AccountHold } from "../billing/Billing";
import { body, TYPE } from "../fonts";
import { warmDealerRoute } from "../nav";
import { NavIcon } from "../NavIcon";
import { DESK_TITLE, Page } from "../Page";
import { Sheet } from "../Sheet";
import { useSidebarWidth } from "../sidebarWidth";
import { C, HOME, LAYOUT, useDesk } from "../tokens";
import { TransUnionLogo, TransUnionMark } from "../TransUnionLogo";
import { FOCUS_ROOM, TextLink } from "../ui";
import { useNow } from "../useNow";
import { ActionArt, DealRing } from "./DashboardArt";
import { DashboardDetails } from "./DashboardDetails";
import { dashboardCars, dealBreakdown, type Filter } from "./dashboardModel";
import { ActivityStrip, usePlatformFeed } from "./PlatformActivity";
import { HomeAnalytics } from "./HomeAnalytics";
import { useHomeAnalytics } from "./dashboardAnalytics";
import type { LookupForm } from "./TuLookupSheet";
import { NO_AGENT, type Home } from "./useHome";
import { reportCaught } from "@/src/utils/reportError";

const Lookup = React.lazy(() => import("./TuLookupSheet"));
const same = (a: string, b: string) => !!a && a.toUpperCase().replace(/[^A-Z0-9]/g, "") === b.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** The lookup form after a disc scan. No scan (cancel, Type it): the typed form as it was. A scan that read only one
 *  of VIN and plate keeps the typed other half only when the half it read matches what was typed; otherwise that half
 *  is left empty, so a lookup never pairs one car's VIN with another car's plate. */
export function afterScan(form: LookupForm, disc: { vin?: string; plate?: string } | null): LookupForm {
  if (!disc) return form;
  const vin = disc.vin || "", plate = disc.plate || "";
  const keep = same(vin, form.vin) || same(plate, form.plate);
  const empty = !form.vin && !form.plate;  // the mileage and year belong to the car typed in: kept for that car, or a blank form (#1400 review)
  const otherCar = !!vin && !!form.vin && !same(vin, form.vin);  // two VINs decide it, whatever the plate says
  return { vin: vin || (keep ? form.vin : ""), plate: plate || (keep ? form.plate : ""), ...(!otherCar && (keep || empty) ? { ...(form.km ? { km: form.km } : {}), ...(form.year ? { year: form.year } : {}) } : {}) };
}
const mint = C.green;
const metrics = [
  { key: "mine", icon: Layers, label: "Valuations in progress" },
  { key: "available", icon: CarFront, label: "Cars available for cover" },
  { key: "today", icon: CalendarDays, label: "New to cover today" },
  { key: "covered", icon: ShieldCheck, label: "Cars covered this month" },
] as const;
const tasks = [
  { key: "get", title: "Get cover" },
  { key: "give", title: "Give cover" },
  { key: "tu", title: "TransUnion value lookup" },
] as const;
const surfaces = HOME.surfaces;
const clamp = (min: number, n: number, max: number) => Math.round(Math.max(min, Math.min(n, max)));
const monthName = (n: number) => sastLocaleDateString(sastMonthStart(n), "en-GB", { month: "long", year: "numeric" });

const dealPeriods = ["rolling", 0, 1, 2, 3, 4, 5] as const;
type DealPeriod = typeof dealPeriods[number];
const periodName = (choice: DealPeriod, current: number) =>
  choice === "rolling" ? "Last 30 days" : choice === 0 ? "This month" : monthName(current - choice);

type Action = keyof typeof HOME.actions;
type Face = readonly [string, string, string];
function Surface({ tone = "normal", action, face }: { tone?: keyof typeof surfaces; action?: Action; face?: Face }) {
  return <LinearGradient pointerEvents="none" style={StyleSheet.absoluteFill}
    colors={face ?? (action ? HOME.actions[action].surface : surfaces[tone])}
    start={{ x: 0, y: 0 }} end={{ x: face ? 1 : action ? 0.24 : tone === "normal" ? 0.55 : 0, y: 1 }} />;
}

function Card({ children, style, route, onPress, label, id, tone, action, face, disabled = false }: {
  children: React.ReactNode; style: ViewStyle; route?: string; onPress: () => void; label: string; id: string;
  tone?: keyof typeof surfaces; action?: Action; face?: Face; disabled?: boolean;
}) {
  const [hover, setHover] = useState(false);
  const [focused, setFocused] = useState(false);
  const accent = action && HOME.actions[action];
  const { flexDirection, alignItems, justifyContent, gap, ...frame } = style;
  return <Pressable testID={id} accessibilityRole="button" accessibilityLabel={label} disabled={disabled}
    onPressIn={() => { if (route) warmDealerRoute(route); }}
    onPress={onPress} onHoverIn={() => { setHover(true); if (route && !disabled) warmDealerRoute(route); }} onHoverOut={() => setHover(false)}
    onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
    style={({ pressed }) => [s.panel, frame,
      accent && { borderColor: accent.edge, borderTopColor: accent.rim, borderBottomColor: accent.edge },
      (hover || focused) && !disabled && (accent
        ? { borderColor: accent.icon[2], borderTopColor: accent.icon[1], borderBottomColor: accent.icon[2] }
        : s.hover), pressed && s.pressed]}>
    <Surface tone={tone} action={action} face={face} />
    <View style={{ flexGrow: 1, minWidth: 0, flexDirection, alignItems, justifyContent, gap }}>{children}</View>
  </Pressable>;
}

type TileKey = keyof typeof HOME.tiles;

/** A tile's count (owner, 23 Dec 2026). Null until its own figure is known: never a guess or a reassuring zero. */
type TileCount = { value: string; unit: string } | null;
const tileLabel = (title: string, count: TileCount) => count ? `${title}, ${count.value} ${count.unit}` : title;

function DesktopAction({ kind, secondary, compact, onPress, count }: {
  kind: TileKey; secondary?: boolean; compact: boolean; onPress: () => void; count: TileCount;
}) {
  const { height } = useWindowDimensions();
  const get = kind === "get";
  const title = secondary ? (get ? "My Valuations" : "My Covers") : (get ? "Get Cover" : "Give Cover");
  const caption = secondary ? (get ? "Review valuations and offers received." : "Track the cover prices you’ve offered.")
    : get ? "Request a cover price from dealers." : "Offer a cover price on a vehicle.";
  const tone = HOME.tiles[kind];
  const Icon = get ? Layers : ShieldCheck;
  const id = secondary ? (get ? "dashboard-link-submissions" : "dashboard-link-cover") : "dashboard-action-" + kind;
  return <Card id={id} route={secondary ? (get ? "/submissions" : "/my-covers") : get ? "/get-cover" : "/cover"} label={tileLabel(title, count)} onPress={onPress} action={kind}
    face={secondary ? tone.secondary : tone.face}
    style={{ flex: 1, justifyContent: "space-between", gap: 12, padding: compact ? 15 : 24,
      minHeight: compact ? 150 : clamp(182, height * .175, 222) }}>
    {!secondary && <View pointerEvents="none" aria-hidden style={s.arcs}>
      {[0, 9, 18, 27, 36].map(inset => <View key={inset} style={[s.arc, { borderColor: tone.light, left: inset, bottom: inset }]} />)}
    </View>}
    <View style={[s.row, { justifyContent: "space-between" }]}>
      <View style={{ filter: HOME.artShadow(HOME.actions[kind].depth) }}>
        {secondary ? <Icon size={compact ? 42 : 56} strokeWidth={1.35} color={tone.light} />
          : <ActionArt name={kind} size={compact ? 49 : 64} />}
      </View>
      <View style={[s.centre, s.arrow, { backgroundColor: tone.inset }]}>
        {!secondary && <LinearGradient colors={tone.arrow} style={StyleSheet.absoluteFill} />}
        <View><NavIcon name="proceed" size={20} color={secondary ? tone.light : C.void} /></View>
      </View>
    </View>
    <View style={[s.row, { alignItems: "flex-end", gap: 10 }]}>
      <View style={[s.flex, { gap: 6 }]}>
        <Text style={[s.bold, { fontSize: compact ? 22 : 28 }]}>{title}</Text>
        <Text style={s.muted}>{caption}</Text>
      </View>
      {count && <View style={{ alignItems: "flex-end" }} testID={id + "-count"}>
        <Text style={[s.number, { fontSize: compact ? 28 : 36, lineHeight: compact ? 32 : 40, color: tone.light }]}>{count.value}</Text>
        <Text style={s.muted}>{count.unit}</Text>
      </View>}
    </View>
  </Card>;
}

// DealerDashboard is keyed by Home scope. Group only its first phone paint. A slow
// source gets at most one second before we show the independent results (#1312).
// Returning from the worklist remounts the dashboard in the same scope: that is not a
// first paint, so it never brings the opening mark back. A new sign-in starts afresh.
const openedScopes = new Set<string>();
function useFirstFigures(desk: boolean, settled: boolean, partial: boolean, home: string) {
  const scope = `${authGeneration()}|${home}`;
  const [released, release] = useState(() => desk || settled || openedScopes.has(scope));
  // Group fast results for one short window. After that, let real figures through
  // without waiting for the slowest list. A completely stalled screen still has a deadline.
  const [grouped, finishGrouping] = useState(false);
  if (!released && (desk || settled || (grouped && partial))) release(true);
  useEffect(() => {
    if (released) { openedScopes.add(scope); return; }
    const group = setTimeout(() => finishGrouping(true), 100);
    const timer = setTimeout(() => release(true), 1000);
    return () => { clearTimeout(group); clearTimeout(timer); };
  }, [released, scope]);
  return released;
}

export function DealerDashboard({ h, worklist, coversView = false }: { h: Home; worklist: () => void; coversView?: boolean }) {
  const router = useRouter();
  const desk = useDesk();
  const { width: w, height } = useWindowDimensions();
  const menu = useSidebarWidth();
  const now = useNow();
  const [localFilter, setLocalFilter] = useState<Filter | null>(null);
  // A newer selection wins even before the router finishes clearing the shortcut.
  const filter = localFilter ?? (coversView ? "covered" : null);
  function clearShortcut() {
    if (coversView) router.setParams({ view: undefined });
  }
  function open(next: Filter | null) {
    clearShortcut();
    setLocalFilter(next);
  }
  // The value lookup's form, open with what it holds. Scan disc closes it (its layer would cover the scan screen) and
  // keeps the form in `away`; back on Home it reopens, with the disc's VIN and plate if one was read (#1231).
  const [lookup, showLookup] = useState<LookupForm | null>(null);
  const away = useRef<LookupForm | null>(null);
  const owner = useAuth().user?.id;
  useFocusEffect(useCallback(() => {
    const form = away.current;
    if (!form) return;
    away.current = null;
    let live = true;
    takeScannedDisc(owner, "tuLookup").catch(reportCaught("read the scanned licence disc", null))
      .then(d => live && showLookup(afterScan(form, d)));
    return () => { live = false; };
  }, [owner]));
  const scanForLookup = (form: LookupForm) => {
    away.current = form;
    showLookup(null);
    router.push({ pathname: "/(app)/scan", params: { returnPath: "tuLookup" } } as never);
  };
  const [period, showPeriod] = useState(false);
  const [choice, select] = useState<DealPeriod>("rolling");
  const rolling = choice === "rolling";
  const offset = rolling ? 0 : choice;
  const currentMonth = sastMonth(new Date(now));
  const month = currentMonth - offset;
  const dealLabel = periodName(choice, currentMonth);
  const { data, agent } = h;
  const cars = dashboardCars(h.items, data?.given ?? null, now);
  const analytics = useHomeAnalytics(now, month, offset, h.scope);
  const activity = usePlatformFeed();
  const showFigures = useFirstFigures(desk, !!h.error ||
    (!!data && !data.detailsPending && !!(analytics.snapshot || analytics.error)),
    !!(h.early || data || (analytics.snapshot && !analytics.snapshot.partial)), h.scope);
  useEffect(() => {
    // Queue Home's reads first on connection-limited phones. Code only,
    // since opening Give cover is what should record a visit.
    if (!agent || desk) return;
    const timer = setTimeout(() => warmDealerRoute("/cover"), 0);
    return () => clearTimeout(timer);
  }, [agent, desk]);
  // A dashboard full of empty cards followed by one simultaneous update still flashes.
  // Keep the app's opening mark until the first phone dashboard can paint as a unit.
  // The deadline still releases navigation if a single read stalls. Never re-enter on refresh.
  if (!showFigures) return <View testID="home-opening" accessibilityState={{ busy: true }}
    style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: HOME.canvas }}>
    <TradeAppLoading size="large" accessibilityLabel="Opening Home" />
  </View>;
  const monthly = analytics.snapshot && !analytics.snapshot.partial ? analytics.snapshot.current : null;
  // An older API may only have monthly results. Keep the partial warning until the full period is available.
  const full = rolling ? monthly?.earlier_deals && monthly.deals.concat(monthly.earlier_deals) : monthly?.deals;
  const breakdown = dealBreakdown(full ?? data?.mine ?? [], rolling ? { now } : month);
  // Even a complete active list can omit archived deals when analytics hit the vehicle or cover cap.
  const dealsCut = !full && (!!data?.mineCut || data?.totals.mine != null || !!analytics.snapshot?.partial);
  const short = desk && height < 1000;
  const narrow = desk && w <= 1170;
  const compact = narrow || short;
  const small = w <= 390;
  // Allow room for the ticker without moving the actions when Analytics is toggled.
  // Use minimums so wrapped text and notices can still grow and scroll.
  const wide = desk && w >= 1230;
  const snug = wide && height < 1100;
  const gap = wide ? clamp(6, 10 + (height - 1000) / 30, 18) : desk && !short ? 12 : 10;
  // The same edges as every other page (#1536).
  const pad = desk ? LAYOUT.gutterDesk : 12;
  const side = desk ? clamp(290, (w - menu) * .29, 480) : undefined;
  const dialLimit = snug && short ? (height < 900 ? 92 : 112) : 128;
  const dial = desk ? clamp(90, w * .07, dialLimit) : clamp(78, w * .28, 146);
  const titleSize = clamp(12, w * .036, 18);
  const iconSize = clamp(48, w * .15, 80);
  const count = (n: number, cut?: boolean, ready = !!data) =>
    !ready ? (h.error || !desk ? "—" : "…") : `${n}${cut ? "+" : ""}`;
  const spoken = (value: string) => !desk && !h.error && value === "—" ? "Loading" : value;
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
  // The exact-count preview contains open cars only. It cannot stand in for
  // the outcomes read if analytics is still loading or unavailable.
  const needsOutcomes = !full && data?.totals.mine != null;
  const dealsReady = !needsOutcomes && (!!data || (!desk && !h.error && !!full));
  const total = count(breakdown.deals.length, dealsCut, dealsReady);
  const buttons = { get, give, tu: () => { clearShortcut(); showLookup({ vin: "", plate: "" }); } };

  // Get Cover: my cars open for covers. Give Cover: the cars in its Waiting list. My Valuations: the
  // cars in progress its list shows. My Covers: the covers I gave that are still open.
  const totals = data?.totals ?? { ...h.early?.mine?.totals, ...h.early?.queue };
  const tile = (n: number | undefined, unit: string, more = false): TileCount =>
    n == null ? null : { value: `${n}${more ? "+" : ""}`, unit };
  const tiles = {
    get: tile(totals.open, "open"), give: tile(totals.available, "waiting"), tu: null,
    submissions: tile(totals.mine, "in progress"), cover: tile(data?.standing.length, "open", data?.standingCut),
  };

  const myValuations = () => router.push("/submissions" as never);
  const myCovers = () => router.push((desk ? "/my-covers" : "/history?tab=given") as never);

  function stats(list: readonly typeof metrics[number][]) {
    return <View style={[s.row, { gap }]}>{list.map(({ key, icon: Icon, label }) => {
      const pending = key === "covered" && data?.detailsPending;
      const early = key === "mine" ? h.early?.mine : null;
      const exact = data?.totals[key] ?? (key === "available" || key === "today" ? h.early?.queue?.[key] : undefined);
      const value = early ? count(early.count, early.cut, true) :
        count(exact ?? cars[key].length, exact == null && cut[key], (!!data || exact != null) && !pending);
      const review = key === "mine" && h.calls > 0;
      const size = desk ? 17 : 20;
      const space = desk ? 5 : 7;
      return <Card key={key} id={"dashboard-" + key} disabled={!data || pending} onPress={() => open(key)}
        label={label + ", " + spoken(value) + (review ? ", " + h.reviewLine : "")} style={{ flex: 1, justifyContent: "center", minHeight: desk ? (compact || snug ? 74 : 95) : 91,
          paddingHorizontal: desk ? compact ? 8 : 10 : 11, paddingVertical: snug ? 3 : desk ? 7 : 9, gap: desk ? 2 : 4 }}>
        <View style={[s.inline, { gap: space, minHeight: desk ? 32 : 34 }]}>
          <Icon size={size} color={C.paper} strokeWidth={1.65} />
          <Text style={[s.label, s.flex, { fontSize: desk || small ? 13 : 14 }]}>{label}</Text>
          {!small && <NavIcon name="chevron" size={desk ? 12 : 16} color={HOME.hint} />}
        </View>
        <View style={[s.inline, { marginLeft: size + space, gap: 9 }]}>
          <Text style={[s.number, { fontSize: desk ? 32 : 28 }]}>{value}</Text>
          {review && <Text style={[s.label, s.flex, { fontSize: 13, color: C.green }]}>
            {`${h.calls}${cut.mine && data?.totals.calls == null ? "+" : ""} to review`}
          </Text>}
        </View>
      </Card>;
    })}</View>;
  }

  function summary({ title, source, first, second, total: vehicles, unit, color, due }: typeof cars.summaries[number]) {
    const totals = data?.totals ?? (source === "mine" ? h.early?.mine?.totals : h.early?.queue);
    // A percentage needs a complete breakdown from the same response.
    const ready = !!data || (totals?.[source] != null && totals[first.key] != null && totals[second.key] != null);
    const all = totals?.[source] ?? vehicles;
    const tally = (part: typeof first | typeof second | typeof due) => totals?.[part.key] ?? part.rows.length;
    const partial = all !== tally(first) + tally(second) || (cut[source] && totals?.[source] == null);
    const percentage = ready && all && !partial ? Math.round(tally(first) * 100 / all) : null;
    return <View style={[s.panel, { width: side, paddingHorizontal: narrow ? 12 : 17, paddingTop: compact ? 11 : 16, paddingBottom: 4 }]}>
      <Surface />
      <View style={[s.inline, { justifyContent: "space-between", gap: 4, flexWrap: "wrap" }]}>
        <Text accessibilityRole="header" style={[s.bold, { fontSize: narrow ? 15 : 17 }]}>{title}</Text>
        <Text style={[s.label, { color, fontSize: 13 }]}>{percentage != null ? percentage + "% " + unit
          : !ready ? count(0) : partial ? "Partial results" : source === "mine" ? "No open valuations" : "Queue clear"}</Text>
      </View>
      <View style={[s.track, snug && { marginTop: 6, marginBottom: 2 }]} aria-hidden>
        {percentage != null && <View style={{ backgroundColor: color, width: `${percentage}%`, borderRadius: 5 }} />}
      </View>
      {[first, second].map(item =>
        <Pressable key={item.key} testID={"dashboard-" + item.key} accessibilityRole="button" {...FOCUS_ROOM}
          disabled={!data} onPress={() => open(item.key)}
          style={({ pressed, hovered }) => [s.summaryCell, { minHeight: compact ? 31 : 37 }, (pressed || hovered) && s.tint]}>
          <Text style={[s.muted, s.flex]}>{item.label}</Text>
          <Text style={[s.number, { fontSize: 19 }]}>{count(tally(item), partial, ready)}</Text>
          <NavIcon name="chevron" size={15} color={HOME.hint} />
        </Pressable>)}
      <Pressable testID={"dashboard-" + due.key} accessibilityRole="button" disabled={!data} onPress={() => open(due.key)} {...FOCUS_ROOM}
        style={({ pressed, hovered }) => [s.segment, { gap: 7, minHeight: compact ? 34 : 45, marginTop: snug ? 2 : 6 }, (pressed || hovered) && s.tint]}>
        <NavIcon name="clock" size={16} color={tally(due) ? C.amber : HOME.muted} />
        <Text style={[s.muted, s.flex, { fontSize: 13 }]}>Closing for covers within 24h</Text>
        <Text style={[s.number, { fontSize: 17, color: tally(due) ? C.amber : C.white }]}>
          {count(tally(due), cut[source] && totals?.[due.key] == null, !!data || totals?.[due.key] != null)}
        </Text>
        <NavIcon name="chevron" size={15} color={HOME.hint} />
      </Pressable>
    </View>;
  }

  const deals = <View style={[s.panel, { width: side, padding: desk ? 15 : 12, paddingBottom: 5 }, snug && { paddingTop: 8 }]}>
    <Surface />
    <View style={[s.inline, { gap: 6, flexWrap: "wrap" }]}>
      <Text accessibilityRole="header" style={[s.bold, { marginRight: "auto", fontSize: desk ? 17 : 19 }]}>Deals done</Text>
      <Card id="dashboard-month" tone="dark" label={"Change deal period, " + dealLabel} onPress={() => { clearShortcut(); showPeriod(true); }}
        style={{ ...s.button, paddingHorizontal: 9, minHeight: desk ? 31 : 44 }}>
        <Text style={s.label}>{dealLabel}</Text>
        <NavIcon name="down" size={16} color={C.white} />
      </Card>
    </View>
    {!full && data && <Text style={s.warning}>{needsOutcomes ?
      (analytics.error || analytics.snapshot?.partial ? "Deal totals unavailable" : "Checking deals…")
      : "Partial results · loaded valuations only"}</Text>}
    <View style={{ flexGrow: 1, flexDirection: "row", gap: 12, marginTop: snug ? 2 : 6, alignItems: "center" }}>
      <View style={{ alignItems: "center", justifyContent: "center", paddingVertical: desk ? 4 : 12 }}>
        <Pressable testID="dashboard-deals" accessibilityRole="button" accessibilityLabel={`Deals done, ${dealLabel}, ${spoken(total)}`}
          disabled={!data || needsOutcomes} onPress={() => open("deals")} style={({ pressed }) => [s.dial, { width: dial }, pressed && s.pressed]}>
          <DealRing {...breakdown} size={dial} />
          <View style={[StyleSheet.absoluteFill, s.centre]}>
            <Text style={[s.number, { fontSize: Math.round(dial * (total.length > 3 ? .16 : .24)) }]}>{total}</Text>
            {!small && dial >= 90 && <Text style={[s.muted, { fontSize: 11 }]}>Total deals</Text>}
          </View>
        </Pressable>
      </View>
      <View style={s.flex}>
        {breakdown.groups.map(({ key, label, color, rows }) =>
          <Pressable key={key} accessibilityRole="button" testID={"dashboard-" + key} disabled={!data || needsOutcomes} {...FOCUS_ROOM}
            accessibilityLabel={!desk && !dealsReady && !h.error ? label + ", Loading" : undefined}
            onPress={() => open(key)} style={({ pressed }) => [s.segment, { gap: small ? 5 : 9, minHeight: desk ? 32 : 44 }, pressed && s.pressed]}>
            <View style={[s.swatch, { backgroundColor: color }]} />
            <Text style={[s.label, s.flex, { fontSize: desk || small ? 13 : 14 }]}>{label}</Text>
            <Text style={[s.number, { fontSize: 17 }]}>{count(rows.length, dealsCut, dealsReady)}</Text>
            {!small && !desk && <NavIcon name="chevron" size={16} color={HOME.hint} />}
          </Pressable>)}
      </View>
    </View>
  </View>;

  return <Page testID="home-page" style={{ paddingHorizontal: pad, paddingTop: desk ? LAYOUT.pageTop : 0,
    paddingBottom: desk ? LAYOUT.pageBottom : 0, gap, backgroundColor: HOME.canvas }}>
    <View style={[s.inline, { gap: 12 }]}>
      <View style={[s.flex, desk && s.inline]}>
        <Text accessibilityRole="header" style={[desk ? DESK_TITLE : { ...body(700), fontSize: 21 }, { color: C.white }]}>Home</Text>
        {data && (data.totals.mine != null || data.totals.available != null) &&
          <View style={[s.inline, { gap: 5 }, desk && s.timeDivider]}>
            <NavIcon name="clock" size={desk ? 16 : 14} color={h.error ? C.amber : mint} />
            <Text testID="home-updated" style={[s.updated, desk && { fontSize: 14 }]}>
              Updated <Text style={s.time}>{sastLocaleTimeString(data.at, "en-GB", { hour: "2-digit", minute: "2-digit" })}</Text>
            </Text>
          </View>}
      </View>
      <Card id="dashboard-worklist" label="Worklist" onPress={worklist} style={{ ...s.button, paddingHorizontal: 14, minHeight: 44 }}>
        <NavIcon name="submissions" size={18} color={mint} /><Text style={s.label}>Worklist</Text>
      </Card>
    </View>
    <AccountHold />
    {h.error && <Pressable accessibilityRole="button" onPress={h.reload} testID="home-counts-retry" style={s.work}>
      <Text style={s.warning} testID="home-counts-error">{data ? "Couldn’t refresh Home. Showing earlier data." : "Couldn’t load Home."} Tap to retry.</Text>
    </Pressable>}
    {agent && data && !data.detailsPending && !data.given && <Pressable accessibilityRole="button" onPress={h.reload} style={s.work}>
      <Text style={s.warning}>Cover history unavailable. Showing active covers from this month only. Tap to retry.</Text>
    </Pressable>}
    {desk ? <>
      <View style={[s.row, { gap }]}>
        <DesktopAction kind="get" compact={compact} onPress={get} count={tiles.get} />
        {agent ? <DesktopAction kind="give" compact={compact} onPress={give} count={tiles.give} />
          : <DesktopAction kind="get" secondary compact={compact} onPress={myValuations} count={tiles.submissions} />}
        {summary(cars.summaries[0])}
      </View>
      {agent && <View style={[s.row, { gap }]}>
        <DesktopAction kind="get" secondary compact={compact} onPress={myValuations} count={tiles.submissions} />
        <DesktopAction kind="give" secondary compact={compact} onPress={myCovers} count={tiles.cover} />
        {summary(cars.summaries[1])}
      </View>}
      <View style={[s.row, { gap }]}>
        <View style={[s.flex, { gap }]}>
          <Card id="dashboard-action-tu" label="TransUnion value lookup" onPress={buttons.tu}
            style={{ ...s.inline, flexGrow: 1, gap: narrow ? 14 : 26, paddingHorizontal: compact ? 16 : 26, minHeight: compact ? 61 : 75 }}>
            <TransUnionLogo height={narrow ? 28 : 41} color={C.white} />
            <View style={[s.flex, { gap: 3, borderLeftWidth: 1, borderColor: HOME.divider, paddingLeft: narrow ? 14 : 26 }]}>
              <Text style={[s.bold, { fontSize: 18 }]}>Value lookup</Text>
              <Text style={s.muted}>Check trade and retail values.</Text>
            </View>
            <NavIcon name="proceed" size={22} color={C.white} />
          </Card>
          {agent && narrow ? <>{stats(metrics.slice(0, 2))}{stats(metrics.slice(2))}</> : stats(agent ? metrics : metrics.slice(0, 1))}
        </View>
        {deals}
      </View>
    </> : <>
      {agent ? <>{stats(metrics.slice(0, 2))}{stats(metrics.slice(2))}</> : stats(metrics.slice(0, 1))}
      <View style={[s.row, { gap }]}>
        {tasks.map(({ key, title }) => key === "give" && !agent ? null :
          <Card key={key} action={key} route={key === "give" ? "/cover" : key === "get" ? "/get-cover" : undefined} label={tileLabel(title, tiles[key])} id={"dashboard-action-" + key} onPress={buttons[key]}
            style={{ flex: 1, justifyContent: "center", alignItems: "center", paddingHorizontal: 4, paddingVertical: 14 }}>
            <View style={{ filter: HOME.artShadow(HOME.actions[key].depth) }}>
              {key === "tu" ? <TransUnionMark size={iconSize * 106 / 112} color={C.white} /> : <ActionArt name={key} size={iconSize} />}
            </View>
            <View style={{ minHeight: titleSize * 2.3, justifyContent: tiles[key] ? "flex-start" : "center", marginTop: 9 }}>
              <Text style={[s.bold, s.center, { fontSize: titleSize, lineHeight: Math.ceil(titleSize * 1.14) }]}>{key === "tu" ? "TransUnion\nvalue lookup" : title}</Text>
            </View>
            {tiles[key] && <Text testID={`dashboard-action-${key}-count`} style={[s.number, s.phoneCount, { color: HOME.tiles[key as TileKey].light }]}>{tiles[key].value}</Text>}
          </Card>)}
      </View>
      <View style={[s.row, { gap }]}>
        {/* Styled like the Get and Give cover buttons above them (owner, 16 Dec 2026, #1219). */}
        {[{ id: "submissions" as const, name: "My Valuations", icon: Layers, go: myValuations, action: "get" as const },
          ...(agent ? [{ id: "cover" as const, name: "My Covers", icon: ShieldCheck, go: myCovers, action: "give" as const }] : [])].map(({ id, name, icon: Icon, go, action }) =>
          <Card key={id} route={id === "submissions" ? "/submissions" : "/history"} label={tileLabel(name, tiles[id])} id={"dashboard-link-" + id} onPress={go}
            action={action} style={{ ...s.inline, flex: 1, gap: 7, paddingHorizontal: 8, minHeight: 56 }}>
            <Icon size={17} color={HOME.tiles[action].light} strokeWidth={1.7} />
            <Text style={[s.bold, s.flex, { fontSize: 14 }]}>{name}</Text>
            {tiles[id] && <Text testID={`dashboard-link-${id}-count`} style={[s.number, { fontSize: 17, color: HOME.tiles[action].light }]}>{tiles[id].value}</Text>}
            {!small && <NavIcon name="proceed" size={17} color={mint} />}
          </Card>)}
      </View>
      {deals}
    </>}
    {/* Not a dead end: ask support for cover-agent access (#408). */}
    {!agent && <View style={[s.row, { gap: 8, flexWrap: "wrap", alignItems: "center" }]}>
      <Text style={s.muted}>{NO_AGENT}</Text>
      <TextLink inline size={14} label="Contact support" onPress={() => router.push("/support" as never)} testID="home-no-agent-support" />
    </View>}
    <HomeAnalytics key={h.scope} wide={wide} now={now} month={month} mine={cars.mine} ready={!!data}
      cut={cut.mine} totals={data?.totals} gap={gap} onOpenDetails={clearShortcut} {...analytics} />
    <ActivityStrip feed={activity} onOpenDetails={clearShortcut} />
    {period && <Sheet open title="Deal period" onClose={() => showPeriod(false)}>
      {dealPeriods.map(i => <Pressable key={i} accessibilityRole="button" testID={"dashboard-period-" + i}
        accessibilityState={{ selected: choice === i }} style={[s.segment, { minHeight: 46 }]} onPress={() => { select(i); showPeriod(false); }}>
        <Text style={[s.label, s.flex]}>{periodName(i, currentMonth)}</Text>
        {choice === i && <NavIcon name="check" size={18} color={mint} />}
      </Pressable>)}
    </Sheet>}
    {lookup && <React.Suspense fallback={<Text style={s.muted}>Opening lookup…</Text>}>
      <Lookup initial={lookup} onScan={scanForLookup} onClose={() => showLookup(null)} />
    </React.Suspense>}
    {data && filter && !(filter === "covered" && data.detailsPending) && <DashboardDetails key={filter} filter={filter}
      onClose={() => open(null)}
      title={selected?.label ?? metric?.label ?? `${group?.label ?? "Deals done"} · ${dealLabel}`}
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
  work: { flexDirection: "row", alignItems: "center", gap: 7, minHeight: 44, paddingHorizontal: 4 },
  panel: { backgroundColor: HOME.panel, borderWidth: 1, borderColor: HOME.edge, borderTopColor: HOME.light,
    borderBottomColor: HOME.base, borderRadius: 13, minWidth: 0, overflow: "hidden", boxShadow: HOME.panelShadow },
  button: { flexDirection: "row", alignItems: "center", justifyContent: "center", borderRadius: 8, gap: 8,
    borderColor: HOME.button, borderTopColor: HOME.buttonLight, borderBottomColor: HOME.buttonBase },
  arrow: { width: 37, height: 37, borderRadius: 20, overflow: "hidden", boxShadow: HOME.panelShadow },
  arcs: { position: "absolute", top: -24, right: -24, width: 124, height: 140, opacity: .055, overflow: "hidden" },
  arc: { position: "absolute", width: 330, height: 330, borderRadius: 165, borderWidth: 1 },
  pressed: { opacity: .78, transform: [{ translateY: 1 }] },
  hover: { borderColor: HOME.hover, borderTopColor: HOME.hoverLight },
  label: { ...body(500), color: C.paper, fontSize: 14, letterSpacing: -.25 },
  bold: { ...body(700), color: C.white, letterSpacing: -.65 },
  number: { ...body(700), color: C.white, letterSpacing: -.8, fontVariant: ["tabular-nums"] },
  phoneCount: { position: "absolute", right: 6, bottom: -8, fontSize: 17, lineHeight: 20 },
  muted: { ...body(400), color: HOME.muted, fontSize: 14 },
  timeDivider: { marginLeft: 16, paddingLeft: 16, borderLeftWidth: 1, borderColor: HOME.divider },
  updated: { ...body(400), color: HOME.hint, fontSize: 13, lineHeight: 18, flexShrink: 1 },
  time: { ...body(600), color: C.paper, fontVariant: ["tabular-nums"] },
  warning: { ...body(500), color: C.amber, fontSize: 14, flexShrink: 1 },
  track: { marginTop: 12, marginBottom: 7, height: 5, borderRadius: 5, backgroundColor: HOME.track, flexDirection: "row" },
  summaryCell: { flexDirection: "row", alignItems: "center", gap: 8, flexGrow: 1 },
  tint: { backgroundColor: C.wash },
  dial: { aspectRatio: 1, borderRadius: 200, boxShadow: HOME.dialShadow },
  segment: { flexDirection: "row", alignItems: "center", paddingVertical: 6, borderTopWidth: 1, borderColor: HOME.divider },
  swatch: { width: 10, height: 10, borderRadius: 3, borderTopWidth: 1, borderTopColor: HOME.swatch },
});
