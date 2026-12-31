/**
 * Submissions (#480), built from the prototype's `vSubs` (app.js) and `.sub-head`, `.subs-t`, `.list` (styles.css,
 * desktop.css). Desktop: the title with search and New valuation, a status dropdown and a table that fits the window.
 * Phone: the dropdown and a list. A row opens the car, where the outcome is recorded.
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
import { C, HOME, nativeApp, radius, useDesk } from "../tokens";
import { Btn, Empty } from "../ui";
import { useNow } from "../useNow";
import { useVehicleLayout, VehicleBlock, VehicleBlocks, VehicleBlockSort, VehicleBlockStats, VehicleLayoutSwitch } from "../VehicleBlocks";
import { vehicleIdentityColumns } from "../VehicleIdentityColumns";
import { CoverDeadline, CoverVehicle, EditAction, OpenLabel, submittedTime, VehicleListCard, coverList as row } from "../CoverList";
import { counts, DEFAULT_FILTER, editable, feedStatus, FILTERS, type Card, type Filter } from "./board";
import { VehiclePager } from "./VehiclePager";
import { useScopeKey } from "../useScopeKey";
import { useBoard, type Board } from "./useBoard";
import { useScreenPerformance } from "@/src/utils/useScreenPerformance";

type BoardView = { board: Board; f: Filter; setF: (f: Filter) => void };

/** What each choice shows, and what it says without a car. "Check valuation" is a part of the cars in progress. */
const STATUS_TEXT = {
  progress: { sub: "Cars you’ve sent for cover that are still in progress.",
    empty: "No valuations in progress. Cars you have finished with are in Valuation History." },
  done: { sub: "Cars you’ve sent for cover with a deal done.", empty: "No recent deals done. Older ones are in Valuation History." },
  nodeal: { sub: "Cars you’ve sent for cover that ended with no deal.", empty: "No recent cars without a deal. Older ones are in Valuation History." },
};
const statusOfFilter = (f: Filter) => (f === "done" || f === "nodeal" ? f : "progress");

function LoadError({ board }: { board: Board }) {
  return <View style={s.loadError}>
    <Text style={s.errorText} accessibilityLiveRegion="polite">
      {board.hasData ? "Couldn’t refresh valuations." : "Couldn’t load your valuations."}
    </Text>
    <Btn small kind="graphite" label="Retry" onPress={board.reload} testID="subs-retry" />
  </View>;
}

function SubmissionsEmpty({ board, f, clear }: { board: Board; f: Filter; clear: () => void }) {
  if (board.loading) return <Empty text="Loading your valuations…" />;
  if (!board.hasData) return null;
  if (!board.q.trim()) {
    if (!(board.facets?.all ?? board.cards.length)) return <Empty text="No valuations yet." />;
    if (!(board.facets?.[statusOfFilter(f)] ?? 0)) return <Empty text={STATUS_TEXT[statusOfFilter(f)].empty} />;
  }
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
  const vehicleLayout = useVehicleLayout("submissions");
  const open = (c: Card) => router.push(`/vehicle/${c.id}` as never);
  const edit = (c: Card) => router.push(`/submit?resubmit_from=${encodeURIComponent(c.id)}` as never);
  // Edit loads the car into Submit and saves it as a new version, cancelling its covers once confirmed (#1117).
  // Only on a computer: never in the installed app (native or the home-screen web app), even on a wide screen (owner, 18 Dec 2026, #1344).
  const editAction = (c: Card) => editable(c) && !(nativeApp() || isStandalone())
    ? <EditAction label={`Edit ${c.title}`} onPress={() => edit(c)} testID={`subs-edit-${c.id}`} /> : null;
  // One arrangement at every width: these fit a 1280 laptop, and a wider window only spreads them.
  const columns: Col<Card>[] = [
    { key: "car", label: "Vehicle", flex: 3, minWidth: 236, sortValue: c => c.title, render: c => (
      <CoverVehicle target="submissions" photo={c.photo} car={c.raw} plate={c.raw.license_number} compact>
        {c.needsCheck ? <SubmissionAttention /> : null}
      </CoverVehicle>
    ) },
    { key: "submitted", label: "Submitted", minWidth: 86, align: "center", sortValue: c => sortDate(c.raw.created_at ?? c.raw.submitted_at),
      render: c => submittedTime(c.raw.created_at ?? c.raw.submitted_at) },
    { key: "source", label: "Source", minWidth: 80, align: "center", sortValue: c => c.source,
      render: c => c.source ? <ValueSourceBadge plain values={c.values} testID="subs-source" /> : "—" },
    { key: "covers", label: "Covers", tip: COVERS_TIP, minWidth: 80, flex: 0.85, align: "center", sortValue: c => c.covers, render: c => <Text style={row.amount}>{c.covers}</Text> },
    { key: "top", label: "Highest cover", minWidth: 106, flex: 1.15, align: "right", sortValue: c => c.topValue, render: c => <Text style={row.amount}>{c.top}</Text> },
    { key: "feed", label: "Open for covers", tip: FEED_TIP, minWidth: 134, flex: 1.2, align: "center", sortValue: c => c.feedAt, render: c => <FeedStatus car={c} now={now} /> },
    { key: "open", label: "", width: 144, render: c => (
      <View style={s.actions}>
        {editAction(c)}
        <View style={s.action}><OpenLabel testID={`subs-open-${c.id}`} /></View>
      </View>
    ) },
  ];
  const identifiers = vehicleIdentityColumns<Card>(c => c.raw);
  const sortColumns = [...columns, ...identifiers];
  const grid = vehicleLayout.layout === "grid";
  const rows = cards;
  const sortBy = (key: string) => setSort(previous => nextTableSort(previous, key));
  const empty = <SubmissionsEmpty board={board} f={f} clear={() => { setQ(""); setF(DEFAULT_FILTER); }} />;
  return (
    <Page fit testID="subs-page">
      <PageControls gap={16}>
        <PageHead title="My Valuations" sub={STATUS_TEXT[statusOfFilter(f)].sub}
          right={<>
            <Btn kind="primary" small icon="plus" label="Get cover" onPress={() => router.push(newCar())} testID="subs-new" />
          </>} />
        <ListToolbar flexibleSearch search={<ListSearch value={q} onChangeText={setQ}
          placeholder={VEHICLE_SEARCH_PLACEHOLDER} accessibilityLabel={VEHICLE_SEARCH_PLACEHOLDER} testID="subs-search" />}
          filters={<>
            <Filters board={board} f={f} setF={setF} />
            <VehicleBlockSort columns={sortColumns} sort={sort} onChange={next => { if (next) setSort(next); }} testID="subs-sort" />
          </>}>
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
              plateAside={c.source ? <ValueSourceBadge values={c.values} testID="subs-source" /> : null}
              aside={editAction(c)} onPress={() => open(c)} testID={`subs-block-${c.id}`}>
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
  const named = (o: (typeof FILTERS)[number]) => (hasData ? `${o.label} · ${n[o.key]}` : o.label);
  return (
    <View style={s.filters}>
      <View style={s.filterControls}>
        <View style={desk ? null : { width: "100%" }}>
          <SelectBox name="Valuation status" label={named(FILTERS[0])} value={statusOfFilter(f) === DEFAULT_FILTER ? null : f}
            options={FILTERS.slice(1).map(o => ({ value: o.key, label: named(o) }))} onChange={v => setF((v as Filter | null) ?? DEFAULT_FILTER)}
            style={desk ? { minWidth: 150 } : { width: "100%", height: 45, fontSize: 16 }} testID="subs-status" />
        </View>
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
          footer={<>Highest cover <Text style={row.amount}>{c.top}</Text>{` · ${c.covers} cover${c.covers === 1 ? "" : "s"}`}</>}
          onPress={() => router.push(`/vehicle/${c.id}` as never)} testID={`subs-row-${c.id}`}>
          {c.needsCheck ? <SubmissionAttention /> : null}
        </VehicleListCard>
      )}
      empty={board.loading ? <PendingValuation /> : <SubmissionsEmpty board={board} f={f} clear={() => { setQ(""); setF(DEFAULT_FILTER); }} />}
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
  phoneHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 },
  loadError: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8,
    padding: 10, borderWidth: 1, borderColor: C.mist, borderRadius: radius.nav, backgroundColor: C.head },
  errorText: { ...TYPE.textMd, color: C.amber, flex: 1, minWidth: 0 },
  actions: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 8, alignSelf: "stretch" },
  action: { width: 62 },
});
