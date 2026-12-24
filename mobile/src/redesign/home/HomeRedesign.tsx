import React, { useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { MeasuredImage } from "@/src/components/MeasuredImage";
import { useScreenPerformance } from "@/src/utils/useScreenPerformance";
import { useLocalSearchParams, useRouter } from "expo-router";

import { body, TYPE } from "../fonts";
import { km, plateMatches, rand } from "../format";
import { SelectBox } from "../give/SelectBox";
import { Hatch } from "../Hatch";
import { NavIcon } from "../NavIcon";
import { warmDealerRoute } from "../nav";
import { ListPhoto, listPicture, RowPhoto, type ListPicture, type PhotoCar } from "../ListPhoto";
import { ListSearch, ListToolbar } from "../ListToolbar";
import { Page, PageControls } from "../Page";
import { ScrollRegion } from "../ScrollRegion";
import { Sheet } from "../Sheet";
import { SubmissionAttention } from "../SubmissionAttention";
import { DTable, nextTableSort, sortDate, sortTableRows, type Col, type TableSort } from "../Table";
import { phone as p } from "../Phone";
import { PhoneFilters } from "../PhoneFilters";
import { C, HOME, LAYOUT, radius, useDesk } from "../tokens";
import { Btn, Callout, Chip, Chips, Empty, Panel, Plate, Tag, TextLink } from "../ui";
import { titleOf } from "../vehicle/model";
import { coverRange, coversLine, feedState, inFilter, left, sinceList, TODO_FILTERS, worklistStatus, type Todo, type TodoFilter } from "./model";
import { useNow } from "../useNow";
import { CHECK_SUBMISSION, needsSubmissionCheck } from "../carStatus";
import { DEALER_SIDEBAR_WIDTH } from "../DealerSidebar";
import { useVehicleLayout, VehicleLayoutSwitch } from "../VehicleBlocks";
import { CoverDeadline, CoverStatus, CoverVehicle, OpenLabel, VehicleListCard, coverList } from "../CoverList";
import { vehicleIdentityColumns } from "../VehicleIdentityColumns";
import { VehicleListName } from "../VehicleListName";
import { HomeInsights, HomeOverview, HomeStats } from "./HomeOverview";
import { DealerDashboard } from "./DealerDashboard";
import { NO_AGENT, useHome, type Home } from "./useHome";
import { AccountHold } from "../billing/Billing";

export { NO_AGENT, dealershipLabel } from "./useHome";

const sand = { ...TYPE.textSm, color: C.sand };

/** `.th` / `.dthumb`: the car's photo, slate while there is none. */
function Thumb({ uri, w, h, r }: { uri?: string | null; w: number; h: number; r: number }) {
  return (
    <View style={{ width: w, height: h, borderRadius: r, backgroundColor: C.slate, overflow: "hidden" }}>
      {uri ? <MeasuredImage target="home" source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="cover" accessibilityIgnoresInvertColors aria-hidden /> : null}
    </View>
  );
}

/** The sub line under the dealership's name shows covers to review and covers to give. */
function SubLine({ h }: { h: Home }) {
  return (
    <Text style={[TYPE.textMd, { color: C.sand }]} testID="home-sub">
      <Text style={{ color: h.calls ? C.green : C.sand }}>{h.reviewLine}</Text>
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
        {/* Plain words, as the dashboard says it: never the raw error text (#407). */}
        <Text style={[sand, { flex: 1, color: C.white }]}>{h.data ? "Couldn’t refresh Home. Showing earlier data." : "Couldn’t load Home."}</Text>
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
    <>
      <View style={s.newBanner} testID="home-new">
        <Text style={s.newCount}>{n}</Text>
        <Text style={s.newLabel}>{`new cover${n > 1 ? "s" : ""} on ${groups.length} car${groups.length > 1 ? "s" : ""}`}</Text>
        <TextLink label="Review covers →" onPress={() => router.push("/since" as never)} testID="home-since" size={14} style={s.link} />
      </View>
      {h.unreadLine ? <Text style={sand} testID="home-unread">{h.unreadLine}</Text> : null}
    </>
  );
}

type HomeFilter = "all" | "ready" | "progress" | "give" | "expiring" | "check";
const HOME_FILTERS: { id: HomeFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "ready", label: "Review covers" },
  { id: "progress", label: "In Progress" },
  { id: "give", label: "Give cover" },
  { id: "expiring", label: "Expiring soon" },
  { id: "check", label: CHECK_SUBMISSION },
];
const CARD_PAGE = 18;

function matches(filter: HomeFilter, row: Todo, now: number) {
  switch (filter) {
    case "all": return true;
    case "ready": return row.k === "call";
    case "progress": return row.k === "call" || row.k === "mine";
    case "give": return row.k === "give";
    case "expiring": return inFilter("today", row, now);
    case "check": return row.k === "mine" && needsSubmissionCheck(row.s);
  }
}

const homeActions = {
  call: { label: "Choose a cover", id: "choose" },
  give: { label: "Give cover", id: "give" },
  given: { label: "View cover", id: "view" },
  mine: { label: "View Vehicle", id: "open" },
};
const homeVehiclePath = (row: Todo) => row.k === "give" || row.k === "given" ? `/cover/${row.id}` : `/vehicle/${row.id}`;
const homeRowKey = (row: Todo) => `${row.k}-${row.id}`;

function HomeAction({ row, onPress }: { row: Todo; onPress: () => void }) {
  const { label, id } = homeActions[row.k];
  return <Btn small kind={row.k === "call" ? "primary" : "graphite"} label={label} onPress={onPress}
    accessibilityLabel={`${label}: ${titleOf(row.s)}`} testID={`home-${id}-${row.id}`}
    style={s.worklistButton} textStyle={s.worklistButtonText} />;
}

const GIVE_PHOTOS = "/api/cover/thumbnails";

/** The dealer's own car asks for its photo as in every list of their cars, another dealer's as in Give cover. */
function RowPicture({ row, children }: { row: Todo; children: (photo: ListPicture) => React.ReactNode }) {
  const own = row.k === "call" || row.k === "mine";
  const photo = useMemo(() => listPicture(own ? row.s : { ...row.s, photo_path: GIVE_PHOTOS }), [own, row.s]);
  return <>{children(photo)}</>;
}

function HomeCard({ row, h, now, width, onPress }: { row: Todo; h: Home; now: number; width: number; onPress: () => void }) {
  const state = feedState(row, now);
  const covers = row.s.open_cover_count ?? row.s.cover_count ?? 0;
  const note = row.k === "call" ? <><Text style={s.coverCount}>{covers} cover{covers === 1 ? "" : "s"}</Text>{"  ·  "}{coverRange(row.s, h.data?.covers[row.id], h.data?.detailsPending)}{row.isNew ? "  ·  New covers" : ""}</>
    : row.k === "mine" ? coversLine(row.s) : null;
  const badge = worklistStatus(row);
  return (
    <View style={[s.desktopCard, { width }]} testID={`home-card-${row.id}`}>
      <View style={s.desktopPhoto} testID={`home-photo-${row.id}`}>
        <RowPicture row={row}>{photo => <ListPhoto photo={photo}>
          {uri => uri ? <MeasuredImage target="home" source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="cover" accessibilityIgnoresInvertColors aria-hidden /> : <Hatch />}
        </ListPhoto>}</RowPicture>
        <View style={s.photoTags}>
          {state === "in" || state === "out" ? (
            <View style={s.timeBadge}><NavIcon name="clock" size={13} color={C.amber} />
              <Text style={s.timeText}>{state === "in" ? left(row.at, now) : "Covers closed"}</Text></View>
          ) : null}
          <Text style={[s.photoStatus, badge.tone === "amber" && s.givePhotoStatus, badge.tone === "green" && s.placedPhotoStatus,
            (row.k === "call" || row.k === "mine") && badge.tone === "green" && s.readyPhotoStatus]}>{badge.label}</Text>
        </View>
      </View>
      <View style={s.desktopCardBody}>
        <View accessibilityRole="header"><VehicleListName vehicle={row.s} fallback={row.s.reference ?? undefined} small /></View>
        <View style={s.plateRow}>
          <Text style={[s.cardMeta, s.cardMetaGrow]}>{[row.s.reference, row.s.mileage != null ? km(row.s.mileage).replace(/ /g, "\u00a0") : null,
            row.k === "give" || row.k === "given" ? row.s.dealership_province : null].filter(Boolean).join("  ·  ")}</Text>
          {row.s.license_number ? <Plate small text={row.s.license_number} style={s.cardPlate} /> : null}
        </View>
        {note ? <Text style={s.cardMeta}>{note}</Text> : null}
        {row.k === "mine" && needsSubmissionCheck(row.s) ? <SubmissionAttention /> : null}
        <View style={s.desktopCardFooter}><HomeAction row={row} onPress={onPress} /></View>
      </View>
    </View>
  );
}

function Desktop({ h, back }: { h: Home; back: () => void }) {
  const router = useRouter();
  const { width, height } = useWindowDimensions();
  const now = useNow();
  const [filter, setFilter] = useState<HomeFilter>("all");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(CARD_PAGE);
  const [gridWidth, setGridWidth] = useState(0);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [overviewOpen, setOverviewOpen] = useState(false);
  const [sort, setSort] = useState<TableSort>({ key: "priority", dir: 1 });
  const layout = useVehicleLayout("home", "grid");
  const chooseFilter = (next: HomeFilter) => { setFilter(next); setLimit(CARD_PAGE); };
  const open = (row: Todo) => router.push(homeVehiclePath(row) as never);
  const beside = width >= 1200 && height >= 560;
  const overviewWidth = Math.min(428, Math.max(298, Math.round((width - DEALER_SIDEBAR_WIDTH - 50) * 0.32)));
  const q = query.trim().toLowerCase();
  const matching = h.items.filter(row => matches(filter, row, now)
    && (!q || [titleOf(row.s), row.s.reference, row.s.vin].join(" ").toLowerCase().includes(q) || plateMatches(row.s.license_number, q)));
  const sortBy = (key: string) => { setSort(previous => nextTableSort(previous, key)); setLimit(CARD_PAGE); };
  const compact = width < 1360;
  const identifiers = vehicleIdentityColumns<Todo>(row => row.s);
  const columns: Col<Todo>[] = [
    { key: "car", label: "Vehicle", flex: 3, minWidth: compact ? 245 : 300, sortValue: row => titleOf(row.s), render: row => (
      <RowPicture row={row}>{photo => <CoverVehicle target="home" photo={photo} car={row.s} plate={compact && sort.key !== "plate" ? null : row.s.license_number} compact={compact}>
        {row.k === "mine" && needsSubmissionCheck(row.s) ? <SubmissionAttention /> : null}
      </CoverVehicle>}</RowPicture>
    ) },
    { key: "status", label: "Status", align: "center", minWidth: 106, sortValue: row => worklistStatus(row).label, render: row => <CoverStatus {...worklistStatus(row)} /> },
    { key: "feed", label: "Covers close", minWidth: 98, sortValue: row => row.at,
      render: row => <CoverDeadline until={row.at} now={now} ended={feedState(row, now) === "out"} /> },
    { key: "open", label: "", width: compact ? 124 : 144, render: row => (
      <OpenLabel label={homeActions[row.k].label} testID={`home-${homeActions[row.k].id}-${row.id}`} />
    ) },
  ];
  // The default order keeps covers the owner declined at the top of the feed.
  const shown = sort.key === "priority" ? matching : sortTableRows(matching,
    sort.key === "newest" ? row => sortDate(row.s.created_at) : [...columns, ...identifiers].find(c => c.key === sort.key)?.sortValue, sort.dir);
  const available = gridWidth || width - DEALER_SIDEBAR_WIDTH - 50 - (beside ? overviewWidth + 12 : 0) - 24;
  const perRow = available >= 645 ? 3 : available >= 420 ? 2 : 1;
  const cardWidth = Math.floor((available - 10 * (perRow - 1)) / perRow);
  const filters = HOME_FILTERS.filter(item => item.id !== "give" || h.agent).map(item => ({
    ...item, count: h.items.filter(row => matches(item.id, row, now)).length,
  }));
  const empty = <Empty text={h.items.length ? "No vehicles match these filters." : h.data ? "No open cars right now." : h.error ? "Couldn't load your cars." : "Checking for vehicles…"}>
    {h.items.length ? <TextLink label="Clear filters" size={14} onPress={() => { setQuery(""); chooseFilter("all"); }} /> : null}
  </Empty>;
  const overviewActions = {
    onReady: () => { chooseFilter("ready"); setOverviewOpen(false); },
    onExpiring: () => { chooseFilter("expiring"); setOverviewOpen(false); },
    onCheck: () => { chooseFilter("check"); setOverviewOpen(false); },
  };
  const showMore = shown.length > limit ? <Btn small label={`Show more · ${limit} of ${shown.length} vehicles`}
    onPress={() => setLimit(count => count + CARD_PAGE)} style={s.showMore} /> : null;

  return (
    <Page fit testID="home-page" style={s.desktopPage}>
      <PageControls gap={12} fraction={0.36} testID="home-controls">
        <View style={s.homeHeading}>
          <View style={s.homeHeadingCopy}>
            <Text accessibilityRole="header" style={s.homeTitle}>{h.dealership || "Home"}</Text>
            <SubLine h={h} />
          </View>
          <View style={s.headerActions}>
            <Btn small label="Back to Home" onPress={back} testID="worklist-back" />
            {!beside && h.data ? <Btn small label="Overview" onPress={() => setOverviewOpen(true)} testID="home-overview-open" /> : null}
            <Btn kind="primary" icon="plus" label="Get cover" onPress={() => router.push("/get-cover")} testID="home-get-cover" style={s.headerButton} />
          </View>
        </View>
        <LoadError h={h} />
        <AccountHold />
        <HomeStats h={h} />
      </PageControls>
      <View style={[s.dashboard, beside && s.dashboardBeside]}>
        <View style={s.worklist}>
          <PageControls gap={10} fraction={0.27} testID="home-worklist-controls">
            <NewBanner h={h} />
            <ListToolbar search={<ListSearch value={query} onChangeText={value => { setQuery(value); setLimit(CARD_PAGE); }}
              placeholder="Search vehicle, plate, reference or VIN" testID="home-search" />} filters={<>
              <Btn small icon="filter" label="Filter" onPress={() => setFiltersOpen(true)} style={s.toolButton} testID="home-filters" />
              <SelectBox label="Sort vehicles" value={sort.key === "feed" && sort.dir === -1 ? "latest" : sort.key}
                options={[{ value: "priority", label: "Soonest first" }, ...(sort.key === "feed" && sort.dir === 1 ? [{ value: "feed", label: "Covers closing" }] : []), { value: "latest", label: "Latest expiry first" },
                  { value: "newest", label: "Newest submitted" }, { value: "car", label: "Vehicle name" }, { value: "status", label: "Status" },
                  ...identifiers.map(({ key, label }) => ({ value: key, label }))]}
                onChange={key => { if (key) { setSort({ key: key === "latest" ? "feed" : key, dir: key === "latest" || key === "newest" ? -1 : 1 }); setLimit(CARD_PAGE); } }} testID="home-sort" />
              {identifiers.some(c => c.key === sort.key) ? <Btn small label={sort.dir === 1 ? "Ascending" : "Descending"}
                icon={sort.dir === 1 ? "up" : "downArrow"} onPress={() => sortBy(sort.key)} testID="home-sort-direction" /> : null}
            </>}>
              <VehicleLayoutSwitch layout={layout.layout} onChange={layout.change} accent={C.brandGreenMuted} />
            </ListToolbar>
          </PageControls>
          <Panel style={s.worklistPanel} testID="home-todo">
            <PageControls gap={8} fraction={0.25}>
              <View style={s.worklistHead}>
                <View style={s.worklistHeadingLeft}>
                  <Text accessibilityRole="header" style={s.worklistTitle}>Vehicle worklist</Text>
                  {h.data ? <Text style={s.cardMeta}>{shown.length} vehicle{shown.length === 1 ? "" : "s"}</Text> : null}
                </View>
                <TextLink label="View valuations →" size={13} style={s.link} onPress={() => router.push("/submissions")} />
              </View>
              <Chips>
                {filters.map(item => {
                  if ((item.id === "check" || item.id === "expiring") && !item.count && filter !== item.id) return null;
                  return <Chip key={item.id} label={h.data ? `${item.label} · ${item.count}` : item.label} on={filter === item.id} onPress={() => chooseFilter(item.id)}
                    testID={`home-f-${item.id === "ready" ? "call" : item.id}`} />;
                })}
              </Chips>
              <CutNote h={h} />
            </PageControls>
            {layout.layout === "grid" ? shown.length ? (
              <ScrollRegion style={s.worklistBody} contentContainerStyle={s.gridContent} testID="home-worklist-scroll" accessibilityLabel="Vehicle worklist">
                <View style={s.desktopGrid} onLayout={event => setGridWidth(event.nativeEvent.layout.width)}>
                  {shown.slice(0, limit).map(row => <HomeCard key={homeRowKey(row)} row={row} h={h} now={now} width={cardWidth} onPress={() => open(row)} />)}
                </View>
                {showMore}
              </ScrollRegion>
            ) : empty : (
              <DTable vehicleRows onOpen={open} label="Vehicle worklist" columns={columns} rows={shown.slice(0, limit)} rowKey={homeRowKey}
                sort={sort} onSort={sortBy} empty={empty} testID="home-table" />
            )}
            {layout.layout === "list" ? showMore : null}
          </Panel>
        </View>
        {beside ? (
          <View style={[s.overview, { width: overviewWidth }]} testID="home-overview">
            <HomeOverview h={h} now={now} {...overviewActions} showPipeline={height >= 800}
              onInsights={height < 840 ? () => setOverviewOpen(true) : undefined} />
          </View>
        ) : null}
      </View>
      <Sheet open={filtersOpen} onClose={() => setFiltersOpen(false)} title="Filter vehicles" width={480} testID="home-filter-dialog">
        <View style={s.filterOptions}>
          {filters.map(item => <Btn key={item.id} kind={item.id === filter ? "primary" : "ghost"} label={`${item.label} · ${item.count}`}
            onPress={() => { chooseFilter(item.id); setFiltersOpen(false); }} />)}
        </View>
      </Sheet>
      <Sheet open={overviewOpen} onClose={() => setOverviewOpen(false)} title={beside ? "Cover insights" : "Overview"} testID="home-overview-dialog">
        {beside ? <HomeInsights h={h} now={now} /> : <HomeOverview h={h} now={now} embedded {...overviewActions} onNavigate={() => setOverviewOpen(false)} />}
      </Sheet>
    </Page>
  );
}

// ---------------------------------------------------------------- phone

function Phone({ h, back }: { h: Home; back: () => void }) {
  const router = useRouter();
  const waiting = h.items.filter((t) => t.k === "give");
  const [limit, setLimit] = useState(CARD_PAGE);
  return (
    <Page testID="home-page" style={p.page} onEnd={() => setLimit(count => count < h.items.length ? count + CARD_PAGE : count)}>
      <View style={p.row}>
        <Text accessibilityRole="header" style={[p.title, p.grow]}>Worklist</Text>
        <Btn small kind="graphite" icon="back" label="Back to Home" onPress={back} testID="worklist-back" />
      </View>
      <View style={{ gap: 2 }}>
        {h.dealership ? <Text style={p.label}>{h.dealership}</Text> : null}
        <Text style={[p.small, h.calls ? { color: HOME.tiles.get.light } : null]} testID="home-sub">{h.reviewLine}</Text>
      </View>
      <LoadError h={h} />
      <AccountHold />
      <View>
        <Pressable onPress={() => router.push("/scan" as never)} accessibilityRole="button" testID="home-scan"
          style={({ pressed }) => [s.quick, s.scan, pressed && { opacity: 0.85 }]}>
          <NavIcon name="getCover" size={23} color={C.void} />
          <View style={p.grow}>
            <Text style={[p.label, { color: C.void }]}>Get cover</Text>
            <Text style={[p.meta, { color: C.void }]}>Scan the licence disc or upload a photo</Text>
          </View>
          <NavIcon name="chevron" size={18} color={C.void} />
        </Pressable>
        <Pressable onPress={() => router.push("/cover" as never)} disabled={!h.agent} accessibilityRole="button" testID="home-cover"
          accessibilityState={{ disabled: !h.agent }} style={({ pressed }) => [s.quick, pressed && { opacity: 0.85 }]}>
          {h.agent && waiting.length ? (
            <View style={{ flexDirection: "row" }}>
              {waiting.slice(0, 3).map((t, i) => <View key={t.id} style={[s.stk, i > 0 && { marginLeft: -14 }]}><RowPhoto car={t.s as PhotoCar} path={GIVE_PHOTOS}>{uri => <Thumb uri={uri} w={32} h={44} r={8} />}</RowPhoto></View>)}
            </View>
          ) : <NavIcon name="giveCover" size={23} color={HOME.tiles.get.light} />}
          <View style={p.grow}>
            <Text style={p.label}>Give cover</Text>
            <Text style={p.meta}>{!h.agent ? NO_AGENT : !h.data ? (h.error ? "Couldn't check" : "Checking…") : waiting.length ? `${waiting.length}${h.data.queueCut ? "+" : ""} car${waiting.length === 1 && !h.data.queueCut ? "" : "s"} waiting` : h.data.queueCut ? "More cars to check" : "Queue clear"}</Text>
          </View>
          {h.agent ? <NavIcon name="chevron" size={22} color={C.white} /> : null}
        </Pressable>
        {/* The disabled card is not a dead end: ask support for access (#408). */}
        {!h.agent ? <TextLink label="Contact support" size={14} onPress={() => router.push("/support" as never)} testID="home-no-agent-support" style={{ marginTop: 8 }} /> : null}
      </View>
      <PhoneCars h={h} limit={limit} />
    </Page>
  );
}

/** A list that reached its server limit may leave older rows out of the worklist. */
function CutNote({ h }: { h: Home }) {
  return <>
    {h.data?.mineCut ? <Text style={[sand, { marginBottom: 8 }]} testID="home-cut">Only your newest cars are listed here. Open My Valuations for the rest.</Text> : null}
    {h.data?.queueCut ? <Text style={[sand, { marginBottom: 8 }]}>More cars are waiting. Open Give cover to see the full queue.</Text> : null}
    {h.data?.standingCut ? <Text style={[sand, { marginBottom: 8 }]}>Only your newest placed covers are listed here. Open Give cover to see the Given list.</Text> : null}
  </>;
}

/** The phone's list (#676 review): the same filters and rows as desktop, one car per row, soonest out of the feed
 *  first; a row opens the car (yours) or Give cover (another dealer's). */
function PhoneCars({ h, limit }: { h: Home; limit: number }) {
  const router = useRouter();
  const [f, setF] = useState<TodoFilter>("all");
  const now = useNow();
  const filters = TODO_FILTERS.filter((x) => !x.agent || h.agent);
  const shown = h.items.filter((t) => inFilter(f, t, now));
  const sub = (t: Todo) => t.k === "call" ? `${coverRange(t.s, h.data?.covers[t.id], h.data?.detailsPending)} · ${coversLine(t.s)}`
    : t.k === "mine" ? coversLine(t.s)
    : t.k === "give" && t.declined != null ? `Declined ${rand(t.declined)} · give another price` : t.s.dealership_province;
  return (
    <View style={{ gap: 10 }}>
      <Text accessibilityRole="header" style={p.sub}>Your cars</Text>
      {h.unreadLine ? <Text style={[sand, { marginBottom: 12 }]} testID="home-unread">{h.unreadLine}</Text> : null}
      <PhoneFilters label="Filter your cars" choices={filters.map(x => ({
        label: x.key === "today" ? "Ends within 24h" : x.label,
        count: h.items.filter(t => inFilter(x.key, t, now)).length,
        selected: f === x.key, onPress: () => setF(x.key), testID: `home-pf-${x.key}`,
      }))} />
      <CutNote h={h} />
      {shown.length ? (
        <View style={coverList.cards}>
          {shown.slice(0, limit).map(t => (
            <RowPicture key={homeRowKey(t)} row={t}>{photo => <VehicleListCard target="home" car={t.s} photo={photo} plate={t.s.license_number}
              status={worklistStatus(t)} feed={<CoverDeadline showFeedLabel until={t.at} now={now} ended={feedState(t, now) === "out"} />}
              footer={sub(t)} action={homeActions[t.k].label} testID={`home-row-${t.id}`}
              onPress={() => router.push(homeVehiclePath(t) as never)}>
              {t.k === "mine" && needsSubmissionCheck(t.s) ? <SubmissionAttention /> : null}
            </VehicleListCard>}</RowPicture>
          ))}
        </View>
      ) : (
        <Panel>
          <Text style={[TYPE.textMd, { color: C.sand }]}>{!h.data ? (h.error ? "Couldn't load your cars." : "Checking…") : h.items.length ? "Nothing matches this filter." : "No open cars right now. New cars and covers show here."}</Text>
          {h.data ? <Btn kind="link" label="See all valuations" onPress={() => router.push("/submissions" as never)} /> : null}
        </Panel>
      )}
    </View>
  );
}

export function HomeRedesign() {
  const { view } = useLocalSearchParams<{ view?: string }>();
  const worklist = view === "worklist";
  return <HomeView key={worklist ? "worklist" : "dashboard"} worklist={worklist} coversView={view === "covers"} />;
}

function HomeView({ worklist, coversView }: { worklist: boolean; coversView: boolean }) {
  const router = useRouter();
  const h = useHome(worklist);
  useScreenPerformance("home", !!h.data, !!h.error);
  // Load the route code only after a valuation is available to open.
  // Vehicle access, gallery grants and the audit trail still start on navigation.
  const hasValuation = worklist && h.items.some(row => row.k === "call" || row.k === "mine");
  useEffect(() => {
    if (hasValuation) warmDealerRoute("/vehicle/[id]");
  }, [hasValuation]);
  const desk = useDesk();
  // Bind a URL shortcut to the scope that opened it, even if the dealer changes while loading.
  const [coversScope, setCoversScope] = useState<string | null>(coversView ? h.scope : null);
  if (coversView !== (coversScope !== null)) setCoversScope(coversView ? h.scope : null);
  const showCovers = coversView && h.agent && coversScope === h.scope;
  useEffect(() => {
    if (coversView && !showCovers) router.setParams({ view: undefined });
  }, [coversView, showCovers, router]);
  if (!worklist) return <DealerDashboard key={h.scope} h={h} coversView={showCovers}
    worklist={() => router.push({ pathname: "/", params: { view: "worklist" } })} />;
  const Worklist = desk ? Desktop : Phone;
  return <Worklist h={h} back={() => router.replace("/")} />;
}


const s = StyleSheet.create({
  desktopPage: { paddingHorizontal: 25, paddingTop: 9, gap: 13 },
  homeHeading: { justifyContent: "space-between", alignItems: "center", flexDirection: "row", gap: 15 },
  homeHeadingCopy: { flex: 1, minWidth: 0, gap: 3 },
  headerActions: { flexDirection: "row", gap: 8, alignItems: "center" },
  homeTitle: { ...body(700), color: C.white, fontSize: 36, lineHeight: 41 },
  headerButton: { minHeight: 38, borderRadius: 9, paddingHorizontal: 13 },
  dashboard: { flex: 1, minHeight: 0, gap: 12 },
  dashboardBeside: { flexDirection: "row", alignItems: "stretch" },
  worklist: { flex: 1, gap: 10, minWidth: 0, minHeight: 0 },
  overview: { gap: 10, minHeight: 0 },
  toolButton: { minHeight: 36, borderRadius: 8, borderColor: C.fog },
  filterOptions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  worklistPanel: { flex: 1, minHeight: 0, paddingHorizontal: 10, paddingVertical: 8, gap: 8, borderRadius: 10, borderColor: "#3C4045" },
  worklistBody: { flex: 1, minHeight: 0 },
  gridContent: { gap: 8, paddingBottom: 4 },
  worklistHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  worklistTitle: { ...body(700), color: C.white, fontSize: 17, lineHeight: 24 },
  worklistHeadingLeft: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 12 },
  plateRow: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", columnGap: 6, rowGap: 3 },
  link: { ...body(600), color: C.brandGreen },
  newBanner: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", paddingVertical: 4, paddingHorizontal: 13, gap: 9,
    borderRadius: 8, borderWidth: 1, borderColor: "#2B584A", backgroundColor: "#14231F" },
  newCount: { ...body(700), color: C.brandGreen, fontSize: 27, lineHeight: 30 },
  newLabel: { ...body(700), color: C.white, fontSize: 16, flex: 1 },
  showMore: { alignSelf: "flex-start" },
  desktopGrid: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  desktopCard: { backgroundColor: "#101113", borderWidth: 1, borderColor: "#3C4045", borderRadius: 10, overflow: "hidden" },
  desktopPhoto: { aspectRatio: 2.52, backgroundColor: C.void, overflow: "hidden" },
  photoTags: { flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start", gap: 4, padding: 5 },
  timeBadge: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 6, paddingVertical: 2, borderRadius: radius.pill, backgroundColor: C.void },
  timeText: { ...body(700), color: C.amber, fontSize: 12, lineHeight: 16 },
  photoStatus: { ...body(700), color: C.white, fontSize: 11, lineHeight: 15, backgroundColor: C.slate, marginLeft: "auto", paddingHorizontal: 6, paddingVertical: 2, borderRadius: 5, overflow: "hidden" },
  readyPhotoStatus: { color: C.void, backgroundColor: C.brandGreenMuted },
  placedPhotoStatus: { color: C.void, backgroundColor: C.green },
  givePhotoStatus: { color: C.void, backgroundColor: C.amber },
  desktopCardBody: { flex: 1, minWidth: 0, paddingHorizontal: 9, paddingTop: 4, paddingBottom: 6, gap: 2 },
  desktopCardFooter: { marginTop: "auto", paddingTop: 4 },
  worklistButton: { alignSelf: "stretch", minHeight: 32, borderRadius: 6, paddingVertical: 4, paddingHorizontal: 9 },
  worklistButtonText: { fontSize: 13, lineHeight: 18, textAlign: "center" },
  coverCount: { ...body(700), color: C.white },
  cardMeta: { ...body(400), color: C.paper, fontSize: 12, lineHeight: 16 },
  cardMetaGrow: { flex: 1, minWidth: 0 },
  cardPlate: { marginLeft: "auto" },
  quick: { ...p.row, borderRadius: 13, backgroundColor: HOME.panel, borderWidth: 1, borderColor: HOME.edge, padding: 12 },
  scan: { ...p.primary, marginBottom: 8 },
  stk: { borderWidth: 2, borderColor: C.void, borderRadius: 10 },
});
