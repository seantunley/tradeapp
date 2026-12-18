/** Desktop Give cover. Rows expand in place, blocks share the filters and order. */
import React, { useState } from "react";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";

import { carValues, valueSource } from "@/src/features/vehicle/tuAnswer";
import { ValueSourceBadge } from "../DesktopValuation";
import { km, rand, VEHICLE_SEARCH_PLACEHOLDER } from "../format";
import { body, heading, TYPE } from "../fonts";
import { CoverDeadline, CoverStatus, CoverVehicle, OpenLabel, coverList as row, localClock } from "../CoverList";
import { ListSearch } from "../ListToolbar";
import { Page, PageControls, PageHead } from "../Page";
import { Sheet } from "../Sheet";
import { DTable, type Col } from "../Table";
import { FEED_TIP, RETAIL_TIP, TRADE_TIP } from "../keyTerms";
import { C } from "../tokens";
import { useNow } from "../useNow";
import { Btn, Callout, Chip, Chips, Empty, Tag, TabsBar, Toggle } from "../ui";
import { useVehicleLayout, VehicleBlock, VehicleBlocks, VehicleBlockStats, VehicleLayoutSwitch } from "../VehicleBlocks";
import { conditionLabel } from "../vehicle/model";
import { BAND_LABELS, BODY_TYPES, giveVehicleIdentity, NO_FILTERS, REPORT_FILTERS, sortGive, timeLeft, type GiveCar, type GiveSortKey } from "./filters";
import { TrustReportBadge } from "./TrustReportBadge";
import { FeedDeadlinesSheet } from "./FeedDeadlinesSheet";
import { CoverPicture } from "./CoverPicture";
import { ListStatus } from "./ListStatus";
import { carTitle } from "./OpenCar";
import { SaveSearch } from "./SavedSearches";
import { SelectBox } from "./SelectBox";
import { TABS, type GiveScreenProps } from "./shared";
import { rowTag } from "./view";
import { Recommendation } from "./Recommendation";
import { autoName, type Saved } from "./useSaved";

const sorts: Record<GiveSortKey, string> = {
  left: "Cover deadline", car: "Vehicle", status: "Your status", trade: "Trade reference", retail: "Retail", ref: "Reference",
  plate: "Plate", prov: "Province", km: "Mileage", source: "Source", covers: "Covers",
};

export function GiveDesktop({ g, flash, onFlashX, onPing, openId, onSelect, renderOpen }: Omit<GiveScreenProps, "open"> & {
  /** The car opened under its row; a click on its row shuts it. */
  openId: string | null; onSelect: (c: GiveCar) => void; renderOpen: (c: GiveCar) => React.ReactNode;
}) {
  const now = useNow();
  const compact = useWindowDimensions().width < 1360;
  const [sortOpen, setSortOpen] = useState(false);
  const [searches, setSearches] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [deadlines, setDeadlines] = useState(false);
  const vehicleLayout = useVehicleLayout("give");
  const rows = g.remote || g.forYou ? g.res : sortGive(g.res, g.sort, carTitle);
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
  const newN = g.remote ? g.freshTotal ?? "–" : g.f.newOnly ? g.res.length : g.fresh.length;
  const panelFilterCount = [g.f.prov, g.f.body, g.f.mil.length, g.f.reports, g.f.newOnly].filter(Boolean).length;
  const clearPanelFilters = () => g.set({ prov: null, body: null, mil: [], reports: null, newOnly: false });
  const columns: Col<GiveCar>[] = [
    { key: "car", label: "Vehicle", flex: 3.15, minWidth: compact ? 252 : 320, render: c => (
      <CoverPicture car={c}>{photo => <CoverVehicle target="cover_queue" car={c} photo={photo} compact={compact}>
        {g.savedCars.has(c.id) && !g.savedOnly ? <Tag label="Saved" tone="dim" /> : null}
        <Recommendation car={c} g={g} />
      </CoverVehicle>}</CoverPicture>
    ) },
    { key: "left", label: "Cover deadline", tip: FEED_TIP, minWidth: compact ? 92 : 108,
      render: c => <CoverDeadline until={c.open_until} ended={c.can_place_cover === false} now={now} clock /> },
    { key: "status", label: "Your status", minWidth: 96, flex: 1.23, render: c => {
      const tag = rowTag(c, g.savedOnly ? (c.declined_at ? "declined" : "waiting") : g.tab);
      return <View style={row.stack}>
        <CoverStatus {...(tag ?? (c.viewed_before ? { label: "Viewed before", tone: "dim" } : { label: "Cover needed", tone: "amber" }))} />
        {c.dealership_province ? <Text style={row.secondary}>{c.dealership_province}</Text> : null}
        {c.has_trust_report ? <Text style={[row.secondary, { color: C.green }]}>Trust Report</Text> : null}
      </View>;
    } },
    { key: "trade", label: "Trade reference", tip: TRADE_TIP, minWidth: compact ? 89 : 118, align: "right", render: c => {
      const values = carValues(c);
      const source = valueSource(values);
      return <View style={[row.stack, { alignItems: "flex-end" }]}>
        <Money v={values} what="trade" list />
        {source ? <Text style={row.secondary} testID="give-source">{source}</Text> : null}
      </View>;
    } },
    { key: "retail", label: "Retail", tip: RETAIL_TIP, minWidth: 86, align: "right", render: c => <Money v={carValues(c)} what="retail" list /> },
    { key: "expand", label: "", width: 82, render: c => <OpenLabel expanded={c.id === openId} /> },
  ];
  const label = g.savedOnly ? "Saved cars" : `${TABS.find(([k]) => k === g.tab)?.[1]} cars`;
  const sortLabel = g.sort.key === "left" ? g.sort.dir === 1 ? "Soonest first" : "Latest first" : `${sorts[g.sort.key]} ${g.sort.dir === 1 ? "↑" : "↓"}`;
  const empty = g.loading || (!g.hasData && g.error) ? null : (
    <Empty text={g.more ? "No matches in the cars loaded so far." : g.savedOnly && !g.savedN ? "No saved cars. Open a vehicle to save it for later." : g.savedOnly || g.counts[g.tab] ? "No cars match. Clear the search or choose another filter." : g.tab === "given" ? "No covers standing. Covers you give show here until the dealer declines them or the deal closes."
      : g.tab === "declined" ? "No declined cars. Cars you decline leave Waiting and show here." : "You're through the queue. New cars appear here as dealers submit them."}>
      {(g.savedOnly || g.counts[g.tab]) ? <Btn small label="Clear filters" onPress={g.clear} /> : null}
    </Empty>
  );
  return (
    <Page fit style={row.page}>
      <PageControls gap={14} testID="give-controls">
        <PageHead style={{ alignItems: "center" }} title={searches ? "Saved searches" : "Give cover"}
          sub={searches ? "Return to filters you use often." : `Vehicles from other dealers${g.updatedAt ? "   ·   Updated at " + localClock(g.updatedAt) : ""}`}
          right={searches ? undefined : <View style={s.tools}>
            {g.picks !== undefined && !g.savedOnly && g.tab === "waiting" ? (
              <Btn small kind="graphite" label="My picks" onPress={() => g.edit(true)} />
            ) : null}
            <Btn small kind="graphite" icon="refresh" label="Refresh" disabled={g.loading} onPress={g.reload} testID="give-refresh" />
            <Btn small kind="graphite" icon="clock" label="Cover deadlines" onPress={() => setDeadlines(true)} testID="open-feed-deadlines" />
          </View>} />
        {searches ? (
            <View style={s.tools}>
              <Btn small label="All vehicles" icon="back" onPress={() => setSearches(false)} style={s.button} />
              <SaveSearch g={g} onPing={onPing} showChips={false} />
            </View>
        ) : (
          <>
            <View style={s.tabs}>
              <TabsBar segmented label="Cover status" tabs={[
                { key: "waiting", label: `Waiting ${g.counts.waiting}` },
                { key: "given", label: `Given ${g.counts.given}` },
                { key: "saved", label: `Saved ${g.hasData ? g.savedLabel ?? g.savedN : "–"}` },
                ...(g.tab === "declined" ? [{ key: "declined", label: `Declined ${g.counts.declined}` }] : []),
              ]} value={g.savedOnly ? "saved" : g.tab}
                onChange={key => {
                  g.setSavedOnly(key === "saved");
                  if (key !== "saved") g.setTab(key as typeof g.tab);
                  else g.set({ newOnly: false });
                }} testID="give-tab" />
              <View style={s.tools}>
                <Btn small kind="graphite" icon="bookmark" label="Saved searches" onPress={() => setSearches(true)} testID="give-searches" />
                <SaveSearch g={g} onPing={onPing} showChips={false} />
              </View>
            </View>
            <View style={s.tools}>
              <View style={{ flex: 1, minWidth: 150 }}>
                <ListSearch fluid value={g.f.q} onChangeText={q => g.set({ q })} placeholder={VEHICLE_SEARCH_PLACEHOLDER} testID="give-search" />
              </View>
              {g.on ? <Btn small kind="link" label={`Clear all · ${g.on}`} onPress={g.clear} testID="give-clear" /> : null}
              <Btn small kind="graphite" icon="filter" label={panelFilterCount ? `Filters (${panelFilterCount})` : "Filters"}
                expanded={filterOpen} onPress={() => setFilterOpen(true)} testID="give-filters" />
              <Btn small kind="graphite" icon={g.sort.dir === 1 ? "downArrow" : "up"} label={g.forYou ? "For you" : sortLabel}
                expanded={sortOpen} onPress={() => setSortOpen(true)} testID="give-sort" />
              <VehicleLayoutSwitch layout={vehicleLayout.layout} onChange={vehicleLayout.change} />
            </View>
            {flash ? (
              <Callout tone="ok" testID="give-flash">
                <View style={s.flash}><Text style={[TYPE.textSm, { color: C.white, flex: 1 }]}>{flash}</Text><Btn kind="link" label="Dismiss" onPress={onFlashX} /></View>
              </Callout>
            ) : null}
            <ListStatus g={g} headerRefresh />
          </>
        )}
      </PageControls>
      {searches ? (
        <DTable label="Saved searches" testID="saved-searches-table" columns={savedColumns} rows={g.saved.rows} rowKey={search => search.id} onOpen={showSearch}
          empty={<Empty text="No saved searches. Set filters in Give cover and save your search." />} />
      ) : vehicleLayout.layout === "grid" ? (
            <VehicleBlocks label={label} rows={rows} rowKey={c => c.id} empty={empty} testID="give-blocks"
              openId={openId} renderOpen={renderOpen} renderBlock={c => {
                const tag = rowTag(c, g.savedOnly ? (c.declined_at ? "declined" : "waiting") : g.tab);
                const values = carValues(c);
                const expanded = c.id === openId;
                const countdown = timeLeft(c, now);
                const mileage = c.mileage == null ? null : km(c.mileage);
                const description = [c.reference, c.dealership_province, mileage, c.body_type, conditionLabel(c)].filter(Boolean).join(" · ");
                return (
                  <CoverPicture car={c}>{photo => <VehicleBlock photo={photo} vehicle={giveVehicleIdentity(c)} fallback={c.reference} description={description} plate={c.license_number}
                    photoBadge={c.has_trust_report === true ? <TrustReportBadge /> : null}
                    titleBadge={<Tag label={countdown} tone={countdown.endsWith(" left") ? "amber" : "dim"} />}
                    plateAside={valueSource(values) ? <ValueSourceBadge values={values} testID="give-source" /> : null}
                    action={expanded ? "Hide details" : "View details"} expanded={expanded}
                    onPress={() => onSelect(c)} testID={`give-block-${c.id}`}>
                    <Recommendation car={c} g={g} />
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
                  </VehicleBlock>}</CoverPicture>
                );
              }} />
          ) : (
            <DTable vehicleRows label={label} columns={columns}
              rows={rows} rowKey={c => c.id} onOpen={onSelect}
              sort={g.forYou ? undefined : g.sort} onSort={k => g.sortBy(k as GiveSortKey)}
              expand={c => c.id === openId ? renderOpen(c) : null} empty={empty} testID="give-table" />
      )}
      <Sheet open={sortOpen} onClose={() => setSortOpen(false)} title="Sort vehicles" testID="give-sort-options">
        <View style={s.tools}>
          {g.personalised ? <Chip label="For you" on={g.forYou} onPress={() => { g.restoreOrder(); setSortOpen(false); }} /> : null}
          {(Object.keys(sorts) as GiveSortKey[]).map(key => <Chip key={key} label={sorts[key]} on={!g.forYou && g.sort.key === key}
            onPress={() => { if (g.forYou || g.sort.key !== key) g.sortBy(key); }} testID={`give-sort-${key}`} />)}
        </View>
        <View style={s.tools}>
          {!g.forYou && ([1, -1] as const).map(dir => <Btn key={dir} small kind={dir === g.sort.dir ? "primary" : "graphite"}
            label={g.sort.key === "left" ? (dir === 1 ? "Soonest first" : "Latest first") : (dir === 1 ? "Ascending" : "Descending")}
            onPress={() => { if (dir !== g.sort.dir) g.sortBy(g.sort.key); setSortOpen(false); }} />)}
        </View>
      </Sheet>
      <Sheet open={filterOpen} onClose={() => setFilterOpen(false)} title="Vehicle filters" icon="filter" testID="give-filter-panel"
        actions={<>
          <Btn small kind="graphite" label="Clear filters" disabled={!panelFilterCount} onPress={clearPanelFilters} testID="give-clear-panel" />
          <Btn small kind="primary" label="Done" onPress={() => setFilterOpen(false)} />
        </>}>
        <View style={s.tools}>
          <Chip label={`New since your last visit · ${newN}`} on={g.f.newOnly} onPress={() => g.set({ newOnly: !g.f.newOnly })} testID="give-new" />
          {(g.counts.declined !== "–" && g.counts.declined !== 0) ? <Chip label={`Previously declined · ${g.counts.declined}`} on={!g.savedOnly && g.tab === "declined"}
            onPress={() => { g.setSavedOnly(false); g.setTab(g.tab === "declined" ? "waiting" : "declined"); }} testID="give-declined" /> : null}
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

function Money({ v, what, list }: { list?: boolean; v: ReturnType<typeof carValues>; what: "trade" | "retail" }) {
  const n = v[what];
  return (
    <Text style={list ? row.amount : s.figure} accessibilityLabel={v.estimate && n != null ? `Estimated ${what} ${rand(n)}` : undefined}>
      {rand(n)}
    </Text>
  );
}

const s = StyleSheet.create({
  tabs: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 10 },
  tools: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10 },
  blockBadges: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 },
  controlText: { ...body(600), color: C.paper, fontSize: 12, lineHeight: 16 },
  button: { borderRadius: 7 },
  figure: { ...heading(600), fontSize: 22, lineHeight: 28, color: C.white },
  flash: { flexDirection: "row", alignItems: "center", gap: 10 },
});
