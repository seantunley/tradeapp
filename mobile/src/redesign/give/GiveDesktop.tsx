/**
 * Give cover, desktop (Car Feed #478, app.js giveDesk, desktop.css `.give-desk`): Waiting · Given · Declined tabs, All
 * cars / New since your last visit, search, the province, body type and mileage-for-its-age filters, saved searches,
 * and the cars as a trading table (Car, Province, Mileage, Trade value, Retail value, Covers, Leaves feed in), sorted
 * by pressing a column head as the prototype's (`gsort`; leaving the feed soonest first). A row
 * opens in place under itself, with the photos, the facts and the cover form (#615); the page fills the window.
 * Narrower tables fold the province into the car's line and leave room for a smaller photo.
 */
import React, { useState } from "react";
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import House from "lucide-react-native/icons/house";
import Star from "lucide-react-native/icons/star";

import { carValues, estimateLine, valueSource } from "@/src/features/vehicle/tuAnswer";
import { TransUnionWordmark } from "../DesktopValuation";
import { km, rand, VEHICLE_SEARCH_PLACEHOLDER } from "../format";
import { body, heading, TYPE } from "../fonts";
import { EstimateBadge } from "../InfoTip";
import { ListSearch, ListToolbar } from "../ListToolbar";
import { NavIcon } from "../NavIcon";
import { Page, PageControls, PageHead } from "../Page";
import { Sheet } from "../Sheet";
import { DTable, type Col } from "../Table";
import { C, LAYOUT } from "../tokens";
import { useNow } from "../useNow";
import { Btn, Callout, Chip, Chips, Empty, Plate, Tag, TabsBar, Toggle } from "../ui";
import { useVehicleLayout, VehicleBlock, VehicleBlocks, VehicleBlockStats, VehicleLayoutSwitch } from "../VehicleBlocks";
import { vehicleIdentityColumns } from "../VehicleIdentityColumns";
import { VEHICLE_PREVIEW_COMPACT_AT, VehicleRowPreview } from "../VehicleRowPreview";
import { conditionLabel } from "../vehicle/model";
import { BAND_LABELS, BODY_TYPES, NO_FILTERS, REPORT_FILTERS, sortGive, timeLeft, type GiveCar, type GiveSortKey } from "./filters";
import { TrustReportBadge } from "./TrustReportBadge";
import { FeedDeadlinesSheet } from "./FeedDeadlinesSheet";
import { ListStatus } from "./ListStatus";
import { carTitle } from "./OpenCar";
import { SaveSearch } from "./SavedSearches";
import { SelectBox } from "./SelectBox";
import { TABS, type GiveScreenProps } from "./shared";
import { rowTag } from "./view";
import { DEALER_SIDEBAR_WIDTH } from "../DealerSidebar";
import { autoName, type Saved } from "./useSaved";

/**
 * Keep the province in the car's line at narrower widths and give the name the remaining space.
 */
export function tableFit(window: number, sidebar = 0) {
  const width = Math.min(window, 1600) - sidebar - 2 * LAYOUT.gutterDesk;
  const narrow = width < 1000;
  const compact = window < VEHICLE_PREVIEW_COMPACT_AT;
  return {
    compact, summary: window < 1800, province: !narrow,
    km: compact ? 76 : narrow ? 90 : 92, money: compact ? 82 : narrow ? 100 : 104,
    covers: compact ? 46 : 52,
  };
}

function FeedFilter({ label, on, onPress, icon, testID }: {
  label: string; on: boolean; onPress: () => void; icon: React.ReactNode; testID?: string;
}) {
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ selected: on }} aria-pressed={on}
      onPress={onPress} testID={testID} style={({ hovered }: any) => [s.filter, hovered && s.filterHover, on && s.filterOn]}>
      {icon}
      <Text style={[s.controlText, on && { color: C.green }]}>{label}</Text>
    </Pressable>
  );
}

export function GiveDesktop({ g, flash, onFlashX, onPing, openId, onSelect, renderOpen }: Omit<GiveScreenProps, "open"> & {
  /** The car opened under its row; a click on its row shuts it. */
  openId: string | null; onSelect: (c: GiveCar) => void; renderOpen: (c: GiveCar) => React.ReactNode;
}) {
  const now = useNow();
  const fit = tableFit(useWindowDimensions().width, DEALER_SIDEBAR_WIDTH);
  const [searches, setSearches] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [deadlines, setDeadlines] = useState(false);
  const vehicleLayout = useVehicleLayout("give");
  const rows = sortGive(g.res, g.sort, carTitle);
  const showSearch = (search: Saved) => {
    g.setAll({ ...NO_FILTERS, ...search.filters, newOnly: false });
    g.setTab("waiting");
    g.setSavedOnly(false);
    setSearches(false);
  };
  const savedColumns: Col<Saved>[] = [
    { key: "name", label: "Search", sortValue: search => search.name, render: search => search.name },
    { key: "filters", label: "Filters", flex: 1.5, sortValue: search => autoName({ ...NO_FILTERS, ...search.filters }), render: search => autoName({ ...NO_FILTERS, ...search.filters }) },
    { key: "alerts", label: "Alerts", width: 78, sortValue: search => search.alerts, render: search => (
      <Toggle value={search.alerts} onChange={() => g.saved.toggle(search)} label={`Alerts for ${search.name}`} />
    ) },
    { key: "run", label: "Action", width: 108, align: "right", render: search => (
      <Btn small label="Run search" onPress={() => showSearch(search)} />
    ) },
  ];
  const newN = g.f.newOnly ? g.res.length : g.fresh.length;
  const panelFilterCount = [g.f.prov, g.f.body, g.f.mil.length, g.f.reports].filter(Boolean).length;
  const clearPanelFilters = () => g.set({ prov: null, body: null, mil: [], reports: null });
  const all = !g.f.newOnly && !g.savedOnly;
  const columns: Col<GiveCar>[] = [
    { key: "car", label: "Car", flex: 2.5, minWidth: fit.compact ? 136 : 308, render: (c) => {
      const tag = rowTag(c, g.tab);
      return (
        <VehicleRowPreview photo={c.thumbnail} title={carTitle(c)} compact={fit.compact}
          description={[c.body_type, conditionLabel(c), !fit.province && c.dealership_province].filter(Boolean).join(" · ")}>
          {fit.summary ? <View style={s.compactIdentity}>
            {c.reference || c.mileage != null ? <Text style={s.controlText}>{[c.reference, c.mileage != null ? km(c.mileage) : null].filter(Boolean).join(" · ")}</Text> : null}
            {c.license_number ? <Plate text={c.license_number} small /> : null}
          </View> : null}
          {!fit.summary && tag ? <Tag large label={tag.label} tone={tag.tone} /> : null}
          {g.savedCars.has(c.id) ? <Tag label="Saved" tone="dim" /> : null}
        </VehicleRowPreview>
      );
    } },
    { key: "report", label: "", width: 46, align: "center",
      render: c => c.has_trust_report === true ? <TrustReportBadge small /> : null },
    ...vehicleIdentityColumns<GiveCar>(car => car, { mileageWidth: fit.km, referenceWidth: 112 }),
    { key: "prov", label: "Province", width: 118, render: (c) => c.dealership_province || "—" },
    { key: "trade", label: "Trade value", width: fit.money, align: "right", render: (c) => <Money v={carValues(c)} what="trade" /> },
    { key: "retail", label: "Retail value", width: fit.money, align: "right", render: (c) => <Money v={carValues(c)} what="retail" /> },
    { key: "source", label: "Source", width: 96, align: "center", render: c => valuationSource(carValues(c)) },
    { key: "covers", label: "Covers", width: fit.covers, align: "right", render: (c) => (
      <View style={{ alignItems: "flex-end" }}>
        <Text style={s.figure}>{c.open_cover_count ?? "—"}</Text>
        {c.my_cover && c.my_cover.status !== "declined" ? <Text style={[TYPE.textSm, { color: C.green, textAlign: "right" }]}>incl. yours</Text> : null}
      </View>
    ) },
    { key: "left", label: "Feed deadline", width: 112, align: "right", render: (c) => {
      const deadline = timeLeft(c, now);
      const running = deadline.endsWith(" left");
      return <Text style={running ? [s.figure, /^\d+(h|m) left$/.test(deadline) && s.soon] : s.controlText}>{deadline}</Text>;
    } },
    { key: "expand", label: "", width: fit.summary ? 58 : 18, render: c => (
      <View style={s.rowAction}>
        {fit.summary ? <Text style={s.controlText}>{c.id === openId ? "Close" : "Open"}</Text> : null}
        <NavIcon name={c.id === openId ? "chevUp" : "down"} size={16} color={C.paper} />
      </View>
    ) },
  ];
  const priority = ["car", "left", "status", "expand", "report", "trade", "retail", "source", "covers", "prov", "ref", "plate", "km"];
  const statusColumn: Col<GiveCar> = { key: "status", label: "Your cover", width: 122, render: c => {
    const tag = rowTag(c, g.tab);
    return <Text style={[s.controlText, tag?.tone === "green" && { color: C.green }]}>{tag?.label ?? "Waiting for your cover"}</Text>;
  } };
  const listColumns = fit.summary ? priority.filter(key => fit.province || key !== "prov")
    .flatMap(key => [statusColumn, ...columns].filter(column => column.key === key))
    : columns.filter(column => fit.province || column.key !== "prov");
  const label = `${TABS.find(([k]) => k === g.tab)?.[1]} cars`;
  const empty = g.loading ? null : (
    <Empty text={g.counts[g.tab] ? "No cars match. Clear the search or choose another filter." : g.tab === "given" ? "No covers standing. Covers you give show here until the dealer declines them or the deal closes."
      : g.tab === "declined" ? "No declined cars. Cars you decline leave Waiting and show here." : "You're through the queue. New cars appear here as dealers submit them."}>
      {g.counts[g.tab] ? <Btn small label="Clear filters" onPress={g.clear} /> : null}
    </Empty>
  );
  return (
    <Page fit style={s.page}>
      <PageControls gap={8} testID="give-controls">
        <PageHead title={searches ? "Saved searches" : "Give cover"}
          sub={searches ? "Return to filters you use often." : "Cars from other dealers. Other dealers never see your number."}
          right={searches ? undefined : <Btn small kind="graphite" icon="clock" iconColor={C.amber} label="Feed deadlines"
            onPress={() => setDeadlines(true)} testID="open-feed-deadlines" />} />
        {searches ? (
            <View style={s.tools}>
              <Btn small label="Live feed" icon="back" onPress={() => setSearches(false)} style={s.button} />
              <SaveSearch g={g} onPing={onPing} showChips={false} />
            </View>
        ) : (
          <>
            <View style={s.tabs}>
              <TabsBar segmented label="Cover status" tabs={TABS.map(([key, label]) => ({ key, label: `${label} · ${g.counts[key]}` }))} value={g.tab}
                onChange={key => g.setTab(key as typeof g.tab)} testID="give-tab" />
              <View role="group" accessibilityLabel="Give cover views" style={s.tools}>
                <FeedFilter label={`All cars · ${g.counts[g.tab]}`} on={all} icon={<House size={14} color={all ? C.green : C.paper} aria-hidden />}
                  onPress={() => { g.setSavedOnly(false); g.set({ newOnly: false }); }} testID="give-all" />
                <FeedFilter label={`New since your last visit · ${newN}`} on={g.f.newOnly} icon={<View style={s.dot} />}
                  onPress={() => { g.setSavedOnly(false); g.set({ newOnly: !g.f.newOnly }); }} testID="give-new" />
                <FeedFilter label={`Saved · ${g.savedN}`} on={g.savedOnly} icon={<Star size={14} color={g.savedOnly ? C.green : C.paper} aria-hidden />}
                  onPress={() => { g.set({ newOnly: false }); g.setSavedOnly(true); }} testID="give-saved" />
              </View>
            </View>
            <ListToolbar search={<ListSearch value={g.f.q} onChangeText={q => g.set({ q })} placeholder={VEHICLE_SEARCH_PLACEHOLDER} testID="give-search" />}
              filters={<>
                <SaveSearch g={g} onPing={onPing} showChips={false} />
                <Btn small kind="link" label="Saved searches" onPress={() => setSearches(true)} testID="give-searches" textStyle={s.linkText} />
                {g.on ? <Btn small kind="link" label={`Clear all · ${g.on}`} onPress={g.clear} testID="give-clear" textStyle={s.linkText} /> : null}
                {vehicleLayout.layout === "grid" ? (
                  <View style={s.tools} role="group" accessibilityLabel="Sort vehicle blocks">
                    <SelectBox label="Sort by" value={g.sort.key} options={columns.filter(col => col.label).map(col => ({ value: col.key, label: col.label }))}
                      onChange={key => { if (key) g.sortBy(key as GiveSortKey); }} testID="give-block-sort" />
                    <Btn small icon={g.sort.dir === 1 ? "up" : "downArrow"} label={g.sort.dir === 1 ? "Ascending" : "Descending"}
                      onPress={() => g.sortBy(g.sort.key)} style={s.button} testID="give-block-sort-direction" />
                  </View>
                ) : null}
              </>}>
              <Btn small kind="graphite" icon="filter" label={panelFilterCount ? `Filters (${panelFilterCount})` : "Filters"}
                expanded={filterOpen} onPress={() => setFilterOpen(true)} testID="give-filters" />
              <VehicleLayoutSwitch layout={vehicleLayout.layout} onChange={vehicleLayout.change} />
            </ListToolbar>
            {flash ? (
              <Callout tone="ok" testID="give-flash">
                <View style={s.flash}><Text style={[TYPE.textSm, { color: C.white, flex: 1 }]}>{flash}</Text><Btn kind="link" label="Dismiss" onPress={onFlashX} /></View>
              </Callout>
            ) : null}
            <ListStatus g={g} />
          </>
        )}
      </PageControls>
      {searches ? (
        <DTable label="Saved searches" testID="saved-searches-table" columns={savedColumns} rows={g.saved.rows} rowKey={search => search.id} onOpen={showSearch}
          empty={<Empty text="No saved searches. Set filters in the live feed and save your search." />} />
      ) : vehicleLayout.layout === "grid" ? (
            <VehicleBlocks label={label} rows={rows} rowKey={c => c.id} empty={empty} testID="give-blocks"
              openId={openId} renderOpen={renderOpen} renderBlock={c => {
                const tag = rowTag(c, g.tab);
                const values = carValues(c);
                const expanded = c.id === openId;
                const countdown = timeLeft(c, now);
                const mileage = c.mileage == null ? null : km(c.mileage);
                const description = [c.reference, c.dealership_province, mileage, c.body_type, conditionLabel(c)].filter(Boolean).join(" · ");
                return (
                  <VehicleBlock photo={c.thumbnail} title={carTitle(c)} description={description} plate={c.license_number}
                    photoBadge={c.has_trust_report === true ? <TrustReportBadge /> : null}
                    titleBadge={<Tag label={countdown} tone={countdown.endsWith(" left") ? "amber" : "dim"} />}
                    plateAside={valuationSource(values, null)}
                    action={expanded ? "Hide details" : "View details"} expanded={expanded}
                    onPress={() => onSelect(c)} testID={`give-block-${c.id}`}>
                    {tag || g.savedCars.has(c.id) ? (
                      <View style={s.blockBadges}>
                        {tag ? <Tag label={tag.label} tone={tag.tone} /> : null}
                        {g.savedCars.has(c.id) ? <Tag label="Saved" tone="dim" /> : null}
                      </View>
                    ) : null}
                    <VehicleBlockStats items={[
                      { label: "Trade value", value: <Money v={values} what="trade" /> },
                      { label: "Retail value", value: <Money v={values} what="retail" /> },
                      { label: "Covers", value: c.open_cover_count ?? "—" },
                    ]} />
                  </VehicleBlock>
                );
              }} />
          ) : (
            <DTable spacious label={label} columns={listColumns}
              rows={rows} rowKey={c => c.id} onOpen={onSelect}
              sort={g.sort} onSort={k => g.sortBy(k as GiveSortKey)}
              expand={c => c.id === openId ? renderOpen(c) : null} empty={empty} testID="give-table" />
      )}
      <Sheet open={filterOpen} onClose={() => setFilterOpen(false)} title="Vehicle filters" icon="filter" testID="give-filter-panel"
        actions={<>
          <Btn small kind="graphite" label="Clear filters" disabled={!panelFilterCount} onPress={clearPanelFilters} testID="give-clear-panel" />
          <Btn small kind="primary" label="Done" onPress={() => setFilterOpen(false)} />
        </>}>
        <View style={s.tools}>
          <SelectBox label="All provinces" value={g.f.prov} options={[...new Set([...g.provinces, ...(g.f.prov ? [g.f.prov] : [])])].map(p => ({ value: p, label: p }))}
            onChange={prov => g.set({ prov })} testID="give-prov" />
          <SelectBox label="Any body type" value={g.f.body} options={BODY_TYPES.map(body => ({ value: body, label: body }))}
            onChange={body => g.set({ body })} testID="give-body" />
          <SelectBox label="All reports" value={g.f.reports} options={REPORT_FILTERS}
            onChange={value => g.set({ reports: REPORT_FILTERS.find(option => option.value === value)?.value ?? null })} testID="give-reports" />
        </View>
        <View role="group" accessibilityLabel="Mileage for its age" style={{ gap: 8 }}>
          <Text style={s.controlText}>Mileage for its age</Text>
          <Chips>
            <Chip label="Any mileage" on={!g.f.mil.length} onPress={() => g.set({ mil: [] })} testID="give-band-any" />
            {BAND_LABELS.map((label, index) => <Chip key={label} label={label} on={g.f.mil.includes(index)}
              onPress={() => g.toggleIn("mil", index)} testID={`give-band-${index}`} />)}
          </Chips>
        </View>
      </Sheet>
      <FeedDeadlinesSheet open={deadlines} onClose={() => setDeadlines(false)} now={now} />
    </Page>
  );
}

function valuationSource(values: ReturnType<typeof carValues>, missing: string | null = "—") {
  const source = valueSource(values);
  if (!source) return missing;
  const description = source === "TransUnion"
    ? "The trade and retail figures shown come from TransUnion."
    : estimateLine(values.answered);
  return (
    <View accessible accessibilityLabel={`${source}. ${description}`} tabIndex={0} {...({ dataSet: { tooltip: description } } as object)}
      testID={source === "TransUnion" ? "give-source-transunion" : "give-source-estimate"}>
      {source === "TransUnion" ? <TransUnionWordmark small /> : <EstimateBadge compact />}
    </View>
  );
}

function Money({ v, what }: { v: ReturnType<typeof carValues>; what: "trade" | "retail" }) {
  const n = v[what];
  return (
    <Text style={s.figure} accessibilityLabel={v.estimate && n != null ? `Estimated ${what} ${rand(n)}` : undefined}>
      {rand(n)}
    </Text>
  );
}

const s = StyleSheet.create({
  page: { gap: 10 },
  tabs: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 10, borderBottomWidth: 1, borderBottomColor: C.mist, paddingBottom: 4 },
  tools: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10 },
  blockBadges: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 },
  filter: { flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 10, minHeight: 31, borderWidth: 1, borderColor: C.fog, borderRadius: 8, backgroundColor: C.ink },
  filterHover: { backgroundColor: C.slate },
  filterOn: { borderColor: C.green, backgroundColor: C.greenTint },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: C.green },
  controlText: { ...body(600), color: C.paper, fontSize: 12, lineHeight: 16 },
  compactIdentity: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 5 },
  rowAction: { flexDirection: "row", alignItems: "center", gap: 4 },
  soon: { color: C.amber },
  button: { borderRadius: 7 },
  linkText: { fontSize: 12, color: C.paper },
  figure: { ...heading(600), fontSize: 22, lineHeight: 28, color: C.white },
  flash: { flexDirection: "row", alignItems: "center", gap: 10 },
});
