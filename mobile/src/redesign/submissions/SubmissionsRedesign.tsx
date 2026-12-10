/**
 * Submissions (#480), built from the prototype's `vSubs` (app.js) and `.sub-head`, `.subs-t`, `.list` (styles.css,
 * desktop.css). Desktop: the title with search and New submission, filter chips and a table that fits the window.
 * Phone: the chips and a list. A row opens the car, where the outcome is recorded.
 */
import React, { useState } from "react";
import { Image, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useRouter } from "expo-router";

import { STATUS } from "../carStatus";
import { heading, TYPE } from "../fonts";
import { SelectBox } from "../give/SelectBox";
import { Page, PageControls, PageHead } from "../Page";
import { DTable, nextTableSort, sortDate, sortTableRows, type Col, type TableSort } from "../Table";
import { C, radius, useDesk } from "../tokens";
import { Btn, Chip, Chips, Empty, Field, Tag } from "../ui";
import { useVehicleLayout, VehicleBlock, VehicleBlocks, VehicleBlockStats, VehicleLayoutSwitch } from "../VehicleBlocks";
import { vehicleIdentityColumns } from "../VehicleIdentityColumns";
import { VEHICLE_PREVIEW_COMPACT_AT, VehicleRowPreview } from "../VehicleRowPreview";
import { counts, FILTERS, pick, type Card, type Filter } from "./board";
import { useBoard } from "./useBoard";

const EMPTY = "No cars here. Cars move here as their status changes.";

/** `.th` / `.dthumb`: the car's photo, slate while there is none. */
function Thumb({ uri, w, h, r }: { uri: string | null; w: number; h: number; r: number }) {
  return (
    <View style={{ width: w, height: h, borderRadius: r, backgroundColor: C.slate, overflow: "hidden" }}>
      {uri ? <Image source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="cover" accessibilityIgnoresInvertColors /> : null}
    </View>
  );
}

const fig = (v: string | number) => <Text style={s.fig}>{v}</Text>;

function Desktop({ cards, q, setQ, f, setF, loading, cut }: { cards: Card[]; q: string; setQ: (v: string) => void; f: Filter; setF: (f: Filter) => void; loading: boolean; cut: boolean }) {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const wide = width >= 1360;
  const compact = width < VEHICLE_PREVIEW_COMPACT_AT;
  const [sort, setSort] = useState<TableSort>({ key: "submitted", dir: -1 });
  const vehicleLayout = useVehicleLayout("submissions");
  const open = (c: Card) => router.push(`/vehicle/${c.id}` as never);
  const columns: Col<Card>[] = [
    { key: "car", label: "Vehicle", flex: 2.3, minWidth: compact ? 136 : 265, sortValue: c => c.title, render: (c) => (
      <VehicleRowPreview photo={c.thumbnail} title={c.title} compact={compact}>
        {!wide && c.standing ? <Text style={s.standing}>{c.standing}</Text> : null}
        {compact ? <Tag large label={STATUS[c.stage].label} tone={STATUS[c.stage].tone} /> : null}
      </VehicleRowPreview>
    ) },
    ...vehicleIdentityColumns<Card>(c => c.raw),
    { key: "submitted", label: "Submitted", width: compact ? 96 : 110, sortValue: c => sortDate(c.raw.created_at), render: (c) => c.submitted },
    { key: "covers", label: "Covers", width: compact ? 56 : 58, align: "right", sortValue: c => c.covers, render: (c) => fig(c.covers) },
    { key: "top", label: "Highest cover", width: compact ? 104 : 120, align: "right", sortValue: c => c.topValue, render: (c) => fig(c.top) },
    { key: "where", label: "Where it stands", flex: 1, minWidth: 116, sortValue: c => c.standing, render: c => c.standing },
    { key: "status", label: "Status", width: 150, sortValue: c => STATUS[c.stage].label, render: c => <Tag large label={STATUS[c.stage].label} tone={STATUS[c.stage].tone} /> },
    { key: "open", label: "", width: 84, align: "right", render: (c) => <Btn label="Open" onPress={() => open(c)} accessibilityLabel={`Open ${c.title}`} testID={`subs-open-${c.id}`} textStyle={s.openText} /> },
  ];
  const rows = sortTableRows(pick(cards, f, q), columns.find(c => c.key === sort.key)?.sortValue, sort.dir);
  const listColumns = columns.filter(c => (wide || c.key !== "where") && (!compact || c.key !== "status"));
  const sortBy = (key: string) => setSort(previous => nextTableSort(previous, key));
  const empty = <Empty text={loading ? "Loading your submissions…" : q.trim() ? "No submissions match your search." : EMPTY} />;
  return (
    <Page fit testID="subs-page">
      <PageControls gap={16}>
        <PageHead title="Submissions" sub="Vehicles you’ve submitted for cover." right={
          <View style={s.tools}>
            <Field value={q} onChangeText={setQ} placeholder="Search vehicle, reference or VIN" accessibilityLabel="Search vehicle, reference or VIN"
              autoCorrect={false} testID="subs-search" style={[s.search, { width: width >= 1120 ? 340 : 205 }]} />
            <Btn kind="primary" small icon="plus" label="New submission" onPress={() => router.push("/submit")} testID="subs-new" />
          </View>
        } />
        <Filters cards={cards} f={f} setF={setF} cut={cut} actions={
          <View style={s.tools}>
            {vehicleLayout.layout === "grid" ? (
              <>
                <SelectBox label="Sort by" value={sort.key} options={columns.filter(c => c.sortValue).map(c => ({ value: c.key, label: c.label }))}
                  onChange={key => { if (key && key !== sort.key) sortBy(key); }} testID="subs-sort" />
                <Btn small icon={sort.dir === 1 ? "up" : "downArrow"} label={sort.dir === 1 ? "Ascending" : "Descending"}
                  onPress={() => sortBy(sort.key)} testID="subs-sort-direction" />
              </>
            ) : null}
            <VehicleLayoutSwitch layout={vehicleLayout.layout} onChange={vehicleLayout.change} />
          </View>
        } />
      </PageControls>
      {vehicleLayout.layout === "grid" ? (
        <VehicleBlocks label="Your submissions" rows={rows} rowKey={c => c.id} empty={empty} testID="subs-blocks" renderBlock={c => (
          <VehicleBlock photo={c.thumbnail} title={c.title} description={c.sub} plate={c.raw.license_number} action="Open submission"
            onPress={() => open(c)} testID={`subs-block-${c.id}`}>
            <Tag label={STATUS[c.stage].label} tone={STATUS[c.stage].tone} />
            <VehicleBlockStats items={[
              { label: "Highest cover", value: c.top },
              { label: "Covers", value: c.covers },
            ]} />
            <Text style={s.standing}>{c.standing}</Text>
            <Text style={s.sand}>{`Submitted ${c.submitted}`}</Text>
          </VehicleBlock>
        )} />
      ) : (
        <DTable spacious label="Your submissions" columns={listColumns} rows={rows} rowKey={c => c.id} onOpen={open}
          sort={sort} onSort={sortBy} testID="subs-table" empty={empty} />
      )}
    </Page>
  );
}

function Filters({ cards, f, setF, cut, actions }: { cards: Card[]; f: Filter; setF: (f: Filter) => void; cut: boolean; actions?: React.ReactElement }) {
  const n = counts(cards);
  const more = cut ? "+" : "";
  return (
    <View>
      <View style={actions && s.filterLine}>
        <View role="group" accessibilityLabel="Filter" style={actions && s.filterChips}>
          <Chips scroll={!actions}>
            {FILTERS.filter((o) => o.key !== "none" || n.none || f === "none").map((o) => (
              <Chip key={o.key} label={`${o.label} · ${n[o.key]}${more}`} on={f === o.key} onPress={() => setF(o.key)} testID={`subs-f-${o.key}`} />
            ))}
          </Chips>
        </View>
        {actions}
      </View>
      {cut ? <Text style={[s.sand, { marginTop: 8 }]} testID="subs-cut">Only your newest cars are listed. Older ones are in History.</Text> : null}
    </View>
  );
}

function Phone({ cards, f, setF, loading, cut }: { cards: Card[]; f: Filter; setF: (f: Filter) => void; loading: boolean; cut: boolean }) {
  const router = useRouter();
  const shown = pick(cards, f, "");
  return (
    <Page testID="subs-page">
      <PageHead title="Submissions" />
      <Filters cards={cards} f={f} setF={setF} cut={cut} />
      <View>
        {shown.map((c) => (
          <Pressable key={c.id} onPress={() => router.push(`/vehicle/${c.id}` as never)} accessibilityRole="link" testID={`subs-row-${c.id}`}
            style={({ pressed }) => [s.prow, pressed && { opacity: 0.85 }]}>
            <Thumb uri={c.thumbnail} w={72} h={72} r={radius.thumbLg} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={s.pname}>{c.title}</Text>
              <Text style={s.sand}>{c.sub}</Text>
            </View>
            <View style={{ alignItems: "flex-end", gap: 4 }}>
              <Tag label={STATUS[c.stage].label} tone={STATUS[c.stage].tone} style={{ alignSelf: "flex-end" }} />
              <Text style={s.pamt}>{c.amount}</Text>
            </View>
          </Pressable>
        ))}
        {!shown.length ? <Empty text={loading ? "Loading your submissions…" : EMPTY} /> : null}
      </View>
    </Page>
  );
}

export function SubmissionsRedesign() {
  const b = useBoard();
  const desk = useDesk();
  const [f, setF] = useState<Filter>("all");
  return desk
    ? <Desktop cards={b.cards} q={b.q} setQ={b.setQ} f={f} setF={setF} loading={b.loading} cut={b.cut} />
    : <Phone cards={b.cards} f={f} setF={setF} loading={b.loading} cut={b.cut} />;
}

const s = StyleSheet.create({
  sand: { ...TYPE.textSm, color: C.sand },
  standing: { ...TYPE.textMd, color: C.paper },
  fig: { ...heading(600), fontSize: 22, lineHeight: 28, color: C.white },
  openText: { fontSize: 16, lineHeight: 22 },
  search: { minHeight: 36, fontSize: 14 },
  tools: { flexDirection: "row", alignItems: "center", gap: 10 },
  filterLine: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  filterChips: { flex: 1, minWidth: 0 },
  prow: { flexDirection: "row", alignItems: "center", gap: 14, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: C.mist },
  pname: { ...heading(600), fontSize: 24, lineHeight: 26, color: C.white },
  pamt: { ...heading(600), fontSize: 24, lineHeight: 26, color: C.white },
});
