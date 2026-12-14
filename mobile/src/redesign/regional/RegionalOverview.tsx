/**
 * Regional reporting on one page, in the look of Home (#972): the totals, every dealership with its own results, the
 * chosen dealership's results and team, and who needs attention. Read-only. Two people see it: a dealer who was given
 * regional reporting (/regional, beside the dealer menu) and a regional manager with a sign-in of their own
 * (RegionalWorkspace). The server decides which dealerships, and sends live ones from one dealer group.
 */
import React, { useState } from "react";
import { Pressable, StyleSheet, Text, useWindowDimensions, View, type StyleProp, type ViewStyle } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import BadgeDollarSign from "lucide-react-native/icons/badge-dollar-sign";
import CircleCheck from "lucide-react-native/icons/circle-check";
import CircleX from "lucide-react-native/icons/circle-x";
import Clock from "lucide-react-native/icons/clock";
import Layers from "lucide-react-native/icons/layers";
import Percent from "lucide-react-native/icons/percent";

import { PROVINCES } from "@/src/features/dealers/addressLines";
import type { Metrics } from "@/src/features/dealers/useRegionalPerformance";
import { body } from "../fonts";
import { SelectBox } from "../give/SelectBox";
import { DealRing } from "../home/DashboardArt";
import { ListSearch, ListToolbar } from "../ListToolbar";
import { NavIcon } from "../NavIcon";
import { ScrollRegion } from "../ScrollRegion";
import { Page, PageHead } from "../Page";
import { Sheet } from "../Sheet";
import { type Col, DTable } from "../Table";
import { C, HOME, useDesk } from "../tokens";
import { Logo } from "../TopBar";
import { Btn, Chip, Chips, Empty, FOCUS_ROOM, Tag } from "../ui";
import { type Days, type Member, type Site, useNetwork, useTeam } from "./useRegional";

const TILES: { key: keyof Metrics; label: string; Icon: typeof Layers; color?: string }[] = [
  { key: "submissions", label: "Valuations", Icon: Layers },
  { key: "priced", label: "With a trade value", Icon: BadgeDollarSign },
  { key: "deals_done", label: "Deals done", Icon: CircleCheck, color: C.green },
  { key: "no_deal", label: "No deal", Icon: CircleX, color: C.amber },
  { key: "unanswered", label: "No outcome yet", Icon: Clock, color: C.sky },
  { key: "conversion_pct", label: "Conversion", Icon: Percent },
];
const OUTCOMES = TILES.slice(2, 5) as { key: "deals_done" | "no_deal" | "unanswered"; label: string; color: string }[];

const count = (n: number, one: string, many = one + "s") => `${n.toLocaleString("en-ZA")} ${n === 1 ? one : many}`;
const percent = (n: number | null | undefined) => (n == null ? "–" : `${Math.round(n)}%`);
const value = (m: Metrics, key: keyof Metrics) => (key === "conversion_pct" ? percent(m[key]) : (m[key] ?? 0).toLocaleString("en-ZA"));
const decided = (m: Metrics) => m.deals_done + m.no_deal;
const nameOf = (m: Member) => [m.dealer_info?.first_name, m.dealer_info?.last_name].filter(Boolean).join(" ") || "Dealer user";

/** The phone page: a dealer keeps the dealer header; a regional manager has the logo only (no dealer pages to open). */
export function RegionalPage({ dealer, children, testID }: { dealer?: boolean; children: React.ReactNode; testID: string }) {
  const desk = useDesk();
  return (
    <Page head={!!dealer} testID={testID} style={[s.page, desk ? s.pageDesk : s.pagePhone]}>
      {desk || dealer ? null : <Logo height={22} />}
      {children}
    </Page>
  );
}

/** A panel of Home: gunmetal, lit from the top edge. */
function Panel({ title, sub, children, style }: { title: string; sub?: string; children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[s.panel, style]}>
      <LinearGradient pointerEvents="none" colors={HOME.surfaces.normal} style={StyleSheet.absoluteFill} start={{ x: 0, y: 0 }} end={{ x: 0.55, y: 1 }} />
      <View style={s.head}>
        <Text accessibilityRole="header" style={s.title}>{title}</Text>
        {sub ? <Text style={s.note}>{sub}</Text> : null}
      </View>
      {children}
    </View>
  );
}

function Tiles({ now, before, days }: { now?: Metrics; before?: Metrics; days: Days }) {
  const desk = useDesk();
  return (
    <View style={s.wrap} testID="regional-totals">
      {TILES.map(({ key, label, Icon, color }) => (
        <View key={key} style={[s.panel, s.tile, { flexBasis: desk ? 140 : "40%" }]}>
          <LinearGradient pointerEvents="none" colors={HOME.surfaces.normal} style={StyleSheet.absoluteFill} start={{ x: 0, y: 0 }} end={{ x: 0.55, y: 1 }} />
          <View style={s.row}><Icon size={17} color={color ?? C.paper} strokeWidth={1.65} aria-hidden /><Text style={[s.label, s.fill]}>{label}</Text></View>
          <Text style={s.figure}>{now ? value(now, key) : "…"}</Text>
          <Text style={s.note}>{before ? `${value(before, key)} in the ${days} days before` : " "}</Text>
        </View>))}
    </View>
  );
}

function Bar({ share, color = C.green }: { share: number; color?: string }) {
  return <View style={s.track} aria-hidden><View style={[s.bar, { backgroundColor: color, width: `${Math.round(100 * Math.min(1, share))}%` }]} /></View>;
}

/** One dealership: its outcomes as a ring, two figures, and its people. Beside the list, or in a dialog on the phone. */
function Dealership({ site, ready }: { site: Site; ready: boolean }) {
  const team = useTeam(site.id);
  const groups = OUTCOMES.map(({ key, color }) => ({ key, color, rows: { length: site[key] } }));
  return (
    <View style={s.fillGap} testID="regional-dealership">
      <View style={[s.row, { gap: 16 }]}>
        <View>
          <DealRing groups={groups} deals={{ length: site.submissions }} size={116} />
          <View style={[StyleSheet.absoluteFill, s.centre]}>
            <Text style={s.figure}>{ready ? site.submissions : "…"}</Text>
            <Text style={[s.note, { fontSize: 11 }]}>{site.submissions === 1 ? "Valuation" : "Valuations"}</Text>
          </View>
        </View>
        <View style={s.fill}>
          {OUTCOMES.map(({ key, label, color }, i) => (
            <View key={key} style={[s.line, i > 0 && s.rule]}>
              <View style={[s.swatch, { backgroundColor: color }]} />
              <Text style={[s.label, s.fill]}>{label}</Text>
              <Text style={s.number}>{ready ? site[key] : "…"}</Text>
            </View>))}
        </View>
      </View>
      <View style={[s.row, s.rule, { paddingTop: 10 }]}>
        {([["With a trade value", ready ? `${site.priced} of ${site.submissions}` : "…"], ["Conversion", ready ? percent(site.conversion_pct) : "…"]] as const).map(([label, text]) => (
          <View key={label} style={s.fill}><Text style={s.note}>{label}</Text><Text style={s.number}>{text}</Text></View>))}
      </View>
      <View style={[s.rule, { paddingTop: 10 }]}>
        <View style={[s.row, { justifyContent: "space-between", paddingBottom: 4 }]}>
          <Text accessibilityRole="header" style={s.strong}>Team</Text>
          <Text style={s.note}>{count(site.active_users, "active user")}</Text>
        </View>
        {team.error ? <Empty text={team.error}><Btn small label="Retry" onPress={team.reload} testID="regional-team-retry" /></Empty>
          : !team.data ? <Text style={s.note}>Loading…</Text>
            : !team.data.length ? <Text style={s.note}>Nobody has a TradeApp sign-in here yet.</Text>
              : team.data.map((m) => (
                <View key={m.id} style={[s.line, s.rule]}>
                  <View style={s.fill}><Text style={s.label}>{nameOf(m)}</Text><Text style={s.note}>{m.dealer_info?.job_title || "No job title"}</Text></View>
                  {m.archived_at ? <Tag label="Archived" tone="dim" /> : m.active === false ? <Tag label="Suspended" tone="amber" /> : null}
                </View>))}
      </View>
    </View>
  );
}

/** Three short lists from the same numbers: who is quiet, whose outcomes are missing, and who does best. */
function Attention({ sites, onSite }: { sites: Site[]; onSite: (id: string) => void }) {
  const desk = useDesk();
  const quiet = sites.filter((d) => !d.submissions);
  const open = sites.filter((d) => d.unanswered).sort((a, b) => b.unanswered - a.unanswered);
  const best = sites.filter((d) => d.deals_done).sort((a, b) => (b.conversion_pct ?? 0) - (a.conversion_pct ?? 0) || b.deals_done - a.deals_done);
  const lists = [
    { key: "quiet", title: "No valuations", rows: quiet, none: "Every dealership has sent valuations.", text: (d: Site) => count(d.active_users, "active user"), right: () => "0", share: null, color: C.amber },
    { key: "open", title: "Outcomes missing", rows: open, none: "Every valuation has an outcome.", text: (d: Site) => `of ${count(d.submissions, "valuation")}`, right: (d: Site) => String(d.unanswered), share: (d: Site) => d.unanswered / d.submissions, color: C.sky },
    { key: "best", title: "Best conversion", rows: best, none: "No deals recorded in this period.", text: (d: Site) => `${d.deals_done} of ${count(decided(d), "outcome")}`, right: (d: Site) => percent(d.conversion_pct), share: (d: Site) => (d.conversion_pct ?? 0) / 100, color: C.green },
  ];
  return (
    <View style={[desk ? s.columns : s.stack, { gap: desk ? 10 : 12 }]}>
      {lists.map(({ key, title, rows, none, text, right, share, color }) => (
        <Panel key={key} title={title} sub={rows.length ? count(rows.length, "dealership") : undefined} style={desk && s.column}>
          {rows.slice(0, 3).map((d, i) => (
            <Pressable key={d.id} accessibilityRole="button" accessibilityLabel={`${title}: ${d.name}, ${right(d)}`} onPress={() => onSite(d.id)} {...FOCUS_ROOM}
              testID={`regional-${key}-${d.id}`} style={({ hovered, pressed }) => [s.line, i > 0 && s.rule, (hovered || pressed) && { backgroundColor: C.wash }]}>
              <View style={[s.fill, { gap: 3 }]}>
                <Text numberOfLines={1} style={s.label}>{d.name}</Text>
                <View style={s.row}><Text style={s.note}>{text(d)}</Text>{share ? <Bar share={share(d)} color={color} /> : null}</View>
              </View>
              <Text style={[s.number, { color }]}>{right(d)}</Text>
              <NavIcon name="chevron" size={15} color={HOME.hint} />
            </Pressable>))}
          {rows.length ? null : <Text style={[s.note, { paddingVertical: 12 }]}>{none}</Text>}
        </Panel>))}
    </View>
  );
}

const COLUMNS = (top: number, ready: boolean): Col<Site>[] => {
  const n = (key: "deals_done" | "no_deal" | "unanswered", label: string, width: number): Col<Site> =>
    ({ key, label, width, align: "right", sortValue: (d) => d[key], render: (d) => (ready ? d[key] : "…") });
  return [
    { key: "name", label: "Dealership", flex: 3, sortValue: (d) => d.name,
      render: (d) => <View><Text style={s.label}>{d.name}</Text><Text style={s.note}>{d.province || "Province not set"}</Text></View> },
    { key: "submissions", label: "Valuations", flex: 2, sortValue: (d) => d.submissions,
      render: (d) => <View style={[s.row, { alignSelf: "stretch" }]}><Text style={[s.number, { minWidth: 26, textAlign: "right" }]}>{ready ? d.submissions : "…"}</Text><Bar share={d.submissions / top} /></View> },
    n("deals_done", "Deals", 52), n("no_deal", "No deal", 64), n("unanswered", "No outcome", 84),
    { key: "conversion", label: "Conversion", width: 84, align: "right", sortValue: (d) => d.conversion_pct, render: (d) => (ready ? percent(d.conversion_pct) : "…") },
    { key: "users", label: "Users", width: 50, align: "right", sortValue: (d) => d.active_users, render: (d) => d.active_users },
  ];
};

export function RegionalOverview({ dealer }: { dealer?: boolean }) {
  const desk = useDesk();
  const { width, height } = useWindowDimensions();
  const [days, setDays] = useState<Days>(30);
  const [term, setTerm] = useState("");
  const [province, setProvince] = useState<string | null>(null);
  const [picked, pick] = useState<string | null>(null);
  const { sites, report, loaded, error, group, reload } = useNetwork(days);

  const word = term.trim().toLowerCase();
  const shown = sites.filter((d) => (!province || d.province === province) && d.name.toLowerCase().includes(word));
  const chosen = sites.find((d) => d.id === picked) ?? (desk ? shown[0] ?? sites[0] : undefined);
  const ready = !!report;
  const top = Math.max(1, ...sites.map((d) => d.submissions));
  const places = PROVINCES.filter((p) => sites.some((d) => d.province === p));
  const none = !loaded ? "Loading…" : sites.length ? "No dealerships match." : "No dealerships are assigned to you yet.";

  const head = <PageHead title={dealer ? "Regional reporting" : "Overview"}
    sub={[group, loaded && count(sites.length, "dealership"), report && count(report.active_users, "active user")].filter(Boolean).join(" · ") || "View only"} />;
  const periods = (
    <View role="group" accessibilityLabel="Period">
      <Chips>{([30, 60, 90] as const).map((n) => <Chip key={n} label={desk ? `Last ${n} days` : `${n} days`} on={days === n} onPress={() => setDays(n)} testID={`regional-days-${n}`} />)}</Chips>
    </View>
  );
  const find = <ListSearch fluid={!desk} value={term} onChangeText={setTerm} placeholder="Search dealerships" testID="regional-search" />;
  const select = <SelectBox label="All provinces" value={province} onChange={setProvince} testID="regional-province" options={places.map((p) => ({ value: p, label: p }))} />;
  const note = <Text style={s.note}>Conversion is the share of recorded outcomes that were a deal. Valuations without an outcome are left out.</Text>;

  if (error) return (
    <RegionalPage dealer={dealer} testID="regional-overview">{head}<Empty text={error}><Btn small label="Retry" onPress={reload} testID="regional-retry" /></Empty></RegionalPage>
  );
  return (
    <RegionalPage dealer={dealer} testID="regional-overview">
      {desk ? <View style={[s.row, { justifyContent: "space-between", alignItems: "flex-end" }]}>{head}{periods}</View> : <>{head}{periods}</>}
      <Tiles now={report?.current} before={report?.previous} days={days} />
      {desk ? (
        <View style={[s.columns, { height: Math.max(380, Math.min(640, height - 440)) }]}>
          <Panel title="Dealerships" sub={loaded ? `${shown.length} of ${sites.length}` : undefined} style={[s.fill, { paddingBottom: 0 }]}>
            <View style={{ paddingVertical: 10 }}><ListToolbar filters={select} search={find} /></View>
            <DTable flat label="Dealerships" columns={COLUMNS(top, ready)} rows={shown} rowKey={(d) => d.id} onOpen={(d) => pick(d.id)} selected={chosen?.id}
              defaultSort={{ key: "submissions", dir: -1 }} empty={<Empty text={none} />} testID="regional-sites" />
          </Panel>
          {chosen ? (
            <Panel title={chosen.name} sub={chosen.province || undefined} style={{ width: Math.max(300, Math.min(420, width * 0.27)) }}>
              <ScrollRegion key={chosen.id} style={s.fill}><Dealership site={chosen} ready={ready} /></ScrollRegion>
            </Panel>
          ) : null}
        </View>
      ) : (
        <Panel title="Dealerships" sub={loaded ? `${shown.length} of ${sites.length}` : undefined}>
          <View style={{ gap: 10, paddingVertical: 12 }}>{find}{select}</View>
          {shown.map((d, i) => (
            <Pressable key={d.id} accessibilityRole="button" accessibilityLabel={`${d.name}, ${count(d.submissions, "valuation")}`} onPress={() => pick(d.id)}
              testID={`regional-site-${d.id}`} style={({ pressed }) => [s.line, { paddingVertical: 11 }, i > 0 && s.rule, pressed && { opacity: 0.8 }]}>
              <View style={[s.fill, { gap: 5 }]}>
                <View style={[s.row, { justifyContent: "space-between" }]}><Text style={[s.label, { flexShrink: 1 }]}>{d.name}</Text><Text style={s.number}>{ready ? d.submissions : "…"}</Text></View>
                <View style={[s.row, { minHeight: 8 }]}><Bar share={d.submissions / top} /></View>
                <Text style={s.note}>{ready ? [count(d.deals_done, "deal"), `${d.no_deal} no deal`, `${d.unanswered} no outcome`].join(" · ") : "…"}</Text>
              </View>
              <NavIcon name="chevron" size={17} color={HOME.hint} />
            </Pressable>))}
          {shown.length ? null : <Empty text={none} />}
        </Panel>
      )}
      {ready && sites.length ? <Attention sites={sites} onSite={pick} /> : null}
      {note}
      {!desk && chosen ? <Sheet open title={chosen.name} titleDetail={chosen.province || undefined} onClose={() => pick(null)} testID="regional-sheet"><Dealership site={chosen} ready={ready} /></Sheet> : null}
    </RegionalPage>
  );
}

const s = StyleSheet.create({
  page: { backgroundColor: HOME.canvas },
  pageDesk: { paddingHorizontal: 14, paddingTop: 12, paddingBottom: 20, gap: 10 },
  pagePhone: { paddingHorizontal: 12, gap: 12 },
  fill: { flex: 1, minWidth: 0 },
  fillGap: { gap: 12, paddingTop: 12, paddingBottom: 6 },
  row: { flexDirection: "row", alignItems: "center", gap: 10 },
  wrap: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  columns: { flexDirection: "row", gap: 10 },
  stack: { flexDirection: "column" },
  column: { flex: 1 },
  centre: { alignItems: "center", justifyContent: "center" },
  panel: { minWidth: 0, backgroundColor: HOME.panel, borderColor: HOME.edge, borderWidth: 1, borderTopColor: HOME.light, borderBottomColor: HOME.base,
    paddingHorizontal: 16, paddingTop: 12, paddingBottom: 8, borderRadius: 13, overflow: "hidden", boxShadow: HOME.panelShadow },
  head: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", columnGap: 10, rowGap: 2, paddingBottom: 9, borderBottomWidth: 1, borderColor: HOME.divider },
  tile: { flexGrow: 1, gap: 3, paddingHorizontal: 12, paddingTop: 11, paddingBottom: 9 },
  title: { ...body(700), fontSize: 17, lineHeight: 23, color: C.white, letterSpacing: -0.5, flexShrink: 1 },
  strong: { ...body(700), fontSize: 15, lineHeight: 21, color: C.white, letterSpacing: -0.3 },
  label: { ...body(500), fontSize: 14, lineHeight: 20, color: C.paper, letterSpacing: -0.2 },
  note: { ...body(400), fontSize: 12.5, lineHeight: 18, color: HOME.muted },
  figure: { ...body(700), fontSize: 28, lineHeight: 34, color: C.white, letterSpacing: -0.8, fontVariant: ["tabular-nums"] },
  number: { ...body(700), fontSize: 16, lineHeight: 22, color: C.white, letterSpacing: -0.4, fontVariant: ["tabular-nums"] },
  line: { flexDirection: "row", alignItems: "center", gap: 9, paddingVertical: 7 },
  rule: { borderTopWidth: 1, borderColor: HOME.divider },
  swatch: { width: 10, height: 10, borderRadius: 3 },
  track: { flex: 1, height: 6, borderRadius: 3, backgroundColor: HOME.track, overflow: "hidden" },
  bar: { height: 6, borderRadius: 3 },
});
