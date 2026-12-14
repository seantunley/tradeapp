/**
 * Regional reporting in the dealer design (#972): the dealerships a person reports on, one dealership's team, and the
 * performance of the whole network. Read-only. Two people see them: a dealer who was given regional reporting
 * (RegionalRoute, beside the dealer menu) and a regional manager with a sign-in of their own (RegionalWorkspace).
 * The server decides which dealerships, and sends live ones only, from one dealer group.
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { BackHandler, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useFocusEffect } from "expo-router";

import { apiFetch } from "@/src/api";
import { PROVINCES } from "@/src/features/dealers/addressLines";
import { format, metrics, type Metrics, useRegionalPerformance } from "@/src/features/dealers/useRegionalPerformance";
import { body, heading, TYPE } from "../fonts";
import { SelectBox } from "../give/SelectBox";
import { ListSearch, ListToolbar } from "../ListToolbar";
import { NavIcon } from "../NavIcon";
import { Page, PageControls, PageHead } from "../Page";
import { type Col, DTable } from "../Table";
import { C, useDesk } from "../tokens";
import { Logo } from "../TopBar";
import { Back, Btn, Card, Chip, Chips, Empty, Panel, Row, Rows, TabsBar, Tag } from "../ui";

export type RegionalTab = "dealerships" | "performance";
export type Site = { id: string; name: string };
export type RegionalView = { tab: RegionalTab; site?: Site };
type Dealership = Site & { province?: string | null; active_users: number; groups: { name: string }[] };
type Member = { id: string; dealer_info?: { first_name?: string; last_name?: string; job_title?: string }; active?: boolean; archived_at?: string | null };
type Shown = Metrics & Site;

export const REGIONAL_TABS: { key: RegionalTab; label: string }[] = [
  { key: "dealerships", label: "Dealerships" }, { key: "performance", label: "Performance" }];

const people = (n: number) => `${n} active ${n === 1 ? "user" : "users"}`;
const nameOf = (m: Member) => [m.dealer_info?.first_name, m.dealer_info?.last_name].filter(Boolean).join(" ") || "Dealer user";
const statusOf = (m: Member) => m.archived_at ? "Archived" : m.active === false ? "Suspended" : "Active";
const toneOf = (m: Member) => statusOf(m) === "Active" ? "green" as const : statusOf(m) === "Suspended" ? "amber" as const : "dim" as const;

/** A list the server sends a page at a time, read again whenever the screen is opened. A failed first page clears the
 *  rows: access may have been taken away. */
function useDirectory<T>(path: string, list: "dealerships" | "users") {
  const [page, setPage] = useState<{ path: string; rows: T[]; next: string | null }>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const load = useCallback(async (after = "") => {
    request.current?.abort();
    const { signal } = request.current = new AbortController();
    setBusy(true);
    setError("");
    try {
      const r = await apiFetch(path + (after && "&after=" + encodeURIComponent(after)), { signal });
      if (signal.aborted) return;
      setPage((old) => ({ path, next: r?.next_after ?? null, rows: [...(after && old?.path === path ? old.rows : []), ...(r?.[list] ?? [])] }));
    } catch (e: any) {
      if (signal.aborted) return;
      if (!after) setPage(undefined);
      setError(e?.message || "Couldn't load this list.");
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }, [path, list]);
  useFocusEffect(useCallback(() => { void load(); return () => request.current?.abort(); }, [load]));
  const here = page?.path === path ? page : undefined;
  const next = here?.next;
  return { rows: here?.rows ?? [], busy, error, more: !!next, loadMore: () => { if (next && !busy) void load(next); },
    onEnd: next && !busy && !error ? () => void load(next) : undefined, reload: () => void load() };
}
type Directory = Pick<ReturnType<typeof useDirectory>, "rows" | "busy" | "error" | "more" | "loadMore" | "reload">;

/** In place of the rows: loading, failed with Retry, or nothing to show. */
const nothing = (d: Directory, text: string) => d.error
  ? <Empty text={d.error}><Btn small label="Retry" onPress={d.reload} testID="regional-retry" /></Empty>
  : <Empty text={d.busy ? "Loading…" : text} />;

/** Under the rows: the next page, or that it failed. */
function More({ d }: { d: Directory }) {
  if (!d.rows.length || !d.more) return null;
  return (
    <View style={s.more}>
      {d.error ? <Text role="alert" style={s.sand}>{d.error}</Text> : null}
      <Btn small label={d.busy ? "Loading…" : d.error ? "Retry" : "Load more"} disabled={d.busy} onPress={d.loadMore} testID="regional-more" />
    </View>
  );
}

/** A phone row: what it is, a line under it, and what stands on the right. */
function Line({ title, sub, children, onPress, testID }: { title: string; sub: string; children?: React.ReactNode; onPress?: () => void; testID?: string }) {
  const inner = (
    <>
      <View style={s.fill}>
        <Text style={[TYPE.textMd, body(600), { color: C.white }]}>{title}</Text>
        <Text style={s.sand}>{sub}</Text>
      </View>
      {children}
    </>
  );
  return onPress
    ? <Pressable role="button" accessibilityLabel={`View the team of ${title}`} onPress={onPress} testID={testID} style={({ pressed }) => [s.line, pressed && { opacity: 0.85 }]}>{inner}</Pressable>
    : <View style={s.line} testID={testID}>{inner}</View>;
}

const SITES: Col<Dealership>[] = [
  { key: "name", label: "Dealership", flex: 3, render: (d) => <Text style={s.strong}>{d.name}</Text> },
  { key: "province", label: "Province", flex: 2, render: (d) => d.province || "Not set" },
  { key: "users", label: "Active users", width: 110, align: "right", render: (d) => d.active_users },
  { key: "open", label: "", width: 100, align: "right", render: () => <View style={s.open}><Text style={s.strong}>View team</Text><NavIcon name="chevron" size={15} color={C.sand} /></View> },
];

/** The phone page: a dealer keeps the dealer header; a regional manager has the logo only (no dealer pages to open). */
export function PhonePage({ dealer, children, ...page }: Omit<React.ComponentProps<typeof Page>, "head" | "fit"> & { dealer?: boolean }) {
  return <Page head={!!dealer} {...page}>{dealer ? null : <Logo height={22} />}{children}</Page>;
}

type HeadProps = { title: string; tabs?: React.ReactNode };

function Dealerships({ title, tabs, onSite }: HeadProps & { onSite: (site: Site) => void }) {
  const desk = useDesk();
  const [term, setTerm] = useState("");
  const [search, setSearch] = useState("");
  const [province, setProvince] = useState<string | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setSearch(term.trim()), 250);
    return () => clearTimeout(timer);
  }, [term]);
  const d = useDirectory<Dealership>("/api/admin/dealer-directory?" + new URLSearchParams({ q: search, province: province ?? "", status: "active", limit: "50" }), "dealerships");
  const [group, setGroup] = useState(""); // kept while a search finds nothing
  const named = d.rows[0]?.groups?.[0]?.name;
  if (named && named !== group) setGroup(named);
  const empty = nothing(d, search || province ? "No dealerships match." : "No dealerships are assigned to you yet.");
  const head = <PageHead title={title} sub={group ? `${group} · view only` : "View only"} />;
  const select = <SelectBox label="All provinces" value={province} onChange={setProvince} testID="regional-province"
    options={PROVINCES.map((p) => ({ value: p, label: p }))} />;
  const find = <ListSearch fluid={!desk} value={term} onChangeText={setTerm} placeholder="Search dealerships" testID="regional-search" />;
  if (desk) return (
    <Page fit testID="regional-dealerships">
      <PageControls gap={14}>{head}{tabs}<ListToolbar filters={select} search={find} /></PageControls>
      <DTable label="Dealerships" columns={SITES} rows={d.rows} rowKey={(r) => r.id} onOpen={onSite} onEnd={d.onEnd} empty={empty} testID="regional-sites" />
      <More d={d} />
    </Page>
  );
  return (
    <PhonePage dealer={!!tabs} onEnd={d.onEnd} testID="regional-dealerships">
      {head}{tabs}{find}{select}
      {d.rows.length ? <Rows>{d.rows.map((r) => (
        <Line key={r.id} title={r.name} sub={`${r.province || "Province not set"} · ${people(r.active_users)}`} onPress={() => onSite(r)} testID={`regional-site-${r.id}`}>
          <NavIcon name="chevron" size={17} color={C.sand} />
        </Line>))}</Rows> : empty}
      <More d={d} />
    </PhonePage>
  );
}

const TEAM: Col<Member>[] = [
  { key: "name", label: "Name", flex: 2, render: (m) => <Text style={s.strong}>{nameOf(m)}</Text> },
  { key: "job", label: "Job title", flex: 2, render: (m) => m.dealer_info?.job_title || "Not set" },
  { key: "status", label: "Status", width: 110, render: (m) => <Tag label={statusOf(m)} tone={toneOf(m)} /> },
];

function Team({ site, onBack, dealer }: { site: Site; onBack: () => void; dealer?: boolean }) {
  const desk = useDesk();
  const d = useDirectory<Member>("/api/admin/dealer-directory/team?" + new URLSearchParams({ dealership_id: site.id, limit: "50" }), "users");
  useFocusEffect(useCallback(() => { // the phone's own back button: to the list, not out of regional reporting
    if (Platform.OS === "web") return;
    const handler = BackHandler.addEventListener("hardwareBackPress", () => { onBack(); return true; });
    return () => handler.remove();
  }, [onBack]));
  const empty = nothing(d, "Nobody has a TradeApp sign-in at this dealership.");
  const head = (
    <View style={{ gap: desk ? 4 : 8 }}>
      <Back label="Back" onPress={onBack} testID="regional-back" />
      <PageHead title={site.name} sub="Team · view only" />
    </View>
  );
  if (desk) return (
    <Page fit testID="regional-team">
      {head}
      <DTable label={`Team of ${site.name}`} columns={TEAM} rows={d.rows} rowKey={(m) => m.id} onEnd={d.onEnd} empty={empty} testID="regional-members" />
      <More d={d} />
    </Page>
  );
  return (
    <PhonePage dealer={dealer} onEnd={d.onEnd} testID="regional-team">
      {head}
      {d.rows.length ? <Rows>{d.rows.map((m) => (
        <Line key={m.id} title={nameOf(m)} sub={m.dealer_info?.job_title || "Job title not set"}><Tag label={statusOf(m)} tone={toneOf(m)} /></Line>))}</Rows> : empty}
      <More d={d} />
    </PhonePage>
  );
}

const count = (n: number, one: string, many = one + "s") => `${n.toLocaleString("en-ZA")} ${n === 1 ? one : many}`;

/** A dealership's valuations as a bar beside the number, measured against the busiest one. */
function Bar({ value, top }: { value: number; top: number }) {
  return <View style={s.track} aria-hidden><View style={[s.bar, { width: `${Math.round(100 * value / Math.max(1, top))}%` }]} /></View>;
}

function Performance({ title, tabs, onSite }: HeadProps & { onSite: (site: Site) => void }) {
  const desk = useDesk();
  const { days, setDays, data, loading, error, load } = useRegionalPerformance();
  const periods = (
    <View role="group" accessibilityLabel="Period">
      <Chips>{([30, 60, 90] as const).map((n) => <Chip key={n} label={desk ? `Last ${n} days` : `${n} days`} on={days === n} onPress={() => setDays(n)} testID={`regional-days-${n}`} />)}</Chips>
    </View>
  );
  const sub = data ? [count(data.active_dealerships, "dealership"), count(data.active_users, "user"),
    `${data.inactive_dealerships.toLocaleString("en-ZA")} without a valuation in this period`].join(" · ") : "View only";
  const head = <PageHead title={title} sub={sub} right={desk ? <Btn small label="Refresh" disabled={loading} onPress={() => void load()} testID="regional-refresh" /> : undefined} />;
  const cards = data ? (
    <View style={s.cards}>
      {metrics.map((m) => (
        <Card key={m.key} style={[s.card, { flexBasis: desk ? 140 : "46%" }]}>
          <Text style={s.sand}>{m.label}</Text>
          <Text style={s.figure}>{format(data.current[m.key], m.suffix)}</Text>
          <Text style={s.small}>{data.days} days before: {format(data.previous[m.key], m.suffix)}</Text>
        </Card>))}
    </View>
  ) : null;
  const rows: Shown[] = data?.dealerships ?? [];
  const top = rows[0]?.submissions ?? 0; // the server sends the busiest first
  const empty = error ? <Empty text={error}><Btn small label="Retry" onPress={() => void load()} testID="regional-retry" /></Empty>
    : <Empty text={data ? "No valuations in this period." : "Loading…"} />;
  const note = data ? (
    <Text style={s.small}>
      {data.dealerships_with_activity > rows.length ? `The ${rows.length} busiest of ${data.dealerships_with_activity} dealerships with valuations. ` : ""}
      Conversion is the share of recorded outcomes that were a deal. Valuations without an outcome are left out.
    </Text>
  ) : null;
  if (desk) {
    const columns: Col<Shown>[] = [
      { key: "name", label: "Dealership", flex: 3, render: (d) => <Text style={s.strong}>{d.name}</Text> },
      { key: "submissions", label: "Valuations", flex: 3, sortValue: (d) => d.submissions,
        render: (d) => <View style={s.measure}><Text style={s.number}>{d.submissions}</Text><Bar value={d.submissions} top={top} /></View> },
      { key: "deals", label: "Deals", width: 70, align: "right", sortValue: (d) => d.deals_done, render: (d) => d.deals_done },
      { key: "none", label: "No deal", width: 80, align: "right", sortValue: (d) => d.no_deal, render: (d) => d.no_deal },
      { key: "open", label: "No outcome", width: 100, align: "right", sortValue: (d) => d.unanswered, render: (d) => d.unanswered },
      { key: "conversion", label: "Conversion", width: 110, align: "right", sortValue: (d) => d.conversion_pct,
        render: (d) => d.conversion_pct === null ? "–" : format(d.conversion_pct, "%") },
    ];
    return (
      <Page fit testID="regional-performance">
        <PageControls gap={14} fraction={0.6}>{head}{tabs}{periods}{cards}</PageControls>
        <DTable label="Dealerships by valuations" columns={columns} rows={rows} rowKey={(d) => d.id} onOpen={onSite} empty={empty} testID="regional-activity" />
        {note}
      </Page>
    );
  }
  return (
    <PhonePage dealer={!!tabs} testID="regional-performance">
      {head}{tabs}{periods}{cards}
      <Panel title="By dealership">
        {rows.length ? <Rows>{rows.map((d) => (
          <Row key={d.id}>
            <View style={[s.fill, { gap: 6 }]}>
              <View style={s.between}><Text style={[TYPE.textMd, body(600), { color: C.white, flexShrink: 1 }]}>{d.name}</Text><Text style={s.number}>{d.submissions}</Text></View>
              <Bar value={d.submissions} top={top} />
              <Text style={s.sand}>{count(d.deals_done, "deal")} · {d.no_deal} no deal · {d.unanswered} without an outcome</Text>
            </View>
          </Row>))}</Rows> : empty}
      </Panel>
      {note}
    </PhonePage>
  );
}

/** The three screens. `tabs`: the two lists as tabs in the page, where no menu beside it names them. `back`: from a team,
 *  when it is not simply the list it was opened from. */
export function RegionalPages({ view, go, back, tabs, title }: {
  view: RegionalView; go: (view: RegionalView) => void; back?: () => void; tabs?: boolean; title?: string;
}) {
  const { tab, site } = view;
  if (site) return <Team key={site.id} site={site} dealer={tabs} onBack={back ?? (() => go({ tab }))} />;
  const bar = tabs ? <TabsBar label="Regional reporting" tabs={REGIONAL_TABS} value={tab} onChange={(k) => go({ tab: k as RegionalTab })} testID="regional-tabs" /> : null;
  const props = { title: title ?? (tab === "performance" ? "Performance" : "Dealerships"), tabs: bar, onSite: ({ id, name }: Site) => go({ tab, site: { id, name } }) };
  return tab === "performance" ? <Performance {...props} /> : <Dealerships {...props} />;
}

const s = StyleSheet.create({
  fill: { flex: 1, minWidth: 0 },
  open: { flexDirection: "row", alignItems: "center", gap: 4 },
  sand: { ...TYPE.textSm, color: C.sand },
  small: { ...body(400), fontSize: 12, lineHeight: 18, color: C.sand },
  strong: { ...TYPE.textSm, ...body(600), color: C.white },
  line: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12 },
  more: { flexDirection: "row", alignItems: "center", gap: 12 },
  cards: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
  card: { flexGrow: 1, gap: 2, paddingVertical: 12 },
  figure: { ...heading(700), fontSize: 32, lineHeight: 38, color: C.white },
  measure: { flexDirection: "row", alignItems: "center", gap: 12, alignSelf: "stretch" },
  number: { ...body(700), fontSize: 14, lineHeight: 21, minWidth: 28, textAlign: "right", color: C.white, fontVariant: ["tabular-nums"] },
  between: { flexDirection: "row", justifyContent: "space-between", gap: 12 },
  track: { flex: 1, minHeight: 6, maxHeight: 6, borderRadius: 3, backgroundColor: C.mist, overflow: "hidden" },
  bar: { height: 6, borderRadius: 3, backgroundColor: C.green },
});
