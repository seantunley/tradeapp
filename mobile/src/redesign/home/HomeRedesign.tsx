import React, { useState } from "react";
import { Image, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useRouter } from "expo-router";

import { body, heading, TYPE } from "../fonts";
import { km, rand } from "../format";
import { SelectBox } from "../give/SelectBox";
import { Hatch } from "../Hatch";
import { NavIcon } from "../NavIcon";
import { Page, PageHead } from "../Page";
import { DTable, nextTableSort, sortDate, sortTableRows, type Col, type TableSort } from "../Table";
import { C, LAYOUT, radius, useDesk } from "../tokens";
import { Btn, Callout, Chip, Chips, Empty, Field, Panel, Rows, Sec, Tag, TextLink } from "../ui";
import { titleOf } from "../vehicle/model";
import { coverRange, coversLine, feedState, inFilter, left, mineLabel, sinceList, TODO_FILTERS, type Todo, type TodoFilter } from "./model";
import { useNow } from "../useNow";
import { statusOf } from "../carStatus";
import { DEALER_SIDEBAR_WIDTH } from "../DealerSidebar";
import { useVehicleLayout, VehicleLayoutSwitch } from "../VehicleBlocks";
import { HomeOverview, HomeStats } from "./HomeOverview";
import { NO_AGENT, useHome, type Home } from "./useHome";

export { NO_AGENT, dealershipLabel } from "./useHome";

const sand = { ...TYPE.textSm, color: C.sand };
const photo = (s: Record<string, any>) => s.front_photo ?? s.thumbnail ?? null;

/** `.th` / `.dthumb`: the car's photo, slate while there is none. */
function Thumb({ uri, w, h, r, contain }: { uri?: string | null; w: number; h: number; r: number; contain?: boolean }) {
  return (
    <View style={{ width: w, height: h, borderRadius: r, backgroundColor: C.slate, overflow: "hidden" }}>
      {uri ? <Image source={{ uri }} style={StyleSheet.absoluteFill} resizeMode={contain ? "contain" : "cover"} accessibilityIgnoresInvertColors aria-hidden /> : null}
    </View>
  );
}

/** The sub line under the dealership's name: ready to sell in amber, then the queue and awaiting valuation. */
function SubLine({ h }: { h: Home }) {
  return (
    <Text style={[TYPE.textMd, { color: C.sand }]} testID="home-sub">
      <Text style={{ color: h.calls ? C.amber : C.sand }}>{h.readyLine}</Text>
      {h.waitLine ? ` · ${h.waitLine}` : ""}
    </Text>
  );
}

/** A failed load: said, with Retry; what loaded before stays. */
function LoadError({ h }: { h: Home }) {
  if (!h.error) return null;
  return (
    <Callout testID="home-counts-error">
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <Text style={[sand, { flex: 1, color: C.white }]}>{`Couldn't load your Home (${h.error}).`}</Text>
        <Btn small label="Retry" onPress={h.reload} testID="home-counts-retry" />
      </View>
    </Callout>
  );
}

// ---------------------------------------------------------------- desktop

function NewBanner({ h }: { h: Home }) {
  const router = useRouter();
  const groups = h.data ? sinceList(h.data.mine, h.data.covers, h.since) : [];
  const n = groups.reduce((a, g) => a + g.fresh.length, 0);
  if (!n) return h.unreadLine ? <Text style={sand} testID="home-unread">{h.unreadLine}</Text> : null;
  return (
    <Callout tone="ok" testID="home-new">
      <View style={{ flexDirection: "row", alignItems: "center", gap: 14 }}>
        <Text style={[heading(700), { fontSize: 40, lineHeight: 40, color: C.green }]}>{n}</Text>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={[body(700), { fontSize: 16, lineHeight: 24, color: C.green }]}>{`New cover${n > 1 ? "s" : ""} since your last visit`}</Text>
          <Text style={sand}>{`On ${groups.length} of your car${groups.length > 1 ? "s" : ""}. Any cover can be chosen.`}</Text>
          {h.unreadLine ? <Text style={sand} testID="home-unread">{h.unreadLine}</Text> : null}
        </View>
        <Btn kind="primary" small label="See what's new" onPress={() => router.push("/since" as never)} testID="home-since" />
      </View>
    </Callout>
  );
}

type HomeFilter = "all" | "ready" | "waiting" | "progress" | "give" | "expiring" | "check";
const HOME_FILTERS: { id: HomeFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "ready", label: "Ready to sell" },
  { id: "waiting", label: "Waiting for cover" },
  { id: "progress", label: "In progress" },
  { id: "give", label: "Give cover" },
  { id: "expiring", label: "Expiring soon" },
  { id: "check", label: "Check submission" },
];
const CARD_PAGE = 18;

function matches(filter: HomeFilter, row: Todo, now: number) {
  switch (filter) {
    case "all": return true;
    case "ready": return row.k === "call";
    case "waiting": return row.k === "mine" && statusOf(row.s) === "decide";
    case "progress": return row.k === "mine" && statusOf(row.s) === "await";
    case "give": return row.k === "give";
    case "expiring": return inFilter("today", row, now);
    case "check": return row.k === "mine" && statusOf(row.s) === "none";
  }
}

const homeStatus = (row: Todo) => row.k === "call" ? "Ready to sell"
  : row.k === "give" ? (row.declined != null ? "Cover declined" : "Waiting for your cover") : mineLabel(row.s);
const homeTone = (row: Todo) => row.k === "call" ? "green" as const : "dim" as const;
const homeAction = (row: Todo) => row.k === "call" ? "Choose a cover" : row.k === "give" ? "Give cover" : "Open submission";
const homeRowKey = (row: Todo) => `${row.k}-${row.id}`;

function HomeAction({ row, onPress }: { row: Todo; onPress: () => void }) {
  const label = homeAction(row);
  return <Btn small kind={row.k === "call" ? "primary" : "ghost"} label={label} onPress={onPress}
    accessibilityLabel={`${label}: ${titleOf(row.s)}`} testID={`home-${row.k === "call" ? "choose" : row.k === "give" ? "give" : "open"}-${row.id}`}
    style={s.desktopCardButton} />;
}

function HomeCard({ row, h, now, width, onPress }: { row: Todo; h: Home; now: number; width: number; onPress: () => void }) {
  const uri = photo(row.s);
  const state = feedState(row, now);
  const note = row.k === "call" ? coverRange(row.s, h.data?.covers[row.id])
    : row.k === "give" ? row.s.dealership_province : coversLine(row.s);
  return (
    <View style={[s.desktopCard, { width }]} testID={`home-card-${row.id}`}>
      <View style={s.desktopPhoto} testID={`home-photo-${row.id}`}>
        {uri ? <Image source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="contain" accessibilityIgnoresInvertColors aria-hidden /> : <Hatch />}
        <View style={s.photoTags}>
          {state === "in" || state === "out" ? <Tag label={state === "in" ? `${left(row.at, now)} left` : "Feed ended"} tone="amber" /> : null}
          <Tag label={row.k === "call" && row.isNew ? "New covers" : homeStatus(row)} tone={homeTone(row)} style={s.photoStatus} />
        </View>
      </View>
      <View style={s.desktopCardBody}>
        <Text accessibilityRole="header" style={s.desktopCar}>{titleOf(row.s)}</Text>
        <Text style={sand}>{[row.s.reference, row.s.mileage != null ? km(row.s.mileage) : null].filter(Boolean).join(" · ")}</Text>
        {note ? <Text style={sand}>{note}</Text> : null}
        <View style={s.desktopCardFooter}><HomeAction row={row} onPress={onPress} /></View>
      </View>
    </View>
  );
}

function Desktop({ h }: { h: Home }) {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const now = useNow();
  const [filter, setFilter] = useState<HomeFilter>("all");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(CARD_PAGE);
  const [gridWidth, setGridWidth] = useState(0);
  const [sort, setSort] = useState<TableSort>({ key: "priority", dir: 1 });
  const layout = useVehicleLayout("home", "grid");
  const chooseFilter = (next: HomeFilter) => { setFilter(next); setLimit(CARD_PAGE); };
  const open = (row: Todo) => router.push((row.k === "give" ? `/cover/${row.id}` : `/vehicle/${row.id}`) as never);
  const beside = width >= 1200;
  const q = query.trim().toLowerCase();
  const matching = h.items.filter(row => matches(filter, row, now)
    && (!q || [titleOf(row.s), row.s.reference, row.s.vin].join(" ").toLowerCase().includes(q)));
  const sortBy = (key: string) => { setSort(previous => nextTableSort(previous, key)); setLimit(CARD_PAGE); };
  const columns: Col<Todo>[] = [
    { key: "car", label: "Vehicle", flex: 1.6, sortValue: row => titleOf(row.s), render: row => (
      <View style={s.worklistRow}>
        <Thumb uri={photo(row.s)} w={72} h={44} r={7} contain />
        <View style={s.worklistDetails}><Text style={s.desktopCar}>{titleOf(row.s)}</Text><Text style={sand}>{row.s.reference}</Text></View>
      </View>
    ) },
    { key: "status", label: "Status", flex: 1, sortValue: homeStatus, render: row => <Tag label={homeStatus(row)} tone={homeTone(row)} /> },
    { key: "feed", label: "Feed ends", width: 85, sortValue: row => row.at, render: row => left(row.at, now) || (feedState(row, now) === "out" ? "Ended" : "—") },
    { key: "open", label: "", width: 130, render: row => <HomeAction row={row} onPress={() => open(row)} /> },
  ];
  // The default order keeps covers the owner declined at the top of the feed.
  const shown = sort.key === "priority" ? matching : sortTableRows(matching,
    sort.key === "newest" ? row => sortDate(row.s.created_at) : columns.find(c => c.key === sort.key)?.sortValue, sort.dir);
  const available = gridWidth || width - DEALER_SIDEBAR_WIDTH - 2 * LAYOUT.gutterDesk - (beside ? 320 : 0) - 26;
  const perRow = available >= 645 ? 3 : available >= 420 ? 2 : 1;
  const cardWidth = Math.floor((available - 10 * (perRow - 1)) / perRow);
  const empty = <Empty text={h.items.length ? "No vehicles match these filters." : h.data ? "No open cars right now." : h.error ? "Couldn't load your cars." : "Checking for vehicles…"}>
    {h.items.length ? <TextLink label="Clear filters" size={14} onPress={() => { setQuery(""); chooseFilter("all"); }} /> : null}
  </Empty>;

  return (
    <Page testID="home-page">
      <PageHead title={h.dealership || "Home"} sub={<SubLine h={h} />}
        right={<Btn kind="primary" icon="getCover" label="Get cover" onPress={() => router.push("/get-cover")} testID="home-get-cover" />} />
      <LoadError h={h} />
      <HomeStats h={h} />
      <NewBanner h={h} />
      <View style={[s.dashboard, beside && s.dashboardBeside]}>
        <View style={s.worklist}>
          <View style={s.desktopTools} role="group" accessibilityLabel="Find an open vehicle">
            <View style={s.search}>
              <Field value={query} onChangeText={value => { setQuery(value); setLimit(CARD_PAGE); }} placeholder="Search vehicle, reference or VIN"
                accessibilityLabel="Search vehicle, reference or VIN" autoCorrect={false} testID="home-search" />
            </View>
            {layout.layout === "grid" ? <SelectBox label="Sort vehicles" value={sort.key === "feed" && sort.dir === -1 ? "latest" : sort.key}
              options={[{ value: "priority", label: "Priority" }, { value: "feed", label: "Soonest first" }, { value: "latest", label: "Latest expiry first" },
                { value: "newest", label: "Newest submitted" }, { value: "car", label: "Vehicle name" }, { value: "status", label: "Status" }]}
              onChange={key => { if (key) { setSort({ key: key === "latest" ? "feed" : key, dir: key === "latest" || key === "newest" ? -1 : 1 }); setLimit(CARD_PAGE); } }} testID="home-sort" /> : null}
            <VehicleLayoutSwitch layout={layout.layout} onChange={layout.change} />
          </View>
          <Panel style={s.worklistPanel} testID="home-todo">
            <View style={s.worklistHead}>
              <Text accessibilityRole="header" style={s.worklistTitle}>Vehicle worklist</Text>
              <TextLink label="View submissions" size={13} style={s.link} onPress={() => router.push("/submissions")} />
            </View>
            <Chips>
              {HOME_FILTERS.map(item => {
                const count = h.items.filter(row => matches(item.id, row, now)).length;
                if (item.id === "give" && !h.agent || (item.id === "check" || item.id === "expiring") && !count && filter !== item.id) return null;
                return <Chip key={item.id} label={h.data ? `${item.label} · ${count}` : item.label} on={filter === item.id} onPress={() => chooseFilter(item.id)}
                  testID={`home-f-${item.id === "ready" ? "call" : item.id}`} />;
              })}
            </Chips>
            <CutNote h={h} />
            {layout.layout === "grid" ? shown.length ? (
              <View style={s.desktopGrid} onLayout={event => setGridWidth(event.nativeEvent.layout.width)}>
                {shown.slice(0, limit).map(row => <HomeCard key={homeRowKey(row)} row={row} h={h} now={now} width={cardWidth} onPress={() => open(row)} />)}
              </View>
            ) : empty : (
              <DTable label="Vehicle worklist" columns={columns} rows={shown.slice(0, limit)} rowKey={homeRowKey}
                sort={sort} onSort={sortBy} empty={empty} testID="home-table" />
            )}
            {shown.length > limit ? <Btn small label={`Show more · ${limit} of ${shown.length} vehicles`} onPress={() => setLimit(count => count + CARD_PAGE)}
              style={s.showMore} /> : null}
          </Panel>
        </View>
        <View style={[s.overview, beside && s.overviewBeside]}>
          <HomeOverview h={h} now={now} onReady={() => chooseFilter("ready")} onExpiring={() => chooseFilter("expiring")} onCheck={() => chooseFilter("check")} />
        </View>
      </View>
    </Page>
  );
}

// ---------------------------------------------------------------- phone

function Phone({ h }: { h: Home }) {
  const router = useRouter();
  const waiting = h.items.filter((t) => t.k === "give");
  return (
    <Page testID="home-page">
      <View>
        <Text accessibilityRole="header" style={[TYPE.displayMd, { color: C.white }]}>{h.dealership || "Home"}</Text>
        <View style={{ marginTop: 6 }}><SubLine h={h} /></View>
        <Pressable onPress={() => router.push("/scan" as never)} accessibilityRole="button" testID="home-scan" style={({ pressed }) => [s.scanbig, pressed && { opacity: 0.9 }]}>
          <View style={{ flex: 1 }}>
            <Text style={[TYPE.displayMd, { color: C.void }]}>Get cover</Text>
            <Text style={[TYPE.textSm, { color: C.void }]}>Scan the licence disc or upload a photo</Text>
          </View>
          <NavIcon name="getCover" size={22} color={C.void} />
        </Pressable>
      </View>
      <LoadError h={h} />
      <View>
        <Sec title="Give cover" style={{ marginTop: 14 }} />
        <Pressable onPress={() => router.push("/cover" as never)} disabled={!h.agent} accessibilityRole="button" testID="home-cover"
          accessibilityState={{ disabled: !h.agent }} style={({ pressed }) => [s.queue, pressed && { opacity: 0.85 }]}>
          {h.agent && waiting.length ? (
            <View style={{ flexDirection: "row" }}>
              {waiting.slice(0, 4).map((t, i) => <View key={t.id} style={[s.stk, i > 0 && { marginLeft: -14 }]}><Thumb uri={photo(t.s)} w={40} h={54} r={8} /></View>)}
            </View>
          ) : null}
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={[TYPE.displaySm, { color: C.white }]}>{!h.agent ? "Give cover" : !h.data ? (h.error ? "Couldn't check" : "Checking…") : waiting.length ? `${waiting.length}${h.data.queueCut ? "+" : ""} car${waiting.length === 1 && !h.data.queueCut ? "" : "s"} waiting` : "Queue clear"}</Text>
            <Text style={sand}>{!h.agent ? NO_AGENT : waiting.length ? "Place your cover, one car at a time" : "New cars appear here as dealers submit them"}</Text>
          </View>
          {h.agent ? <NavIcon name="chevron" size={22} color={C.white} /> : null}
        </Pressable>
      </View>
      <PhoneCars h={h} />
    </Page>
  );
}

/** Said under the filters when the server cut your cars at its limit (its newest first): never shown as if complete. */
function CutNote({ h }: { h: Home }) {
  return h.data?.mineCut
    ? <Text style={[sand, { marginBottom: 8 }]} testID="home-cut">Only your newest cars are listed here. Open Submissions for the rest.</Text>
    : null;
}

/** The phone's list (#676 review): the same filters and rows as desktop, one car per row, soonest out of the feed
 *  first; a row opens the car (yours) or Give cover (another dealer's). */
function PhoneCars({ h }: { h: Home }) {
  const router = useRouter();
  const [f, setF] = useState<TodoFilter>("all");
  const now = useNow();
  const filters = TODO_FILTERS.filter((x) => !x.agent || h.agent);
  const shown = h.items.filter((t) => inFilter(f, t, now));
  const sub = (t: Todo) => t.k === "call" ? `${coverRange(t.s, h.data?.covers[t.id])} · ${coversLine(t.s)}`
    : t.k === "mine" ? `${mineLabel(t.s)} · ${coversLine(t.s)}`
    : t.declined != null ? `Declined ${rand(t.declined)} · give another price` : "Give cover";
  const feed = (t: Todo) => { const st = feedState(t, now); return st === "in" ? `${left(t.at, now)} left` : st === "out" ? "Out of the feed" : "—"; };
  return (
    <View>
      <Sec title="Your cars" style={{ marginTop: 14 }} />
      {h.unreadLine ? <Text style={[sand, { marginBottom: 12 }]} testID="home-unread">{h.unreadLine}</Text> : null}
      <View role="group" accessibilityLabel="Filter your cars">
        <Chips>
          {filters.map((x) => <Chip key={x.key} label={`${x.label} · ${h.items.filter((t) => inFilter(x.key, t, now)).length}`} on={f === x.key} onPress={() => setF(x.key)} testID={`home-pf-${x.key}`} />)}
        </Chips>
      </View>
      <CutNote h={h} />
      {shown.length ? (
        <Rows>
          {shown.map((t) => (
            <Pressable key={`${t.k}-${t.id}`} onPress={() => router.push((t.k === "give" ? `/cover/${t.id}` : `/vehicle/${t.id}`) as never)}
              accessibilityRole="link" testID={`home-row-${t.id}`} style={s.act}>
              <Thumb uri={photo(t.s)} w={56} h={40} r={8} />
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text style={[TYPE.textMd, { color: C.white }]} numberOfLines={1}>{titleOf(t.s)}</Text>
                <Text style={sand} numberOfLines={1}>{[t.s.reference, sub(t)].filter(Boolean).join(" · ")}</Text>
              </View>
              <Text style={sand}>{feed(t)}</Text>
            </Pressable>
          ))}
        </Rows>
      ) : (
        <Panel>
          <Text style={[TYPE.textMd, { color: C.sand }]}>{!h.data ? (h.error ? "Couldn't load your cars." : "Checking…") : h.items.length ? "Nothing matches this filter." : "No open cars right now. New cars and covers show here."}</Text>
          {h.data ? <Btn kind="link" label="See all submissions" onPress={() => router.push("/submissions" as never)} /> : null}
        </Panel>
      )}
    </View>
  );
}

export function HomeRedesign() {
  const h = useHome();
  return useDesk() ? <Desktop h={h} /> : <Phone h={h} />;
}


const s = StyleSheet.create({
  act: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 8 },
  dashboard: { gap: 12 },
  dashboardBeside: { flexDirection: "row", alignItems: "flex-start" },
  worklist: { flex: 1, gap: 10, minWidth: 0 },
  overview: { gap: 10 },
  overviewBeside: { width: 300 },
  desktopTools: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 },
  search: { flex: 1, minWidth: 170 },
  worklistPanel: { paddingHorizontal: 10, paddingVertical: 10, gap: 10 },
  worklistHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  worklistTitle: { ...body(700), color: C.white, fontSize: 17, lineHeight: 24 },
  worklistRow: { flexDirection: "row", alignItems: "center", gap: 8, minWidth: 0 },
  worklistDetails: { flex: 1, minWidth: 0 },
  link: { color: C.green },
  showMore: { alignSelf: "flex-start" },
  desktopGrid: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  desktopCard: { backgroundColor: C.void, borderWidth: 1, borderColor: C.mist, borderRadius: radius.block, overflow: "hidden" },
  desktopPhoto: { aspectRatio: 16 / 9, backgroundColor: C.slate, overflow: "hidden" },
  photoTags: { flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start", gap: 4, padding: 6 },
  photoStatus: { marginLeft: "auto" },
  desktopCardBody: { flex: 1, minWidth: 0, padding: 9, gap: 3 },
  desktopCardFooter: { marginTop: "auto", paddingTop: 5 },
  desktopCardButton: { alignSelf: "stretch", minHeight: 34, borderRadius: 7 },
  desktopCar: { ...body(700), color: C.white, fontSize: 15, lineHeight: 20 },
  scanbig: { flexDirection: "row", alignItems: "center", minHeight: 92, paddingHorizontal: 22, borderRadius: radius.tile, backgroundColor: C.white, marginTop: 22 },
  queue: { flexDirection: "row", alignItems: "center", gap: 16, padding: 18, borderWidth: 1.5, borderColor: C.mist, borderRadius: radius.tile },
  stk: { borderWidth: 2, borderColor: C.void, borderRadius: 10 },
});
