import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Image, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View, type ViewStyle } from "react-native";
import { Link, useFocusEffect } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { manualMonitoring } from "@/src/features/operations/economy";
import { parseTime } from "@/src/utils/sast";
import { km, rand } from "../format";
import { body, heading, TYPE } from "../fonts";
import { FeedDeadlinesSheet } from "../give/FeedDeadlinesSheet";
import { SelectBox } from "../give/SelectBox";
import { Hatch } from "../Hatch";
import { PageScale } from "../InfoTip";
import { ListPhoto, listPicture } from "../ListPhoto";
import { ListSearch } from "../ListToolbar";
import { NavIcon } from "../NavIcon";
import { PageHead, PhoneHead } from "../Page";
import { ScrollRegion } from "../ScrollRegion";
import { C, LAYOUT, radius, useDesk } from "../tokens";
import { Btn, Empty, TabsBar } from "../ui";
import { useChangeWatch } from "../useChangeWatch";
import { useNow } from "../useNow";
import { VehicleListName } from "../VehicleListName";
import { offerAge } from "../vehicle/coverActivity";
import { detailTime } from "../vehicle/desktopModel";
import { useSidebarWidth } from "../sidebarWidth";
import { BOARD_PHOTO, BoardHead, boardRow, boardScale, GivingCells, ReceivingCells } from "./BoardRow";
import { deadlineGroup, deskMark, deskDestination, deskPanes, deskTitle, givingValues, holdOrder, paneLabel, type DeskCar, type DeskEvent, type Pane, type Sort } from "./model";
import { useDeskFeed, type DeskFeed } from "./useDeskFeed";

const SPLIT_WIDTH = 1000;
const groupLabels = { live: "Open for covers", unknown: "Closing time unavailable", ended: "Covers closed · cover active" };
const eventLabels = { placed: "Cover placed", raised: "Cover raised", reduced: "Cover reduced" };
const epoch = (value?: string | null) => parseTime(value)?.getTime();
const eventAge = (event: DeskEvent | null | undefined, now: number, label: string) => {
  const at = epoch(event?.at);
  return at == null ? null : `${label} ${offerAge(at, now).toLowerCase()}`;
};

function Event({ event, now, actor = true }: { event: DeskEvent; now: number; actor?: boolean }) {
  const age = epoch(event.at);
  const fresh = age != null && now - age < 60 * 60_000;
  const amounts = event.amount == null ? null : event.previous == null ? rand(event.amount) : `${rand(event.previous)} → ${rand(event.amount)}`;
  const name = actor ? event.dealer || event.agent : null;
  return <View style={s.event}>
    <Text style={[s.eventLead, fresh && s.fresh]}>{eventLabels[event.kind]}{amounts ? ` · ${amounts}` : ""}</Text>
    <Text style={s.caption}>{[name, `${detailTime(event.at)} SAST`].filter(Boolean).join(" · ")}</Text>
  </View>;
}

function ReceivingFacts({ car, now }: { car: DeskCar; now: number }) {
  const count = car.open_cover_count ?? 0;
  const ages = [eventAge(car.latest_placement, now, "Last placement"), eventAge(car.latest_revision, now, "Last price change")].filter(Boolean);
  return <>
    <View style={s.amountLine}>
      <Text style={s.caption}>{`${count} open ${count === 1 ? "cover" : "covers"}`}</Text>
      {car.top ? <Text style={s.amount}>{rand(car.top.amount)}</Text> : null}
      {car.top ? <Text style={s.caption}>{["Highest", car.top.dealer || car.top.agent].filter(Boolean).join(" · ")}</Text> : null}
    </View>
    {car.latest ? <Event event={car.latest} now={now} /> : <Text style={s.caption}>{car.listed_at ? `Listed ${detailTime(car.listed_at)} SAST` : "Listing time unavailable"}</Text>}
    {ages.length ? <Text style={s.caption}>{ages.join(" · ")}</Text> : null}
    {car.activity_complete === false ? <Text style={s.caption}>Earlier activity unavailable</Text> : null}
  </>;
}

function GivingFacts({ car, now }: { car: DeskCar; now: number }) {
  const v = givingValues(car, now);
  const standing = car.my_cover && (car.my_cover.status == null || car.my_cover.status === "active");
  const event = car.my_cover?.latest_revision ?? car.my_cover?.placement;
  const ending = v.group === "live" && (epoch(car.open_until) ?? Infinity) - now <= 86_400_000;
  return <>
    <View style={s.amountLine}>
      <Text style={s.caption}>{car.my_cover?.status === "declined" ? "Cover declined" : standing ? "Your active cover" : "No cover placed"}</Text>
      {v.amount != null ? <Text style={s.amount}>{rand(v.amount)}</Text> : null}
      <Text style={[s.eventLead, ending && s.urgent]}>{v.deadline}</Text>
    </View>
    {v.trade != null ? <Text style={s.caption}>{`${v.label} ${rand(v.trade)}${v.difference ? ` · ${v.difference}` : ""}`}</Text> : null}
    {event ? <Event event={event} now={now} actor={false} /> : null}
    {car.has_trust_report === true ? <Text style={s.report}>Trust Report available</Text> : null}
  </>;
}

function DeskRow({ car, pane, now, board, lit, setNode, onRead, onOpen }: { car: DeskCar; pane: Pane; now: number; board: boolean; lit: boolean;
  setNode: (node: View | null) => void; onRead: () => void; onOpen: () => void }) {
  const [focused, setFocused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const details = [car.reference, car.mileage != null ? km(car.mileage) : null, pane === "giving" && car.dealership_province].filter(Boolean);
  return <Link asChild href={deskDestination(pane, car)} push>
    <Pressable ref={setNode} accessibilityRole="link" onPress={onOpen} testID={`desk-${pane}-row-${car.id}`}
      onFocus={() => { setFocused(true); onRead(); }} onBlur={() => setFocused(false)} onHoverIn={() => setHovered(true)} onHoverOut={() => setHovered(false)}
      style={StyleSheet.flatten([s.row, board && boardRow, board && lit && s.lit, hovered && s.hover, focused && s.focus])}>
      <View style={[s.photo, board && BOARD_PHOTO]} aria-hidden>
        <ListPhoto photo={listPicture(car)}>
          {uri => uri ? <Image source={{ uri }} resizeMode="cover" style={StyleSheet.absoluteFill} /> : <Hatch />}
        </ListPhoto>
      </View>
      {board ? pane === "receiving" ? <ReceivingCells car={car} now={now} /> : <GivingCells car={car} now={now} /> : <>
      <View style={s.rowText}>
        <VehicleListName vehicle={car} small />
        {details.length ? <Text style={s.caption}>{details.join(" · ")}</Text> : null}
        {pane === "receiving" ? <ReceivingFacts car={car} now={now} /> : <GivingFacts car={car} now={now} />}
      </View>
      <View aria-hidden><NavIcon name="chevron" color={C.sand} size={17} /></View>
      </>}
    </Pressable>
  </Link>;
}

const LIT_FOR = 8_000;
/** The cars a refresh changed, for a few seconds: their rows are marked on the board, so a new or raised cover is seen without reading. */
function useChanged(rows: DeskCar[]) {
  const [seen, setSeen] = useState(rows);
  const [changed, setChanged] = useState<ReadonlySet<string>>(new Set());
  if (seen !== rows) {
    const before = new Map(seen.map(car => [car.id, deskMark(car)]));
    const now = rows.filter(car => before.has(car.id) && before.get(car.id) !== deskMark(car)).map(car => car.id);
    setSeen(rows);
    if (now.length) setChanged(new Set(now));
  }
  useEffect(() => {
    if (!changed.size) return;
    const timer = setTimeout(() => setChanged(new Set()), LIT_FOR);
    return () => clearTimeout(timer);
  }, [changed]);
  return changed;
}

function FeedPane({ pane, feed, now, board, visible, restoreFocus, onOpen }: {
  pane: Pane; feed: DeskFeed; now: number; board: boolean; visible: boolean; restoreFocus: boolean; onOpen: () => void;
}) {
  const windowWidth = useWindowDimensions().width;
  const menu = useSidebarWidth();
  const scale = board ? boardScale(windowWidth, menu) : 1;
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>("priority");
  const [order, setOrder] = useState<string[] | null>(null);
  const selected = useRef<string | null>(null);
  const scroll = useRef<ScrollView>(null);
  const y = useRef(0);
  const nodes = useRef(new Map<string, View>());
  const changed = useChanged(feed.rows);
  const { cars, ids } = useMemo(() => {
    const cars = new Map(feed.rows.map(car => [car.id, car]));
    const priority = [...feed.rows];
    if (sort === "vehicle") priority.sort((a, b) => deskTitle(a).localeCompare(deskTitle(b), undefined, { numeric: true }) || a.id.localeCompare(b.id));
    return { cars, ids: priority.map(car => car.id) };
  }, [feed.rows, sort]);
  const displayIds = useMemo(() => order ? holdOrder(order, ids) : ids, [order, ids]);
  const reordered = ids.some((id, index) => id !== displayIds[index]);
  const term = query.trim().toLowerCase();
  const rows = displayIds.map(id => cars.get(id)!).filter(car => !term
    || [deskTitle(car), car.reference, car.dealership_province].some(value => value?.toLowerCase().includes(term)));

  const restorePosition = useCallback((focus: boolean) => {
    if (!visible) return;
    scroll.current?.scrollTo({ y: y.current, animated: false });
    const id = selected.current;
    if (focus && restoreFocus && id) nodes.current.get(id)?.focus?.();
  }, [visible, restoreFocus]);
  useFocusEffect(useCallback(() => {
    const frame = requestAnimationFrame(() => restorePosition(true));
    return () => cancelAnimationFrame(frame);
  }, [restorePosition]));
  useEffect(() => {
    if (!visible) return;
    const frame = requestAnimationFrame(() => restorePosition(false));
    return () => cancelAnimationFrame(frame);
  }, [visible, restorePosition]);

  function freeze() {
    if (!order) setOrder(displayIds);
  }

  function applyOrder() {
    setOrder(null);
  }

  return <View testID={`desk-pane-${pane}`} style={[s.pane, board && (pane === "receiving" ? s.boardReceiving : s.boardGiving), !visible && s.hidden]}>
    <View style={s.paneHead}>
      <View style={s.paneTitle}>
        <NavIcon name={pane === "receiving" ? "getCover" : "giveCover"} size={19} color={pane === "receiving" ? C.green : C.sky} />
        <View style={s.rowText}>
          <Text accessibilityRole="header" style={s.subhead}>{paneLabel(pane)}</Text>
          <Text style={s.caption}>{pane === "receiving" ? "Our vehicles" : "Other dealers’ vehicles"}</Text>
        </View>
        <Btn small kind="graphite" icon="history" label={feed.error ? "Retry" : "Refresh"} disabled={feed.loading}
          accessibilityLabel={`${feed.error ? "Retry" : "Refresh"} ${paneLabel(pane).toLowerCase()}`} onPress={feed.refresh} testID={`desk-refresh-${pane}`} />
      </View>
      <View style={s.filterRow}>
        <View style={s.search}><ListSearch fluid value={query} onChangeText={setQuery} placeholder="Search vehicles"
          accessibilityLabel="Search vehicle or TA number" testID={`desk-search-${pane}`} /></View>
        <SelectBox label={pane === "receiving" ? "Latest activity" : "Closing soonest"} value={sort === "vehicle" ? "Vehicle name" : null}
          options={[{ value: "Vehicle name", label: "Vehicle name" }]} onChange={value => { setOrder(null); setSort(value ? "vehicle" : "priority"); }}
          testID={`desk-sort-${pane}`} />
      </View>
      {feed.error ? <Text role="status" style={[s.caption, s.urgent]}>{feed.at ? "Refresh failed. Showing the previous results." : "Couldn’t load this feed."}</Text> : null}
      {feed.denied ? <Text role="status" style={s.caption}>This feed is unavailable to this account.</Text> : null}
      {feed.truncated ? <Text style={s.caption}>The server returned a limited set of vehicles.</Text> : null}
      {reordered && !feed.denied ? <Btn small kind="graphite" icon="up" label="Show updates" onPress={applyOrder} testID={`desk-show-updates-${pane}`} /> : null}
    </View>
    <PageScale.Provider value={scale}>
    <View style={[s.scroll, scale !== 1 && ({ zoom: scale } as ViewStyle)]}>
    {board && rows.length ? <BoardHead pane={pane} /> : null}
    <ScrollRegion ref={scroll} style={s.scroll} accessibilityLabel={`${paneLabel(pane)} vehicles`} testID={`desk-scroll-${pane}`}
      onScroll={event => { if (!visible) return; y.current = event.nativeEvent.contentOffset.y; if (y.current > 0) freeze(); }} scrollEventThrottle={32}
      maintainVisibleContentPosition={{ minIndexForVisible: 0 }} keyboardShouldPersistTaps="handled">
      {rows.map((car, index) => {
        const group = pane === "giving" && sort === "priority" ? deadlineGroup(car, now) : undefined;
        const heading = group && (index === 0 || deadlineGroup(rows[index - 1], now) !== group) ? groupLabels[group] : null;
        return <View key={car.id}>
          {heading ? <Text accessibilityRole="header" style={s.group}>{heading}</Text> : null}
          <DeskRow car={car} pane={pane} now={now} board={board} lit={changed.has(car.id)} setNode={node => { if (node) nodes.current.set(car.id, node); else nodes.current.delete(car.id); }}
            onRead={freeze} onOpen={() => { freeze(); selected.current = car.id; onOpen(); }} />
        </View>;
      })}
      {!rows.length && !feed.denied && !feed.error && feed.at ? <Empty text={term ? "No loaded vehicles match your search." : pane === "receiving" ? "No open valuations. Vehicles you send for cover appear here." : "No vehicles are available to cover."} /> : null}
      {!feed.at && !feed.denied && !feed.error ? <View style={s.progress}><TradeAppLoading accessibilityLabel={`Loading ${paneLabel(pane).toLowerCase()}`} /></View> : null}
      {feed.next && !feed.denied ? <View style={s.more}><Btn small kind="graphite" label={feed.loading ? "Loading…" : "Load more vehicles"}
        disabled={feed.loading} onPress={feed.more} testID={`desk-more-${pane}`} /></View> : null}
    </ScrollRegion>
    </View>
    </PageScale.Provider>
  </View>;
}

export function TradingDesk({ access }: { access: { receiving: boolean; giving: boolean } }) {
  const desk = useDesk();
  const now = useNow();
  const receiving = useDeskFeed("receiving", access.receiving);
  const giving = useDeskFeed("giving", access.giving);
  const [pane, setPane] = useState<Pane>(access.receiving ? "receiving" : "giving");
  const [width, setWidth] = useState(0);
  const [deadlines, setDeadlines] = useState(false);
  const [watchHealthy, setWatchHealthy] = useState(false);
  const economy = manualMonitoring();
  useChangeWatch(() => { receiving.refresh(); giving.refresh(); }, !economy, setWatchHealthy);
  const authorised = deskPanes.filter(item => access[item.key]);
  const active = access[pane] ? pane : authorised[0].key;
  const split = desk && width >= SPLIT_WIDTH && authorised.length === 2;
  const feeds = { receiving, giving };
  const open = authorised.map(item => feeds[item.key]);
  const times = open.map(feed => feed.at).filter((at): at is string => !!at).sort();
  const healthy = open.every(feed => !!feed.at && !feed.error && !feed.denied);
  const status = watchHealthy && healthy && !economy ? "Live" : times.length ? `Updated at ${detailTime(times[0])} SAST` : "Waiting for first update";

  const content = <>
    <PageHead title="Trading desk" sub={<Text role="status" style={[s.caption, status === "Live" && s.fresh]}>{status}</Text>}
      right={access.giving && !giving.denied ? <Btn small kind="graphite" icon="clock" iconColor={C.amber} label="Closing times"
        onPress={() => setDeadlines(true)} testID="desk-feed-deadlines" /> : undefined} />
    {!split && authorised.length > 1 ? <TabsBar segmented tabs={authorised} label="Trading desk feed" value={active}
      onChange={key => setPane(key === "giving" ? "giving" : "receiving")} testID="desk-tabs" /> : null}
    <View style={s.panes} onLayout={event => setWidth(event.nativeEvent.layout.width)} testID="desk-panes">
      {authorised.map(item => <FeedPane key={item.key} pane={item.key} feed={feeds[item.key]} now={now} board={desk}
        visible={split || item.key === active} restoreFocus={item.key === active} onOpen={() => setPane(item.key)} />)}
    </View>
    {access.giving ? <FeedDeadlinesSheet desk open={deadlines && !giving.denied} onClose={() => setDeadlines(false)} now={now} /> : null}
  </>;
  return <SafeAreaView edges={desk ? [] : ["top"]} style={s.frame} testID="information-trading-desk">
    {desk ? null : <PhoneHead />}
    <View style={desk ? s.deskBody : s.phoneBody}>{content}</View>
  </SafeAreaView>;
}

const s = StyleSheet.create({
  frame: { flex: 1, minHeight: 0, backgroundColor: C.void },
  deskBody: { flex: 1, minHeight: 0, paddingHorizontal: 20, paddingTop: LAYOUT.pageTop, paddingBottom: LAYOUT.pageBottom, gap: 16 },
  phoneBody: { flex: 1, minHeight: 0, paddingHorizontal: LAYOUT.gutter, paddingBottom: 9, gap: 10 },
  panes: { flex: 1, minHeight: 0, flexDirection: "row", gap: 14 },
  pane: { flex: 1, minWidth: 0, minHeight: 0, borderWidth: 1, borderColor: C.mist, borderRadius: radius.block, backgroundColor: C.ink, overflow: "hidden" },
  // The same shares at every width: the receiving side has more to show.
  boardReceiving: { flex: 1.32, borderTopWidth: 3, borderTopColor: C.green },
  boardGiving: { borderTopWidth: 3, borderTopColor: C.sky },
  hidden: { display: "none" },
  paneHead: { padding: 12, gap: 8, borderBottomWidth: 1, borderColor: C.mist },
  paneTitle: { flexDirection: "row", alignItems: "center", gap: 8 },
  subhead: { ...body(700), fontSize: 17, lineHeight: 22, color: C.white },
  filterRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 7 },
  search: { flex: 1, minWidth: 145 },
  scroll: { flex: 1, minHeight: 0 },
  row: { minHeight: 94, flexDirection: "row", alignItems: "center", gap: 10, padding: 11, borderBottomWidth: 1, borderColor: C.mist },
  lit: { backgroundColor: C.greenTint, boxShadow: `inset 3px 0 0 ${C.green}` },
  hover: { backgroundColor: C.slate },
  focus: { backgroundColor: C.greenTint },
  photo: { width: 72, height: 48, borderRadius: radius.nav, backgroundColor: C.head, overflow: "hidden" },
  rowText: { flex: 1, minWidth: 0, gap: 3 },
  caption: { ...TYPE.textSm, color: C.paper },
  amountLine: { flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", columnGap: 9, rowGap: 2 },
  amount: { ...heading(700), fontSize: 21, lineHeight: 24, color: C.white },
  event: { gap: 2, borderLeftWidth: 2, borderColor: C.mist, paddingLeft: 7, marginTop: 2 },
  eventLead: { ...body(700), fontSize: 13, lineHeight: 18, color: C.white },
  fresh: { color: C.green },
  urgent: { color: C.amber },
  report: { ...TYPE.textSm, color: C.sky },
  group: { ...body(700), fontSize: 13, color: C.paper, backgroundColor: C.head, paddingHorizontal: 11, paddingVertical: 6 },
  progress: { alignItems: "center", paddingVertical: 20 },
  more: { alignItems: "center", padding: 12 },
});
