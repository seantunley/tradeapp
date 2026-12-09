/**
 * Submissions (#480), built from the prototype's `vSubs` (app.js) and `.sub-head`, `.subs-t`, `.list` (styles.css,
 * desktop.css). Desktop: the title with search and New submission, filter chips and a table that fits the window.
 * Phone: the chips and a list. A row opens the car, where the outcome is recorded.
 */
import React, { useState } from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";

import { WorkspaceControls, WorkspaceGrid, type ViewMode } from "../WorkspaceControls";
import { km } from "../format";
import { STATUS } from "../carStatus";
import { body, heading, TYPE } from "../fonts";
import { Page, PageHead } from "../Page";
import { DTable, type Col } from "../Table";
import { C, radius, useDesk } from "../tokens";
import { Btn, Chip, Chips, Empty, Field, Tag } from "../ui";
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
  const [mode, setMode] = useState<ViewMode>("list");
  const [filtersOpen, setFiltersOpen] = useState(true);
  const [oldest, setOldest] = useState(false);
  const shown = [...pick(cards, f, q)].sort((a, b) => {
    const av = Date.parse(a.raw.created_at ?? ""), bv = Date.parse(b.raw.created_at ?? "");
    return Number.isFinite(av) && Number.isFinite(bv) ? (oldest ? av - bv : bv - av) : 0;
  });
  const open = (c: Card) => router.push(`/vehicle/${c.id}` as never);
  const COLS: Col<Card>[] = [
    { key: "car", label: "Vehicle", flex: 2.5, render: (c) => (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, width: "100%" }}>
        <Thumb uri={c.thumbnail} w={70} h={42} r={5} />
        <View style={{ flex: 1, minWidth: 0 }}><Text style={s.car}>{c.title}</Text><Text style={s.sand}>{c.raw.reference ?? ""}</Text></View>
      </View>
    ) },
    { key: "ref", label: "Reference", flex: 0.9, render: c => c.raw.reference ?? "—" },
    { key: "mileage", label: "Mileage", flex: 0.85, render: c => c.raw.mileage != null ? km(c.raw.mileage) : "—" },
    { key: "submitted", label: "Submitted", flex: 1.05, render: (c) => c.submitted },
    { key: "covers", label: "Covers", flex: 0.45, align: "right", render: (c) => fig(c.covers) },
    { key: "top", label: "Top cover", flex: 1, align: "right", render: (c) => fig(c.top) },
    { key: "where", label: "Where it stands", flex: 1.2, render: (c) => <Text style={s.sand}>{c.standing}</Text> },
    { key: "status", label: "Status", flex: 1.25, render: (c) => <Tag label={STATUS[c.stage].label} tone={c.stage === "decide" || c.stage === "done" ? "green" : c.stage === "await" ? "amber" : STATUS[c.stage].tone} /> },
    { key: "open", label: "", width: 70, align: "right", render: (c) => <Btn small label="Open" onPress={() => open(c)} accessibilityLabel={`Open ${c.title}`} testID={`subs-open-${c.id}`} /> },
  ];
  return (
    <Page fit={mode === "list"} testID="subs-page">
      <PageHead title="Submissions" sub="Your dealership submissions and cover activity" right={
        <>
          <Btn kind="primary" small icon="plus" label="New submission" onPress={() => router.push("/submit" as never)} testID="subs-new" />
        </>
      } />
      <WorkspaceControls query={q} onQuery={setQ} placeholder="Search vehicle, reference or VIN" filtersOpen={filtersOpen} onFilters={() => setFiltersOpen(v => !v)} sortLabel={oldest ? "Submitted (oldest)" : "Submitted (newest)"} onSort={() => setOldest(v => !v)} mode={mode} onMode={setMode} searchID="subs-search" />
      {filtersOpen ? <Filters cards={cards} f={f} setF={setF} cut={cut} /> : cut ? <Text style={s.sand} testID="subs-cut">Only your newest cars are listed. Older ones are in History.</Text> : null}
      {mode === "grid" ? <WorkspaceGrid rows={shown} rowKey={c => c.id} columns={COLS} photo={c => c.thumbnail} onOpen={open} empty={<Empty text={loading ? "Loading your submissions…" : EMPTY} />} /> : <DTable compact label="Your submissions" columns={COLS} rows={shown} rowKey={(c) => c.id} onOpen={open} testID="subs-table"
        empty={<Empty text={loading ? "Loading your submissions…" : EMPTY} />} />}
    </Page>
  );
}

function Filters({ cards, f, setF, cut }: { cards: Card[]; f: Filter; setF: (f: Filter) => void; cut: boolean }) {
  const n = counts(cards);
  const more = cut ? "+" : "";
  return (
    <View role="group" accessibilityLabel="Filter">
      <Chips scroll>
        {FILTERS.filter((o) => o.key !== "none" || n.none || f === "none").map((o) => (
          <Chip key={o.key} label={`${o.label} · ${n[o.key]}${more}`} on={f === o.key} onPress={() => setF(o.key)} testID={`subs-f-${o.key}`} />
        ))}
      </Chips>
      {cut ? <Text style={[s.sand, { marginTop: 8 }]} testID="subs-cut">Only your newest cars are listed. Older ones are in History.</Text> : null}
    </View>
  );
}

function Phone({ cards, q, setQ, f, setF, loading, cut }: { cards: Card[]; q: string; setQ: (v: string) => void; f: Filter; setF: (f: Filter) => void; loading: boolean; cut: boolean }) {
  const router = useRouter();
  const shown = pick(cards, f, q);
  return (
    <Page testID="subs-page">
      <PageHead title="Submissions" right={<Btn kind="primary" small icon="plus" label="New submission" onPress={() => router.push("/submit" as never)} testID="subs-new" />} />
      <Field value={q} onChangeText={setQ} placeholder="Search vehicle, reference or VIN" accessibilityLabel="Search vehicle, reference or VIN" autoCorrect={false} testID="subs-search" />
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
    : <Phone cards={b.cards} q={b.q} setQ={b.setQ} f={f} setF={setF} loading={b.loading} cut={b.cut} />;
}

const s = StyleSheet.create({
  car: { ...body(700), fontSize: 14, lineHeight: 18, color: C.white },
  sand: { ...TYPE.textSm, color: C.sand },
  fig: { ...body(700), fontSize: 16, lineHeight: 22, color: C.white },
  search: { width: 340, minHeight: 36, fontSize: 14 },
  prow: { flexDirection: "row", alignItems: "center", gap: 14, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: C.mist },
  pname: { ...heading(600), fontSize: 24, lineHeight: 26, color: C.white },
  pamt: { ...heading(600), fontSize: 24, lineHeight: 26, color: C.white },
});
