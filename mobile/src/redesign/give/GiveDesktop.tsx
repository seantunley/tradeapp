/**
 * Give cover, desktop (Car Feed #478, app.js giveDesk, desktop.css `.give-desk`): Waiting · Given · Declined tabs, All
 * cars / New since your last visit, search, the province, body type and mileage-for-its-age filters, saved searches,
 * and the cars as a trading table (Car, Province, Mileage, Trade value, Retail value, Covers, Leaves feed in), sorted
 * by pressing a column head as the prototype's (`gsort`; leaving the feed soonest first). A row
 * opens in place under itself, with the photos, the facts and the cover form (#615); the page fills the window.
 * Narrower tables (review #618) fold the province into the car's line and slim the figures, then drop the photo.
 */
import React, { useState } from "react";
import { Image, StyleSheet, Text, useWindowDimensions, View } from "react-native";

import { carValues } from "@/src/features/vehicle/tuAnswer";
import { km, rand } from "../format";
import { heading, TYPE } from "../fonts";
import { Hatch } from "../Hatch";
import { Page, PageHead } from "../Page";
import { DTable, type Col } from "../Table";
import { C, LAYOUT } from "../tokens";
import { useNow } from "../useNow";
import { Btn, Callout, Chip, Chips, Empty, Field, Tag, TabsBar, Toggle } from "../ui";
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

const sand = [TYPE.textSm, { color: C.sand }];

/**
 * The columns for a table this wide (the page's 1600 column less its gutters). Wide: the prototype's seven. Under 1100:
 * no Province column (the province joins the car's line) and slimmer figures. Under 940: no photo either, so the car
 * keeps room for its name at 960 wide and at browser zoom.
 */
export function tableFit(window: number, sidebar = 0) {
  const width = Math.min(window, 1600) - sidebar - 2 * LAYOUT.gutterDesk;
  const narrow = width < 1100;
  return { photo: width >= 940, province: !narrow, km: narrow ? 90 : 110, money: narrow ? 96 : 110, covers: narrow ? 64 : 90, left: narrow ? 96 : 120 };
}

export function GiveDesktop({ g, flash, onFlashX, onPing, openId, onSelect, renderOpen }: Omit<GiveScreenProps, "open"> & {
  /** The car opened under its row; a click on its row shuts it. */
  openId: string | null; onSelect: (c: GiveCar) => void; renderOpen: (c: GiveCar) => React.ReactNode;
}) {
  const now = useNow();
  const fit = tableFit(useWindowDimensions().width, DEALER_SIDEBAR_WIDTH);
  const [searches, setSearches] = useState(false);
  const [filters, setFilters] = useState(false);
  const showSearch = (search: Saved) => {
    g.setAll({ ...NO_FILTERS, ...search.filters, newOnly: false });
    g.setTab("waiting");
    g.setSavedOnly(false);
    setSearches(false);
  };
  const savedColumns: Col<Saved>[] = [
    { key: "name", label: "Search", render: search => search.name },
    { key: "filters", label: "Filters", flex: 1.5, render: search => autoName({ ...NO_FILTERS, ...search.filters }) },
    { key: "alerts", label: "Alerts", width: 78, render: search => (
      <Toggle value={search.alerts} onChange={() => g.saved.toggle(search)} label={`Alerts for ${search.name}`} />
    ) },
    { key: "run", label: "Action", width: 108, align: "right", render: search => (
      <Btn small label="Run search" onPress={() => showSearch(search)} />
    ) },
  ];
  const newN = g.f.newOnly ? g.res.length : g.fresh.length;
  const band = g.f.mil.length === 1 ? String(g.f.mil[0]) : null;
  const columns: (Col<GiveCar> | false)[] = [
    fit.photo && { key: "photo", label: "", width: 72, render: (c) => (
      <View style={s.thumb}>{c.thumbnail ? <Image source={{ uri: c.thumbnail }} style={StyleSheet.absoluteFill} resizeMode="cover" /> : <Hatch />}</View>
    ) },
    { key: "car", label: "Car", flex: 2.2, render: (c) => {
      const tag = rowTag(c, g.tab);
      return (
        <View style={{ minWidth: 0 }}>
          <Text style={[heading(600), { fontSize: 16, lineHeight: 18, marginBottom: 2, color: C.white }]}>{carTitle(c)}</Text>
          <Text style={sand}>{[c.reference, c.body_type, conditionLabel(c), !fit.province && c.dealership_province, g.savedCars.has(c.id) && "saved"].filter(Boolean).join(" · ")}</Text>
          {tag ? <Tag label={tag.label} tone={tag.tone} style={{ marginTop: 4 }} /> : null}
        </View>
      );
    } },
    fit.province && { key: "prov", label: "Province", flex: 1, render: (c) => c.dealership_province || "—" },
    { key: "km", label: "Mileage", width: fit.km, align: "right", render: (c) => km(c.mileage) },
    // an estimate (no TransUnion value, #704) is marked "est." in the cell
    { key: "trade", label: "Trade value", width: fit.money, align: "right", render: (c) => <Money v={carValues(c)} what="trade" style={fig} /> },
    { key: "retail", label: "Retail value", width: fit.money, align: "right", render: (c) => <Money v={carValues(c)} what="retail" style={fig} /> },
    { key: "covers", label: "Covers", width: fit.covers, align: "right", render: (c) => (
      <View style={{ alignItems: "flex-end" }}>
        <Text style={fig}>{c.open_cover_count ?? "—"}</Text>
        {c.my_cover && c.my_cover.status !== "declined" ? <Text style={[TYPE.textSm, { color: C.green }]}>incl. yours</Text> : null}
      </View>
    ) },
    { key: "left", label: "Leaves feed in", width: fit.left, align: "right", render: (c) => {
      const left = timeLeft(c, now).replace(/ left$/, "");
      const soon = /^\d+h$/.test(left);
      return <Text style={[TYPE.textSm, { color: !left ? C.sand : soon ? C.amber : C.white }]}>{left || "Out of the feed"}</Text>;
    } },
  ];
  const empty = g.loading ? null : (
    <Empty text={g.counts[g.tab] ? "No cars match. Clear the search or choose another filter." : g.tab === "given" ? "No covers standing. Covers you give show here until the dealer declines them or the deal closes."
      : g.tab === "declined" ? "No declined cars. Cars you decline leave Waiting and show here." : "You're through the queue. New cars appear here as dealers submit them."}>
      {g.counts[g.tab] ? <Btn small label="Clear filters" onPress={g.clear} /> : null}
    </Empty>
  );
  return (
    <Page fit>
      <PageHead title={searches ? "Saved searches" : "Give cover"}
        sub={searches ? "Return to filters you use often." : "Browse cars in the live feed and place your own cover."} />
      <View role="group" accessibilityLabel="Give cover views">
        <Chips>
          <Chip label="Live feed" on={!searches && !g.savedOnly} onPress={() => { setSearches(false); g.setSavedOnly(false); }} />
          <Chip label={`Saved · ${g.savedN}`} on={!searches && g.savedOnly}
            onPress={() => { setSearches(false); g.setSavedOnly(true); }} testID="give-saved" />
          <Chip label="Saved searches" on={searches} onPress={() => setSearches(true)} testID="give-searches" />
        </Chips>
      </View>
      {searches ? (
        <>
          <View style={s.tools}><SaveSearch g={g} onPing={onPing} showChips={false} /></View>
          <DTable label="Saved searches" columns={savedColumns} rows={g.saved.rows} rowKey={search => search.id} onOpen={showSearch}
            empty={<Empty text="No saved searches. Set filters in the live feed and save your search." />} />
        </>
      ) : (
        <>
          <View style={s.tools}>
            <View style={{ flex: 1, minWidth: 230 }}>
              <Field value={g.f.q} onChangeText={(q) => g.set({ q })} placeholder="Search make, model, derivative or reference"
                accessibilityLabel="Search make, model, derivative or reference" testID="give-search" style={{ minHeight: 36 }} />
            </View>
            <Btn small label={g.on ? `Filters · ${g.on}` : "Filters"} on={filters} onPress={() => setFilters(!filters)} testID="give-filters" />
            <SaveSearch g={g} onPing={onPing} showChips={false} />
          </View>
          {filters ? <View style={s.tools}>
            <SelectBox label="All provinces" value={g.f.prov} options={g.provinces.map(p => ({ value: p, label: p }))} onChange={prov => g.set({ prov })} testID="give-prov" />
            <SelectBox label="Any body type" value={g.f.body} options={BODY_TYPES.map(b => ({ value: b, label: b }))} onChange={body => g.set({ body })} testID="give-body" />
            <SelectBox label="Any mileage for its age" value={band} options={BAND_LABELS.map((b, i) => ({ value: String(i), label: b }))}
              onChange={v => g.set({ mil: v == null ? [] : [Number(v)] })} testID="give-band" />
            {g.on ? <Btn kind="link" label={`Clear all · ${g.on}`} onPress={g.clear} testID="give-clear" /> : null}
          </View> : null}
          <View style={s.tools}>
            <TabsBar tabs={TABS.map(([key, label]) => ({ key, label: `${label} · ${g.counts[key]}` }))} value={g.tab}
              onChange={key => g.setTab(key as typeof g.tab)} testID="give-tab" />
            <Chip label={`New since last visit · ${newN}`} on={g.f.newOnly} onPress={() => g.set({ newOnly: !g.f.newOnly })} testID="give-new" />
          </View>
          {flash ? (
            <Callout tone="ok" testID="give-flash">
              <View style={s.flash}><Text style={[TYPE.textSm, { color: C.white, flex: 1 }]}>{flash}</Text><Btn kind="link" label="Dismiss" onPress={onFlashX} /></View>
            </Callout>
          ) : null}
          <ListStatus g={g} />
          <DTable label={`${TABS.find(([k]) => k === g.tab)?.[1]} cars`} columns={columns.filter((c): c is Col<GiveCar> => !!c)}
            rows={sortGive(g.res, g.sort, carTitle)} rowKey={(c) => c.id} onOpen={onSelect}
            sort={g.sort} onSort={(k) => g.sortBy(k as GiveSortKey)}
            expand={(c) => (c.id === openId ? renderOpen(c) : null)} empty={empty} testID="give-table" />
        </>
      )}
    </Page>
  );
}

const fig = [heading(600), { fontSize: 18, lineHeight: 24, color: C.white, fontVariant: ["tabular-nums" as const] }];

/** A trade or retail cell: TransUnion's figure, or the estimate marked "est." in amber (#704). */
function Money({ v, what, style }: { v: ReturnType<typeof carValues>; what: "trade" | "retail"; style: any }) {
  const n = v[what];
  return (
    <Text style={style} accessibilityLabel={v.estimate && n != null ? `Estimated ${what} ${rand(n)}` : undefined}>
      {rand(n)}{v.estimate && n != null ? <Text style={[TYPE.textXs, { color: C.amber }]}> est.</Text> : null}
    </Text>
  );
}

const s = StyleSheet.create({
  tools: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10 },
  thumb: { width: 72, height: 48, borderRadius: 8, overflow: "hidden", backgroundColor: C.slate },
  flash: { flexDirection: "row", alignItems: "center", gap: 10 },
});
