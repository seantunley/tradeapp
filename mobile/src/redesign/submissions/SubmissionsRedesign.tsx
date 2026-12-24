/**
 * Submissions (#480), built from the prototype's `vSubs` (app.js) and `.sub-head`, `.subs-t`, `.list` (styles.css,
 * desktop.css). Desktop: the title with search and New valuation, filter chips and a table that fits the window.
 * Phone: the chips and a list. A row opens the car, where the outcome is recorded.
 */
import { isStandalone } from "@/src/pwa/pwa";
import React, { useMemo, useState } from "react";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useRouter } from "expo-router";

import { CHECK_SUBMISSION, SUBMISSION_STATUS } from "../carStatus";
import { ValueSourceBadge } from "../DesktopValuation";
import { TYPE } from "../fonts";
import { VEHICLE_SEARCH_PLACEHOLDER } from "../format";
import { SelectBox } from "../give/SelectBox";
import { ListSearch, ListToolbar } from "../ListToolbar";
import { newCar } from "../nav";
import { Page, PageControls, PageHead, PhoneListPage } from "../Page";
import { SubmissionAttention } from "../SubmissionAttention";
import { DTable, nextTableSort, sortDate, type Col, type TableSort } from "../Table";
import { COVERS_TIP, FEED_TIP } from "../keyTerms";
import { phone as p } from "../Phone";
import { PhoneFilters } from "../PhoneFilters";
import { C, HOME, nativeApp, radius, useDesk } from "../tokens";
import { Btn, Chip, Chips, Empty, Tag } from "../ui";
import { useNow } from "../useNow";
import { useVehicleLayout, VehicleBlock, VehicleBlocks, VehicleBlockStats, VehicleLayoutSwitch } from "../VehicleBlocks";
import { vehicleIdentityColumns } from "../VehicleIdentityColumns";
import { CoverDeadline, CoverStatus, CoverVehicle, EditAction, OpenLabel, submittedTime, VehicleListCard, coverList as row } from "../CoverList";
import { counts, DEFAULT_FILTER, editable, feedStatus, FILTERS, type Card, type Filter } from "./board";
import { VehiclePager } from "./VehiclePager";
import { useScopeKey } from "../useScopeKey";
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
  if (!board.q.trim() && !(board.facets?.all ?? board.cards.length)) return <Empty text="No valuations yet." />;
  return <Empty text="No valuations match this view.">
    <Btn small kind="graphite" label="Clear filters" onPress={clear} testID="subs-clear" />
  </Empty>;
}

/** Reserve the first phone card, without showing a stale car or announcing an empty result. */
function PendingValuation() {
  return <View testID="subs-pending" accessible accessibilityRole="progressbar" accessibilityState={{ busy: true }}
    accessibilityLabel="Loading your valuations" style={row.card}>
    <View style={[row.identity, row.tight]}>
      <View style={[row.photo, row.small]} />
      <View style={[row.name, { gap: 9 }]}>
        <View style={[s.line, { width: "75%" }]} />
        <View style={[s.line, { width: "45%" }]} />
        <View style={[s.line, { width: "60%" }]} />
      </View>
    </View>
    <View style={[row.between, row.metrics, { minHeight: 51 }]}>
      <View style={[s.line, { width: "22%", height: 24 }]} />
      <View style={[s.line, { width: "23%" }]} />
      <View style={[s.line, { width: "20%" }]} />
    </View>
    <View style={[row.between, { minHeight: 36 }]}>
      <View style={[s.line, { width: "32%" }]} />
      <View style={[s.line, { width: "20%", height: 28 }]} />
    </View>
  </View>;
}

function FeedStatus({ car, now, showFeedLabel }: { car: Card; now: number; showFeedLabel?: boolean }) {
  if (car.feedAt != null) return <CoverDeadline showFeedLabel={showFeedLabel} until={car.feedAt} now={now} />;
  const { label, date } = feedStatus(car, now);
  return (
    <View style={s.feedStatus}>
      <Text style={row.detail}>{label}</Text>
      {date ? <Text style={s.sand}>{date}</Text> : null}
    </View>
  );
}

function Desktop({ board, f, setF, sort, setSort }: BoardView & { sort: TableSort; setSort: React.Dispatch<React.SetStateAction<TableSort>> }) {
  const { cards, q, setQ } = board;
  const router = useRouter();
  const now = useNow();
  const { width } = useWindowDimensions();
  const compact = width < 1400;
  const vehicleLayout = useVehicleLayout("submissions");
  const open = (c: Card) => router.push(`/vehicle/${c.id}` as never);
  const edit = (c: Card) => router.push(`/submit?resubmit_from=${encodeURIComponent(c.id)}` as never);
  // Bound the vehicle preview and share spare width across the six data columns.
  const columns: Col<Card>[] = [
    { key: "car", label: "Vehicle", width: compact ? 276 : 360, sortValue: c => c.title, render: c => (
      <CoverVehicle target="submissions" photo={c.photo} car={c.raw} plate={compact && sort.key !== "plate" ? null : c.raw.license_number} compact={compact}>
        {c.needsCheck ? <SubmissionAttention /> : null}
      </CoverVehicle>
    ) },
    { key: "submitted", label: "Submitted", minWidth: 86, align: "center", sortValue: c => sortDate(c.raw.created_at ?? c.raw.submitted_at),
      render: c => submittedTime(c.raw.created_at ?? c.raw.submitted_at) },
    { key: "source", label: "Source", minWidth: 76, align: "center", sortValue: c => c.source,
      render: c => c.source ? <ValueSourceBadge plain values={c.values} testID="subs-source" /> : "—" },
    { key: "covers", label: "Covers", tip: COVERS_TIP, minWidth: 76, flex: 0.85, align: "center", sortValue: c => c.covers, render: c => <Text style={row.amount}>{c.covers}</Text> },
    { key: "top", label: "Highest cover", minWidth: 98, flex: 1.15, align: "right", sortValue: c => c.topValue, render: c => <Text style={row.amount}>{c.top}</Text> },
    { key: "feed", label: "Open for covers", tip: FEED_TIP, minWidth: 90, flex: 1.1, align: "center", sortValue: c => c.feedAt, render: c => <FeedStatus car={c} now={now} /> },
    { key: "status", label: "Status", minWidth: 100, flex: 1.15, align: "center", sortValue: c => SUBMISSION_STATUS[c.status].label,
      render: c => <CoverStatus {...SUBMISSION_STATUS[c.status]} /> },
    // Edit loads the car into Submit and saves it as a new version, cancelling its covers once confirmed (#1117).
    // Only on a computer: never in the installed app (native or the home-screen web app), even on a wide screen (owner, 18 Dec 2026, #1344).
    { key: "open", label: "", width: 168, render: c => (
      <View style={s.actions}>
        {editable(c) && !(nativeApp() || isStandalone()) ? <EditAction label={`Edit ${c.title}`} onPress={() => edit(c)} testID={`subs-edit-${c.id}`} /> : null}
        <View style={s.action}><OpenLabel testID={`subs-open-${c.id}`} /></View>
      </View>
    ) },
  ];
  const identifiers = vehicleIdentityColumns<Card>(c => c.raw);
  const sortColumns = [...columns, ...identifiers];
  // In list view the visible fields already sort from their headings.
  const grid = vehicleLayout.layout === "grid";
  const menuColumns = grid ? sortColumns.filter(c => c.sortValue) : identifiers;
  const menuActive = menuColumns.some(c => c.key === sort.key);
  const rows = cards;
  const sortBy = (key: string) => setSort(previous => nextTableSort(previous, key));
  const empty = <SubmissionsEmpty board={board} clear={() => { setQ(""); setF("all"); }} />;
  return (
    <Page fit testID="subs-page">
      <PageControls gap={16}>
        <PageHead title="My Valuations" sub="Vehicles you’ve sent for cover."
          right={<>
            <SelectBox label={grid ? "Sort by" : "More sorts"} value={menuActive ? sort.key : null}
              options={menuColumns.map(c => ({ value: c.key, label: c.label }))}
              onChange={key => { if (key && key !== sort.key) sortBy(key); }} testID="subs-sort" />
            {menuActive ? <Btn small icon={sort.dir === 1 ? "up" : "downArrow"} label={sort.dir === 1 ? "Ascending" : "Descending"}
              onPress={() => sortBy(sort.key)} testID="subs-sort-direction" /> : null}
            <Btn kind="primary" small icon="plus" label="New valuation" onPress={() => router.push(newCar())} testID="subs-new" />
          </>} />
        <ListToolbar flexibleSearch search={<ListSearch value={q} onChangeText={setQ}
          placeholder={compact ? "Search vehicles" : VEHICLE_SEARCH_PLACEHOLDER} accessibilityLabel={VEHICLE_SEARCH_PLACEHOLDER} testID="subs-search" />}
          filters={<Filters board={board} f={f} setF={setF} />}>
          <VehicleLayoutSwitch layout={vehicleLayout.layout} onChange={vehicleLayout.change} />
        </ListToolbar>
        {board.error ? <LoadError board={board} /> : null}
      </PageControls>
      {grid ? (
        <VehicleBlocks key={board.offset} label="Your valuations" rows={rows} rowKey={c => c.id} empty={empty} testID="subs-blocks" renderBlock={c => {
          const feed = feedStatus(c, now);
          const description = [c.sub, c.submitted !== "—" ? `Submitted ${c.submitted}` : null].filter(Boolean).join(" · ");
          return (
            <VehicleBlock photo={c.photo} vehicle={c.raw} fallback={c.raw.reference ?? undefined} description={description} plate={c.raw.license_number} action="Open valuation"
              titleBadge={<Tag {...SUBMISSION_STATUS[c.status]} />}
              plateAside={c.source ? <ValueSourceBadge values={c.values} testID="subs-source" /> : null}
              onPress={() => open(c)} testID={`subs-block-${c.id}`}>
              <VehicleBlockStats items={[
                { label: "Highest cover", value: c.top },
                { label: "Covers", value: c.covers },
                { label: "Open for covers", value: feed.date ? "Not live yet" : feed.label },
              ]} />
              {c.needsCheck ? <SubmissionAttention /> : null}
            </VehicleBlock>
          );
        }} />
      ) : (
        <DTable key={board.offset} vehicleRows label="Your valuations" columns={columns} rows={rows} rowKey={c => c.id} onOpen={open}
          sort={sort} onSort={sortBy} testID="subs-table" empty={empty} />
      )}
      <VehiclePager page={board} id="subs" />
    </Page>
  );
}

function Filters({ board, f, setF }: BoardView) {
  const { cards, hasData } = board;
  const desk = useDesk();
  const n = useMemo(() => board.facets ?? counts(cards), [board.facets, cards]);
  return (
    <View style={s.filters}>
      <View style={s.filterControls}>
        {desk ? <View role="group" accessibilityLabel="Valuation status" style={s.statusFilters}>
          <Chips>
            {FILTERS.map((o) => (
              <Chip key={o.key} label={o.label} count={hasData ? n[o.key] : null} on={f === o.key} onPress={() => setF(o.key)} testID={`subs-f-${o.key}`} />
            ))}
          </Chips>
        </View> : <View style={{ width: "100%" }}>
          <PhoneFilters label="Valuation status" choices={FILTERS.map(o => ({
            // An absent count centres the label. Keep the count slot from the first paint.
            label: o.label, count: hasData ? `${n[o.key]}` : "", selected: f === o.key,
            onPress: () => setF(o.key), testID: `subs-f-${o.key}`,
          }))} />
        </View>}
        {n.check || f === "check" ? <Btn small kind="graphite" on={f === "check"} icon="info" iconColor={f === "check" ? C.void : C.amber}
          label={hasData ? `${CHECK_SUBMISSION} · ${n.check}` : CHECK_SUBMISSION} onPress={() => setF(f === "check" ? DEFAULT_FILTER : "check")} testID="subs-f-check" /> : null}
      </View>
    </View>
  );
}

function Phone({ board, f, setF }: BoardView) {
  const { cards, q, setQ } = board;
  const router = useRouter();
  const now = useNow();
  const { width } = useWindowDimensions();
  const [searchOpen, setSearchOpen] = useState(!!q);
  const shown = cards;
  return (
    <PhoneListPage key={board.revision} testID="subs-page" data={shown} rowKey={c => c.id}
      header={<>
        <View style={s.phoneHead}>
          <Text accessibilityRole="header" style={[p.title, p.grow, width < 360 && { fontSize: 27 }]}>My Valuations</Text>
          <Btn small kind="graphite" iconColor={HOME.tiles.get.light} icon={searchOpen ? "x" : "search"}
            style={{ minHeight: 44, paddingHorizontal: 11 }} label={searchOpen ? "Close" : "Search"} accessibilityLabel={searchOpen ? "Close search" : "Search valuations"}
            expanded={searchOpen} testID="subs-toggle-search"
            onPress={() => { setSearchOpen(!searchOpen); if (searchOpen) setQ(""); }} />
        </View>
        {searchOpen ? <ListSearch autoFocus value={q} onChangeText={setQ} placeholder={VEHICLE_SEARCH_PLACEHOLDER} testID="subs-search" /> : null}
        <Filters board={board} f={f} setF={setF} />
        {board.error ? <LoadError board={board} /> : null}
      </>}
      renderRow={c => (
        <VehicleListCard target="submissions" car={c.raw} photo={c.photo} status={SUBMISSION_STATUS[c.status]}
          feed={<FeedStatus showFeedLabel car={c} now={now} />} amount={{ label: c.amountLabel, value: c.amount }}
          footer={[c.source, `${c.covers} cover${c.covers === 1 ? "" : "s"}`].filter(Boolean).join(" · ")}
          onPress={() => router.push(`/vehicle/${c.id}` as never)} testID={`subs-row-${c.id}`}>
          {c.needsCheck ? <SubmissionAttention /> : null}
        </VehicleListCard>
      )}
      empty={board.loading ? <PendingValuation /> : <SubmissionsEmpty board={board} clear={() => { setQ(""); setF("all"); }} />}
      footer={board.previous || board.more ? <VehiclePager page={board} id="subs" /> : null} />
  );
}

export function SubmissionsRedesign() {
  return <Screen key={useScopeKey()} />;
}

function Screen() {
  const desk = useDesk();
  const [f, setF] = useState<Filter>(DEFAULT_FILTER);
  const [sort, setSort] = useState<TableSort>({ key: "submitted", dir: -1 });
  const b = useBoard(f, desk ? sort : undefined);
  useScreenPerformance("submissions", b.hasData, !!b.error);
  return desk
    ? <Desktop board={b} f={f} setF={setF} sort={sort} setSort={setSort} />
    : <Phone board={b} f={f} setF={setF} />;
}

const s = StyleSheet.create({
  line: { height: 10, borderRadius: 4, backgroundColor: C.mist },
  sand: { ...TYPE.textSm, color: C.sand },
  feedStatus: { minWidth: 0, flexShrink: 1, gap: 2 },
  filters: { flexShrink: 1, minWidth: 0 },
  filterControls: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  statusFilters: { minWidth: 0, flexShrink: 1 },
  phoneHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 },
  loadError: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8,
    padding: 10, borderWidth: 1, borderColor: C.mist, borderRadius: radius.nav, backgroundColor: C.head },
  errorText: { ...TYPE.textMd, color: C.amber, flex: 1, minWidth: 0 },
  actions: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 8, alignSelf: "stretch" },
  action: { width: 76 },
});
