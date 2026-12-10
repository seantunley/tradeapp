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

import { carValues } from "@/src/features/vehicle/tuAnswer";
import { km, rand } from "../format";
import { body, heading, TYPE } from "../fonts";
import { NavIcon } from "../NavIcon";
import { Page, PageControls } from "../Page";
import { DTable, type Col } from "../Table";
import { C, LAYOUT } from "../tokens";
import { HeaderActions } from "../TopBar";
import { useNow } from "../useNow";
import { Btn, Callout, Empty, Field, Tag, TabsBar, Toggle } from "../ui";
import { useVehicleLayout, VehicleBlock, VehicleBlocks, VehicleBlockStats, VehicleLayoutSwitch } from "../VehicleBlocks";
import { VEHICLE_PREVIEW_COMPACT_AT, VehicleRowPreview } from "../VehicleRowPreview";
import { conditionLabel } from "../vehicle/model";
import { BAND_LABELS, BODY_TYPES, NO_FILTERS, sortGive, timeLeft, type GiveCar, type GiveSortKey } from "./filters";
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
    compact, province: !narrow,
    km: compact ? 76 : narrow ? 90 : 96, money: compact ? 82 : narrow ? 100 : 112,
    covers: compact ? 46 : narrow ? 54 : 64, left: compact ? 92 : narrow ? 106 : 126,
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
  const [searchFocused, setSearchFocused] = useState(false);
  const vehicleLayout = useVehicleLayout("give");
  const rows = sortGive(g.res, g.sort, carTitle);
  const changeLayout = (layout: typeof vehicleLayout.layout) => {
    if (layout === vehicleLayout.layout) return;
    const open = rows.find(car => car.id === openId);
    if (open) onSelect(open);
    vehicleLayout.change(layout);
  };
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
  const band = g.f.mil.length === 1 ? String(g.f.mil[0]) : null;
  const all = !g.f.newOnly && !g.savedOnly;
  const columns: Col<GiveCar>[] = [
    { key: "car", label: "Car", flex: 3, render: (c) => {
      const tag = rowTag(c, g.tab);
      return (
        <VehicleRowPreview photo={c.thumbnail} title={carTitle(c)} compact={fit.compact}
          description={[c.reference, c.body_type, conditionLabel(c), !fit.province && c.dealership_province, g.savedCars.has(c.id) && "saved"].filter(Boolean).join(" · ")}>
          {tag ? <Tag large label={tag.label} tone={tag.tone} /> : null}
        </VehicleRowPreview>
      );
    } },
    { key: "prov", label: "Province", flex: 1, render: (c) => c.dealership_province || "—" },
    { key: "km", label: "Mileage", width: fit.km, align: "right", render: (c) => km(c.mileage) },
    // an estimate (no TransUnion value, #704) is marked "est." in the cell
    { key: "trade", label: "Trade value", width: fit.money, align: "right", render: (c) => <Money v={carValues(c)} what="trade" /> },
    { key: "retail", label: "Retail value", width: fit.money, align: "right", render: (c) => <Money v={carValues(c)} what="retail" /> },
    { key: "covers", label: "Covers", width: fit.covers, align: "right", render: (c) => (
      <View style={{ alignItems: "flex-end" }}>
        <Text style={s.figure}>{c.open_cover_count ?? "—"}</Text>
        {c.my_cover && c.my_cover.status !== "declined" ? <Text style={[TYPE.textSm, { color: C.green, textAlign: "right" }]}>incl. yours</Text> : null}
      </View>
    ) },
    { key: "left", label: "Leaves feed in", width: fit.left, align: "right", render: (c) => {
      const left = timeLeft(c, now).replace(/ left$/, "");
      const soon = /^\d+h$/.test(left);
      return <Text style={[s.figure, { color: !left ? C.sand : soon ? C.amber : C.white }]}>{left || "Out of the feed"}</Text>;
    } },
    { key: "expand", label: "", width: 18, render: c => <NavIcon name={c.id === openId ? "chevUp" : "down"} size={18} color={C.paper} /> },
  ];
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
        <View style={s.header}>
          <View style={s.headerCopy}>
            <Text accessibilityRole="header" style={s.title}>{searches ? "Saved searches" : "Give cover"}</Text>
            <Text style={s.subtitle}>{searches ? "Return to filters you use often." : "Cars from other dealers. Other dealers never see your number."}</Text>
          </View>
          <View style={s.headerActions}>
            {!searches ? (
              <View style={s.search}>
                <View pointerEvents="none" style={s.searchIcon}><NavIcon name="search" size={15} color={C.sand} /></View>
                <Field value={g.f.q} onChangeText={q => g.set({ q })} placeholder="Search make, model, derivative or reference"
                  accessibilityLabel="Search make, model, derivative or reference" testID="give-search"
                  onFocus={() => setSearchFocused(true)} onBlur={() => setSearchFocused(false)} style={[s.searchField, searchFocused && s.searchFocus]} />
              </View>
            ) : null}
            <HeaderActions activity />
          </View>
        </View>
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
            </View>
            <View role="group" accessibilityLabel="Give cover views" style={s.tools}>
              <FeedFilter label={`All cars · ${g.counts[g.tab]}`} on={all} icon={<House size={14} color={all ? C.green : C.paper} aria-hidden />}
                onPress={() => { g.setSavedOnly(false); g.set({ newOnly: false }); }} testID="give-all" />
              <FeedFilter label={`New since your last visit · ${newN}`} on={g.f.newOnly} icon={<View style={s.dot} />}
                onPress={() => { g.setSavedOnly(false); g.set({ newOnly: !g.f.newOnly }); }} testID="give-new" />
              <FeedFilter label={`Saved · ${g.savedN}`} on={g.savedOnly} icon={<Star size={14} color={g.savedOnly ? C.green : C.paper} aria-hidden />}
                onPress={() => { g.set({ newOnly: false }); g.setSavedOnly(true); }} testID="give-saved" />
            </View>
            <View style={s.filterLine}>
              <View style={[s.tools, s.filterFields]}>
                <SelectBox label="All provinces" value={g.f.prov} options={g.provinces.map(p => ({ value: p, label: p }))} onChange={prov => g.set({ prov })} testID="give-prov" />
                <SelectBox label="Any body type" value={g.f.body} options={BODY_TYPES.map(b => ({ value: b, label: b }))} onChange={body => g.set({ body })} testID="give-body" />
                <SelectBox label="Any mileage for its age" value={band} options={BAND_LABELS.map((b, i) => ({ value: String(i), label: b }))}
                  onChange={v => g.set({ mil: v == null ? [] : [Number(v)] })} testID="give-band" />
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
              </View>
              <VehicleLayoutSwitch layout={vehicleLayout.layout} onChange={changeLayout} />
            </View>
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
                const mileage = c.mileage == null ? null : km(c.mileage);
                const description = [c.reference, c.dealership_province, mileage, c.body_type, conditionLabel(c)].filter(Boolean).join(" · ");
                return (
                  <VehicleBlock photo={c.thumbnail} title={carTitle(c)} description={description}
                    action={expanded ? "Hide details" : "View details"} expanded={expanded}
                    onPress={() => onSelect(c)} testID={`give-block-${c.id}`}>
                    {tag ? <Tag label={tag.label} tone={tag.tone} /> : g.savedCars.has(c.id) ? <Tag label="Saved" tone="dim" /> : null}
                    <VehicleBlockStats items={[
                      { label: "Trade value", value: <Money v={values} what="trade" /> },
                      { label: "Retail value", value: <Money v={values} what="retail" /> },
                      { label: c.my_cover && c.my_cover.status !== "declined" ? "Covers · incl. yours" : "Covers", value: c.open_cover_count ?? "—" },
                      { label: "Leaves feed in", value: timeLeft(c, now).replace(/ left$/, "") || "Out of the feed" },
                    ]} />
                  </VehicleBlock>
                );
              }} />
          ) : (
            <DTable spacious label={label} columns={fit.province ? columns : columns.filter(c => c.key !== "prov")}
              rows={rows} rowKey={c => c.id} onOpen={onSelect}
              sort={g.sort} onSort={k => g.sortBy(k as GiveSortKey)}
              expand={c => c.id === openId ? renderOpen(c) : null} empty={empty} testID="give-table" />
      )}
    </Page>
  );
}

/** A trade or retail cell: TransUnion's figure, or the estimate marked "est." in amber (#704). */
function Money({ v, what }: { v: ReturnType<typeof carValues>; what: "trade" | "retail" }) {
  const n = v[what];
  return (
    <Text style={s.figure} accessibilityLabel={v.estimate && n != null ? `Estimated ${what} ${rand(n)}` : undefined}>
      {rand(n)}{v.estimate && n != null ? <Text style={[TYPE.textXs, { color: C.amber }]}> est.</Text> : null}
    </Text>
  );
}

const s = StyleSheet.create({
  page: { gap: 10 },
  header: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 12, marginBottom: 4 },
  headerCopy: { flex: 1, minWidth: 0 },
  headerActions: { flexDirection: "row", alignItems: "center", gap: 12 },
  title: { ...body(700), color: C.white, fontSize: 28, lineHeight: 32, letterSpacing: -0.7 },
  subtitle: { ...TYPE.textSm, color: C.paper },
  tabs: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 10, borderBottomWidth: 1, borderBottomColor: C.mist, paddingBottom: 4 },
  tools: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10 },
  filterLine: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  filterFields: { flex: 1, minWidth: 0 },
  filter: { flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 10, minHeight: 31, borderWidth: 1, borderColor: C.fog, borderRadius: 8, backgroundColor: C.ink },
  filterHover: { backgroundColor: C.slate },
  filterOn: { borderColor: C.green, backgroundColor: C.greenTint },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: C.green },
  controlText: { ...body(600), color: C.paper, fontSize: 12, lineHeight: 16 },
  button: { borderRadius: 7 },
  linkText: { fontSize: 12, color: C.paper },
  search: { width: 324, justifyContent: "center" },
  searchIcon: { position: "absolute", zIndex: 1, left: 10 },
  searchField: { borderRadius: 10, minHeight: 36, paddingVertical: 4, paddingLeft: 32, fontSize: 14 },
  searchFocus: { outlineStyle: "solid", outlineColor: C.green, outlineWidth: 2, outlineOffset: 1 },
  figure: { ...heading(600), fontSize: 22, lineHeight: 28, color: C.white },
  flash: { flexDirection: "row", alignItems: "center", gap: 10 },
});
