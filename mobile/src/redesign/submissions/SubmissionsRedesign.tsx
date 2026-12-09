import { measureNavigation } from "@/src/utils/navigationPerformance";
import { useCoverPreviewPrefetch } from "../give/useCoverPreviewPrefetch";
/**
 * Submissions (#480), built from the prototype's `vSubs` (app.js) and `.sub-head`, `.subs-t`, `.list` (styles.css,
 * desktop.css). Desktop: the title with search and New submission, filter chips and a table that fits the window.
 * Phone: the chips and a list. A row opens the car, where the outcome is recorded.
 */
import React, { useMemo, useState } from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";

import { STATUS } from "../carStatus";
import { heading, TYPE } from "../fonts";
import { Page, PageHead } from "../Page";
import { DTable, type Col } from "../Table";
import { C, radius, useDesk } from "../tokens";
import { Btn, Chip, Chips, Empty, Field, Tag } from "../ui";
import { counts, FILTERS, pick, type Card, type Filter } from "./board";
import { useBoard } from "./useBoard";
import { useScreenPerformance } from "@/src/utils/useScreenPerformance";

const EMPTY = "No cars here. Cars move here as their status changes.";

type LoadState = Pick<ReturnType<typeof useBoard>, "ready" | "loading" | "error" | "reload">;
function ListNotice({ state }: { state: LoadState }) {
  if (!state.error) return null;
  return <View accessibilityLiveRegion="polite" style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
    <Text style={s.sand}>{state.ready ? "Couldn’t refresh. Showing last loaded submissions." : state.error}</Text>
    <Btn small label="Retry" onPress={state.reload} testID="subs-retry" />
  </View>;
}
const emptyLabel = (state: LoadState) => state.error && !state.ready ? "Submissions unavailable." : state.loading ? "Loading your submissions…" : EMPTY;

/** `.th` / `.dthumb`: the car's photo, slate while there is none. */
function Thumb({ uri, w, h, r }: { uri: string | null; w: number; h: number; r: number }) {
  return (
    <View style={{ width: w, height: h, borderRadius: r, backgroundColor: C.slate, overflow: "hidden" }}>
      {uri ? <Image source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="cover" accessibilityIgnoresInvertColors /> : null}
    </View>
  );
}

const fig = (v: string | number) => <Text style={s.fig}>{v}</Text>;

function Desktop({ cards, q, setQ, f, setF, state, cut, scope }: { scope: string; cards: Card[]; q: string; setQ: (v: string) => void; f: Filter; setF: (f: Filter) => void; state: LoadState; cut: boolean }) {
  const router = useRouter();
  const prefetch = useCoverPreviewPrefetch("owner");
  const open = (c: Card) => measureNavigation(`/vehicle/${c.id}`, () => router.push(`/vehicle/${c.id}` as never));
  const shown = useMemo(() => pick(cards, f, q), [cards, f, q]);
  const COLS: Col<Card>[] = [
    { key: "photo", label: "", width: 72, render: (c) => <Thumb uri={c.thumbnail} w={72} h={48} r={8} /> },
    { key: "car", label: "Car", flex: 1.5, render: (c) => (
      <View style={{ gap: 2 }}>
        <Text style={s.car}>{c.title}</Text>
        <Text style={s.sand}>{c.sub}</Text>
      </View>
    ) },
    { key: "submitted", label: "Submitted", width: 110, render: (c) => c.submitted },
    { key: "covers", label: "Covers", width: 60, align: "right", render: (c) => fig(c.covers) },
    { key: "top", label: "Top cover", width: 100, align: "right", render: (c) => fig(c.top) },
    { key: "where", label: "Where it stands", flex: 1.2, render: (c) => <Text style={s.sand}>{c.standing}</Text> },
    { key: "status", label: "Status", width: 150, render: (c) => <Tag label={STATUS[c.stage].label} tone={STATUS[c.stage].tone} /> },
    { key: "open", label: "", width: 70, align: "right", render: (c) => <Btn small label="Open" onPress={() => open(c)} accessibilityLabel={`Open ${c.title}`} testID={`subs-open-${c.id}`} /> },
  ];
  return (
    <Page fit testID="subs-page" scrollScope={scope} scrollReady={state.ready}>
      <PageHead title="Submissions" right={
        <>
          <Field value={q} onChangeText={setQ} placeholder="Search vehicle, reference or VIN" accessibilityLabel="Search vehicle, reference or VIN"
            autoCorrect={false} testID="subs-search" style={s.search} />
          <Btn kind="primary" small icon="plus" label="New submission" onPress={() => measureNavigation("/submit", () => router.push("/submit" as never))} testID="subs-new" />
        </>
      } />
      <ListNotice state={state} />
      <Filters cards={cards} f={f} setF={setF} cut={cut} ready={state.ready} />
      <DTable label="Your submissions" columns={COLS} rows={shown} rowKey={(c) => c.id} onOpen={open} onIntent={(c) => prefetch.start(c.id)} onIntentEnd={(c) => prefetch.cancel(c.id)} testID="subs-table" scrollScope={scope} scrollReady={state.ready} scrollViewKey={f}
        empty={<Empty text={emptyLabel(state)} />} />
    </Page>
  );
}

function Filters({ cards, f, setF, cut, ready }: { cards: Card[]; f: Filter; setF: (f: Filter) => void; cut: boolean; ready: boolean }) {
  const n = useMemo(() => counts(cards), [cards]);
  const more = cut ? "+" : "";
  return (
    <View role="group" accessibilityLabel="Filter">
      <Chips scroll>
        {FILTERS.filter((o) => o.key !== "none" || n.none || f === "none").map((o) => (
          <Chip key={o.key} label={ready ? `${o.label} · ${n[o.key]}${more}` : o.label} on={f === o.key} onPress={() => setF(o.key)} testID={`subs-f-${o.key}`} />
        ))}
      </Chips>
      {cut ? <Text style={[s.sand, { marginTop: 8 }]} testID="subs-cut">Only your newest cars are listed. Older ones are in History.</Text> : null}
    </View>
  );
}

function Phone({ cards, f, setF, state, cut, scope }: { scope: string; cards: Card[]; f: Filter; setF: (f: Filter) => void; state: LoadState; cut: boolean }) {
  const router = useRouter();
  const shown = useMemo(() => pick(cards, f, ""), [cards, f]);
  return (
    <Page testID="subs-page" scrollScope={scope} scrollReady={state.ready}>
      <PageHead title="Submissions" />
      <ListNotice state={state} />
      <Filters cards={cards} f={f} setF={setF} cut={cut} ready={state.ready} />
      <View>
        {shown.map((c) => (
          <Pressable key={c.id} onPress={() => measureNavigation(`/vehicle/${c.id}`, () => router.push(`/vehicle/${c.id}` as never))} accessibilityRole="link" testID={`subs-row-${c.id}`}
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
        {!shown.length ? <Empty text={emptyLabel(state)} /> : null}
      </View>
    </Page>
  );
}

export function SubmissionsRedesign() {
  const b = useBoard();
  useScreenPerformance("submissions", b.ready, !!b.error);
  const desk = useDesk();
  const [filter, setFilter] = useState<{ scope: string; value: Filter }>({ scope: b.scope, value: "all" });
  const f = filter.scope === b.scope ? filter.value : "all";
  const setF = (value: Filter) => setFilter({ scope: b.scope, value });
  return desk
    ? <Desktop key={b.scope} scope={b.scope} cards={b.cards} q={b.q} setQ={b.setQ} f={f} setF={setF} state={b} cut={b.cut} />
    : <Phone key={b.scope} scope={b.scope} cards={b.cards} f={f} setF={setF} state={b} cut={b.cut} />;
}

const s = StyleSheet.create({
  car: { ...heading(600), fontSize: 16, lineHeight: 18, color: C.white },
  sand: { ...TYPE.textSm, color: C.sand },
  fig: { ...heading(600), fontSize: 18, lineHeight: 27, color: C.white },
  search: { width: 340, minHeight: 36, fontSize: 14 },
  prow: { flexDirection: "row", alignItems: "center", gap: 14, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: C.mist },
  pname: { ...heading(600), fontSize: 24, lineHeight: 26, color: C.white },
  pamt: { ...heading(600), fontSize: 24, lineHeight: 26, color: C.white },
});
