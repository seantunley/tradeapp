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
import { WorkspaceGrid, type ViewMode } from "../WorkspaceControls";
import { Page, PageHead } from "../Page";
import { DTable, type Col } from "../Table";
import { C, LAYOUT } from "../tokens";
import { useNow } from "../useNow";
import { Btn, Callout, Chip, Chips, Empty, Field, Tag, TabsBar } from "../ui";
import { conditionLabel } from "../vehicle/model";
import { BAND_LABELS, BODY_TYPES, sortGive, timeLeft, type GiveCar, type GiveSortKey } from "./filters";
import { ListStatus } from "./ListStatus";
import { carTitle } from "./OpenCar";
import { SaveSearch } from "./SavedSearches";
import { SelectBox } from "./SelectBox";
import { TABS, type GiveScreenProps } from "./shared";
import { rowTag } from "./view";

const sand = [TYPE.textSm, { color: C.sand }];

/**
 * The columns for a table this wide (the page's 1600 column less its gutters). Wide: the prototype's seven. Under 1100:
 * no Province column (the province joins the car's line) and slimmer figures. Under 940: no photo either, so the car
 * keeps room for its name at 960 wide and at browser zoom.
 */
export function tableFit(window: number) {
  const width = Math.min(window, 1600) - 2 * LAYOUT.gutterDesk;
  const narrow = width < 1100;
  return { photo: width >= 940, province: !narrow, km: narrow ? 90 : 110, money: narrow ? 96 : 110, covers: narrow ? 64 : 90, left: narrow ? 96 : 120 };
}

export function GiveDesktop({ g, flash, onFlashX, onPing, openId, onSelect, renderOpen }: Omit<GiveScreenProps, "open"> & {
  /** The car opened under its row; a click on its row shuts it. */
  openId: string | null; onSelect: (c: GiveCar) => void; renderOpen: (c: GiveCar) => React.ReactNode;
}) {
  const now = useNow();
  const { width } = useWindowDimensions();
  const fit = tableFit(width >= 1440 ? width - 204 : width);
  const [mode, setMode] = useState<ViewMode>("list");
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
    <Page fit={mode === "list"}>
      <PageHead title="Give cover" sub="Cars from other dealers. Other dealers never see your number." />
      <TabsBar label="Give cover lists" tabs={TABS.map(([k, l]) => ({ key: k, label: `${l} · ${g.counts[k]}` }))} value={g.tab}
        onChange={(k) => g.setTab(k as never)} testID="give-tab" />
      <View style={s.tools}>
        <View role="group" aria-label="Filter">
          <Chips>
            <Chip label={`All cars · ${g.counts[g.tab]}`} on={!g.f.newOnly} onPress={() => g.set({ newOnly: false })} testID="give-all" />
            <Chip label={`New since your last visit · ${newN}`} on={g.f.newOnly} onPress={() => g.set({ newOnly: true })} testID="give-new" />
            <Chip label={`Saved · ${g.savedN}`} on={g.savedOnly} onPress={() => g.setSavedOnly(!g.savedOnly)} testID="give-saved" />
          </Chips>
        </View>
        <Field value={g.f.q} onChangeText={(q) => g.set({ q })} placeholder="Search make, model, derivative or reference"
          accessibilityLabel="Search make, model, derivative or reference" testID="give-search" style={{ flex: 1, minWidth: 220, minHeight: 36 }} />
        <Btn small label="Grid" on={mode === "grid"} onPress={() => setMode("grid")} testID="give-grid" />
        <Btn small label="List" on={mode === "list"} onPress={() => setMode("list")} testID="give-list" />
      </View>
      <View style={s.tools}>
        <SelectBox label="All provinces" value={g.f.prov} options={g.provinces.map((p) => ({ value: p, label: p }))} onChange={(prov) => g.set({ prov })} testID="give-prov" />
        <SelectBox label="Any body type" value={g.f.body} options={BODY_TYPES.map((b) => ({ value: b, label: b }))} onChange={(body) => g.set({ body })} testID="give-body" />
        <SelectBox label="Any mileage for its age" value={band} options={BAND_LABELS.map((b, i) => ({ value: String(i), label: b }))}
          onChange={(v) => g.set({ mil: v == null ? [] : [Number(v)] })} testID="give-band" />
        {g.on ? <Btn kind="link" label={`Clear all · ${g.on}`} onPress={g.clear} testID="give-clear" /> : null}
        <SaveSearch g={g} onPing={onPing} />
      </View>
      {flash ? (
        <Callout tone="ok" testID="give-flash">
          <View style={s.flash}><Text style={[TYPE.textSm, { color: C.white, flex: 1 }]}>{flash}</Text><Btn kind="link" label="Dismiss" onPress={onFlashX} /></View>
        </Callout>
      ) : null}
      <ListStatus g={g} />
      {mode === "grid" ? <WorkspaceGrid rows={sortGive(g.res, g.sort, carTitle)} columns={columns.filter((c): c is Col<GiveCar> => !!c)} rowKey={c => c.id} photo={c => c.thumbnail} onOpen={c => { setMode("list"); if (c.id !== openId) onSelect(c); }} empty={empty} /> : <DTable label={`${TABS.find(([k]) => k === g.tab)?.[1]} cars`} columns={columns.filter((c): c is Col<GiveCar> => !!c)}
        rows={sortGive(g.res, g.sort, carTitle)} rowKey={(c) => c.id} onOpen={onSelect}
        sort={g.sort} onSort={(k) => g.sortBy(k as GiveSortKey)}
        expand={(c) => (c.id === openId ? renderOpen(c) : null)} empty={empty} testID="give-table" />}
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
