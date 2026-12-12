/**
 * Submissions (#480), built from the prototype's `vSubs` (app.js) and `.sub-head`, `.subs-t`, `.list` (styles.css,
 * desktop.css). Desktop: the title with search and New valuation, filter chips and a table that fits the window.
 * Phone: the chips and a list. A row opens the car, where the outcome is recorded.
 */
import React, { useMemo, useState } from "react";
import { Image, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useRouter } from "expo-router";

import { CHECK_SUBMISSION, SUBMISSION_STATUS } from "../carStatus";
import { ValueSourceBadge } from "../DesktopValuation";
import { heading, TYPE } from "../fonts";
import { VEHICLE_SEARCH_PLACEHOLDER } from "../format";
import { SelectBox } from "../give/SelectBox";
import { ListSearch, ListToolbar } from "../ListToolbar";
import { Page, PageControls, PageHead } from "../Page";
import { SubmissionAttention } from "../SubmissionAttention";
import { DTable, nextTableSort, sortDate, sortTableRows, type Col, type TableSort } from "../Table";
import { C, radius, useDesk } from "../tokens";
import { Btn, Chip, Chips, Empty, Tag } from "../ui";
import { useNow } from "../useNow";
import { useVehicleLayout, VehicleBlock, VehicleBlocks, VehicleBlockStats, VehicleLayoutSwitch } from "../VehicleBlocks";
import { vehicleIdentityColumns } from "../VehicleIdentityColumns";
import { VehicleRowPreview } from "../VehicleRowPreview";
import { VehicleListName } from "../VehicleListName";
import { counts, feedStatus, FILTERS, pick, type Card, type Filter } from "./board";
import { useBoard, type Board } from "./useBoard";
import { useScreenPerformance } from "@/src/utils/useScreenPerformance";

type BoardView = { board: Board; f: Filter; setF: (f: Filter) => void };

function LoadError({ board }: { board: Board }) {
  return <View style={s.loadError}>
    <Text style={s.errorText} accessibilityLiveRegion="polite">
      {board.hasData ? "Couldn’t refresh valuations." : "Couldn’t load your valuations."}
    </Text>
    <Btn small kind="graphite" label="Retry" onPress={board.reload} testID="subs-retry" />
  </View>;
}

function SubmissionsEmpty({ board, clear }: { board: Board; clear: () => void }) {
  if (board.loading) return <Empty text="Loading your valuations…" />;
  if (!board.hasData) return null;
  if (!board.cards.length) return <Empty text="No valuations yet." />;
  return <Empty text="No valuations match this view.">
    <Btn small kind="graphite" label="Clear filters" onPress={clear} testID="subs-clear" />
  </Empty>;
}

/** `.th` / `.dthumb`: the car's photo, slate while there is none. */
function Thumb({ uri, w, h, r }: { uri: string | null; w: number; h: number; r: number }) {
  return (
    <View style={{ width: w, height: h, borderRadius: r, backgroundColor: C.slate, overflow: "hidden" }}>
      {uri ? <Image source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="cover" accessibilityIgnoresInvertColors /> : null}
    </View>
  );
}

const fig = (v: string | number) => <Text style={s.fig}>{v}</Text>;

function FeedStatus({ car, now }: { car: Card; now: number }) {
  const { label, date } = feedStatus(car, now);
  return (
    <View style={s.feedStatus}>
      <Text style={s.standing}>{label}</Text>
      {date ? <Text style={s.sand}>{date}</Text> : null}
    </View>
  );
}

function Desktop({ board, f, setF }: BoardView) {
  const { cards, q, setQ } = board;
  const router = useRouter();
  const now = useNow();
  const { width } = useWindowDimensions();
  // Keep the source and action in view on laptops by folding the feed and status into the vehicle preview.
  const showFeedColumn = width >= 1810;
  const showStatusColumn = width >= 1700;
  const compact = width < 1536;
  const [sort, setSort] = useState<TableSort>({ key: "submitted", dir: -1 });
  const vehicleLayout = useVehicleLayout("submissions");
  const open = (c: Card) => router.push(`/vehicle/${c.id}` as never);
  const columns: Col<Card>[] = [
    { key: "car", label: "Vehicle", minWidth: compact ? 136 : 280, sortValue: c => c.title, render: (c) => (
      <VehicleRowPreview photo={c.thumbnail} vehicle={c.raw} compact={compact}>
        {!showFeedColumn ? <FeedStatus car={c} now={now} /> : null}
        {!showStatusColumn ? <Tag {...SUBMISSION_STATUS[c.status]} /> : null}
        {c.needsCheck ? <SubmissionAttention /> : null}
      </VehicleRowPreview>
    ) },
    ...vehicleIdentityColumns<Card>(c => c.raw, {
      referenceWidth: compact ? 126 : showFeedColumn ? 144 : 136,
      plateWidth: 106,
    }),
    { key: "submitted", label: "Submitted", width: compact ? 96 : 104, sortValue: c => sortDate(c.raw.created_at ?? c.raw.submitted_at),
      render: c => c.submitted.replace(/ /g, "\u00a0") },
    { key: "source", label: "Source", width: 96, align: "center", sortValue: c => c.source,
      render: c => c.source ? <ValueSourceBadge values={c.values} testID="subs-source" /> : "—" },
    { key: "covers", label: "Covers", width: 58, align: "center", sortValue: c => c.covers, render: c => fig(c.covers) },
    { key: "top", label: "Highest cover", width: 110, align: "right", sortValue: c => c.topValue, render: c => fig(c.top) },
    { key: "feed", label: "Live feed", width: 100, sortValue: c => c.feedAt, render: c => <FeedStatus car={c} now={now} /> },
    { key: "status", label: "Status", width: 132, sortValue: c => SUBMISSION_STATUS[c.status].label, render: c => <Tag large {...SUBMISSION_STATUS[c.status]} /> },
    { key: "open", label: "", width: 80, align: "right", render: (c) => <Btn label="Open" onPress={() => open(c)} accessibilityLabel={`Open ${c.title}`} testID={`subs-open-${c.id}`} textStyle={s.openText} /> },
  ];
  const matches = useMemo(() => pick(cards, f, q), [cards, f, q]);
  const rows = sortTableRows(matches, columns.find(c => c.key === sort.key)?.sortValue, sort.dir);
  const listColumns = columns.filter(c => (showFeedColumn || c.key !== "feed") && (showStatusColumn || c.key !== "status"));
  const sortBy = (key: string) => setSort(previous => nextTableSort(previous, key));
  const empty = <SubmissionsEmpty board={board} clear={() => { setQ(""); setF("all"); }} />;
  return (
    <Page fit testID="subs-page">
      <PageControls gap={16}>
        <PageHead title="My Valuations" sub="Vehicles you’ve sent for cover."
          right={<Btn kind="primary" small icon="plus" label="New valuation" onPress={() => router.push("/submit")} testID="subs-new" />} />
        <ListToolbar search={<ListSearch value={q} onChangeText={setQ} placeholder={VEHICLE_SEARCH_PLACEHOLDER} testID="subs-search" />}
          filters={<>
            <Filters board={board} f={f} setF={setF} />
            {vehicleLayout.layout === "grid" || !showFeedColumn ? (
              <>
                <SelectBox label="Sort by" value={sort.key} options={columns.filter(c => c.sortValue).map(c => ({ value: c.key, label: c.label }))}
                  onChange={key => { if (key && key !== sort.key) sortBy(key); }} testID="subs-sort" />
                <Btn small icon={sort.dir === 1 ? "up" : "downArrow"} label={sort.dir === 1 ? "Ascending" : "Descending"}
                  onPress={() => sortBy(sort.key)} testID="subs-sort-direction" />
              </>
            ) : null}
          </>}>
          <VehicleLayoutSwitch layout={vehicleLayout.layout} onChange={vehicleLayout.change} />
        </ListToolbar>
        {board.error ? <LoadError board={board} /> : null}
      </PageControls>
      {vehicleLayout.layout === "grid" ? (
        <VehicleBlocks label="Your valuations" rows={rows} rowKey={c => c.id} empty={empty} testID="subs-blocks" renderBlock={c => {
          const feed = feedStatus(c, now);
          const description = [c.sub, c.submitted !== "—" ? `Submitted ${c.submitted}` : null].filter(Boolean).join(" · ");
          return (
            <VehicleBlock photo={c.thumbnail} vehicle={c.raw} fallback={c.raw.reference ?? undefined} description={description} plate={c.raw.license_number} action="Open valuation"
              titleBadge={<Tag {...SUBMISSION_STATUS[c.status]} />}
              plateAside={c.source ? <ValueSourceBadge values={c.values} testID="subs-source" /> : null}
              onPress={() => open(c)} testID={`subs-block-${c.id}`}>
              <VehicleBlockStats items={[
                { label: "Highest cover", value: c.top },
                { label: "Covers", value: c.covers },
                { label: "Live feed", value: feed.date ? "Not live yet" : feed.label },
              ]} />
              {c.needsCheck ? <SubmissionAttention /> : null}
            </VehicleBlock>
          );
        }} />
      ) : (
        <DTable spacious label="Your valuations" columns={listColumns} rows={rows} rowKey={c => c.id} onOpen={open}
          sort={sort} onSort={sortBy} testID="subs-table" empty={empty} />
      )}
    </Page>
  );
}

function Filters({ board, f, setF, scroll }: BoardView & { scroll?: boolean }) {
  const { cards, cut, hasData } = board;
  const n = useMemo(() => counts(cards), [cards]);
  const more = cut ? "+" : "";
  return (
    <View style={s.filters}>
      <View style={s.filterControls}>
        <View role="group" accessibilityLabel="Valuation status" style={s.statusFilters}>
          <Chips scroll={scroll}>
            {FILTERS.map((o) => (
              <Chip key={o.key} label={hasData ? `${o.label} · ${n[o.key]}${more}` : o.label} on={f === o.key} onPress={() => setF(o.key)} testID={`subs-f-${o.key}`} />
            ))}
          </Chips>
        </View>
        {n.check || f === "check" ? <Btn small kind="graphite" on={f === "check"} icon="info" iconColor={f === "check" ? C.void : C.amber}
          label={hasData ? `${CHECK_SUBMISSION} · ${n.check}${more}` : CHECK_SUBMISSION} onPress={() => setF(f === "check" ? "all" : "check")} testID="subs-f-check" /> : null}
      </View>
      {cut ? <Text style={[s.sand, { marginTop: 8 }]} testID="subs-cut">Only your newest cars are listed. Older ones are in History.</Text> : null}
    </View>
  );
}

function Phone({ board, f, setF }: BoardView) {
  const { cards, q, setQ } = board;
  const router = useRouter();
  const [searchOpen, setSearchOpen] = useState(!!q);
  const shown = useMemo(() => pick(cards, f, q), [cards, f, q]);
  return (
    <Page testID="subs-page">
      <PageHead title="My Valuations" style={s.phoneHead} right={<Btn small kind="graphite" icon={searchOpen ? "x" : "search"}
        label={searchOpen ? "Close search" : "Search"} accessibilityLabel={searchOpen ? "Close search" : "Search valuations"}
        expanded={searchOpen} testID="subs-toggle-search"
        onPress={() => { setSearchOpen(!searchOpen); if (searchOpen) setQ(""); }} />} />
      {searchOpen ? <ListSearch autoFocus value={q} onChangeText={setQ} placeholder={VEHICLE_SEARCH_PLACEHOLDER} testID="subs-search" /> : null}
      <Filters board={board} f={f} setF={setF} scroll />
      {board.error ? <LoadError board={board} /> : null}
      <View>
        {shown.map((c) => (
          <Pressable key={c.id} onPress={() => router.push(`/vehicle/${c.id}` as never)} accessibilityRole="link" testID={`subs-row-${c.id}`}
            style={({ pressed }) => [s.prow, pressed && { opacity: 0.85 }]}>
            <Thumb uri={c.thumbnail} w={72} h={72} r={radius.thumbLg} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <VehicleListName vehicle={c.raw} small />
              <Text style={s.sand}>{c.sub}</Text>
              {c.needsCheck ? <SubmissionAttention /> : null}
            </View>
            <View style={{ alignItems: "flex-end", gap: 4 }}>
              <Tag {...SUBMISSION_STATUS[c.status]} style={{ alignSelf: "flex-end" }} />
              <Text style={s.pamt}>{c.amount}</Text>
            </View>
          </Pressable>
        ))}
        {!shown.length ? <SubmissionsEmpty board={board} clear={() => { setQ(""); setF("all"); }} /> : null}
      </View>
    </Page>
  );
}

export function SubmissionsRedesign() {
  const b = useBoard();
  useScreenPerformance("submissions", b.hasData, !!b.error);
  const desk = useDesk();
  const [f, setF] = useState<Filter>("all");
  return desk
    ? <Desktop board={b} f={f} setF={setF} />
    : <Phone board={b} f={f} setF={setF} />;
}

const s = StyleSheet.create({
  sand: { ...TYPE.textSm, color: C.sand },
  feedStatus: { minWidth: 0, flexShrink: 1, gap: 2 },
  standing: { ...TYPE.textMd, color: C.paper },
  fig: { ...heading(600), fontSize: 22, lineHeight: 28, color: C.white },
  openText: { fontSize: 16, lineHeight: 22 },
  filters: { flexShrink: 1, minWidth: 0 },
  filterControls: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  statusFilters: { minWidth: 0, flexShrink: 1 },
  phoneHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 },
  loadError: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8,
    padding: 10, borderWidth: 1, borderColor: C.mist, borderRadius: radius.nav, backgroundColor: C.head },
  errorText: { ...TYPE.textMd, color: C.amber, flex: 1, minWidth: 0 },
  prow: { flexDirection: "row", alignItems: "center", gap: 14, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: C.mist },
  pamt: { ...heading(600), fontSize: 24, lineHeight: 26, color: C.white },
});
