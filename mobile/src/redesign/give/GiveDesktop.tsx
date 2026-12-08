/**
 * Give cover, desktop (Car Feed #478, app.js giveDesk, desktop.css `.give-desk`): Waiting · Given · Declined tabs, All
 * cars / New since your last visit, search, the province, body type and mileage-for-its-age filters, saved searches,
 * and the cars as a trading table. A row opens beside the table, with the cover form; the page fills the window.
 */
import React from "react";
import { Image, StyleSheet, Text, View } from "react-native";

import { km } from "../format";
import { heading, TYPE } from "../fonts";
import { Hatch } from "../Hatch";
import { Columns, Main, Page, PageHead, Rail } from "../Page";
import { DTable, type Col } from "../Table";
import { C } from "../tokens";
import { useNow } from "../useNow";
import { Btn, Callout, Chip, Chips, Empty, Field, Tag, TabsBar } from "../ui";
import { conditionLabel } from "../vehicle/model";
import { BAND_LABELS, bandOf, BODY_TYPES, fuelOf, timeLeft, transOf, type GiveCar } from "./filters";
import { ListStatus } from "./ListStatus";
import { carTitle } from "./OpenCar";
import { SaveSearch } from "./SavedSearches";
import { SelectBox } from "./SelectBox";
import { TABS, type GiveScreenProps } from "./shared";
import { rowTag } from "./view";

const sand = [TYPE.textSm, { color: C.sand }];

export function GiveDesktop({ g, flash, onFlashX, onPing, selId, onSelect, rail }: GiveScreenProps & {
  selId: string | null; onSelect: (c: GiveCar) => void; rail: React.ReactNode;
}) {
  const now = useNow();
  const newN = g.f.newOnly ? g.res.length : g.fresh.length;
  const band = g.f.mil.length === 1 ? String(g.f.mil[0]) : null;
  const columns: Col<GiveCar>[] = [
    { key: "photo", label: "", width: 72, render: (c) => (
      <View style={s.thumb}>{c.thumbnail ? <Image source={{ uri: c.thumbnail }} style={StyleSheet.absoluteFill} resizeMode="cover" /> : <Hatch />}</View>
    ) },
    { key: "car", label: "Car", flex: 2.2, render: (c) => {
      const tag = rowTag(c, g.tab);
      return (
        <View style={{ minWidth: 0 }}>
          <Text style={[heading(600), { fontSize: 16, lineHeight: 18, marginBottom: 2, color: C.white }]}>{carTitle(c)}</Text>
          <Text style={sand}>{[c.reference, c.body_type, conditionLabel(c)].filter(Boolean).join(" · ")}</Text>
          {tag ? <Tag label={tag.label} tone={tag.tone} style={{ marginTop: 4 }} /> : null}
        </View>
      );
    } },
    { key: "prov", label: "Province", flex: 1, render: (c) => c.dealership_province || "—" },
    { key: "km", label: "Mileage", width: 130, align: "right", render: (c) => (
      <View style={{ alignItems: "flex-end" }}>
        <Text style={[TYPE.textSm, { color: C.white }]}>{km(c.mileage)}</Text>
        <Text style={sand}>{`${BAND_LABELS[bandOf(c)]} for its age`}</Text>
      </View>
    ) },
    { key: "gear", label: "Gearbox · fuel", width: 150, align: "right", render: (c) => [transOf(c), fuelOf(c)].filter(Boolean).join(" · ") || "—" },
    { key: "left", label: "Leaves feed in", width: 120, align: "right", render: (c) => {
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
      <PageHead title="Give cover" sub="Cars from other dealers. Other dealers never see your number." />
      <TabsBar label="Give cover lists" tabs={TABS.map(([k, l]) => ({ key: k, label: `${l} · ${g.counts[k]}` }))} value={g.tab}
        onChange={(k) => g.setTab(k as never)} testID="give-tab" />
      <View style={s.tools}>
        <View role="group" aria-label="Filter">
          <Chips>
            <Chip label={`All cars · ${g.counts[g.tab]}`} on={!g.f.newOnly} onPress={() => g.set({ newOnly: false })} testID="give-all" />
            <Chip label={`New since your last visit · ${newN}`} on={g.f.newOnly} onPress={() => g.set({ newOnly: true })} testID="give-new" />
          </Chips>
        </View>
        <Field value={g.f.q} onChangeText={(q) => g.set({ q })} placeholder="Search make, model, derivative or reference"
          accessibilityLabel="Search make, model, derivative or reference" testID="give-search" style={{ width: 420, minHeight: 36 }} />
      </View>
      <View style={s.tools}>
        <SelectBox label="All provinces" value={g.f.prov} options={g.provinces.map((p) => ({ value: p, label: p }))} onChange={(prov) => g.set({ prov })} testID="give-prov" />
        <SelectBox label="Any body type" value={g.f.body} options={BODY_TYPES.map((b) => ({ value: b, label: b }))} onChange={(body) => g.set({ body })} testID="give-body" />
        <SelectBox label="Any mileage for its age" value={band} options={BAND_LABELS.map((b, i) => ({ value: String(i), label: b }))}
          onChange={(v) => g.set({ mil: v == null ? [] : [Number(v)] })} testID="give-band" />
        <SelectBox label="Newest first" value={g.sort === "km" ? "km" : null} options={[{ value: "km", label: "Lowest mileage first" }]}
          onChange={(v) => g.setSort(v === "km" ? "km" : "new")} testID="give-sort" />
        {g.on ? <Btn kind="link" label={`Clear all · ${g.on}`} onPress={g.clear} testID="give-clear" /> : null}
        <SaveSearch g={g} onPing={onPing} />
      </View>
      {flash ? (
        <Callout tone="ok" testID="give-flash">
          <View style={s.flash}><Text style={[TYPE.textSm, { color: C.white, flex: 1 }]}>{flash}</Text><Btn kind="link" label="Dismiss" onPress={onFlashX} /></View>
        </Callout>
      ) : null}
      <ListStatus g={g} />
      <Columns style={{ gap: 16 }}>
        <Main>
          <DTable label={`${TABS.find(([k]) => k === g.tab)?.[1]} cars`} columns={columns} rows={g.res} rowKey={(c) => c.id} onOpen={onSelect}
            empty={empty} testID="give-table" />
          {selId ? null : <Text style={sand}>{g.countLine}{g.res.length ? ". Open a car to give your cover: J and K move, Enter opens." : ""}</Text>}
        </Main>
        {rail ? <Rail width={440}>{rail}</Rail> : null}
      </Columns>
    </Page>
  );
}

const s = StyleSheet.create({
  tools: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10 },
  thumb: { width: 72, height: 48, borderRadius: 8, overflow: "hidden", backgroundColor: C.slate },
  flash: { flexDirection: "row", alignItems: "center", gap: 10 },
});
