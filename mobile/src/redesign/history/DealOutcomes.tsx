/**
 * Deal outcomes (#627): the dealership's cars from the last 90 days, by outcome (Pending, Deal done, No deal), with
 * the deal-done share of the answered ones. The prototype has no such screen, so it is built like History (app.js
 * vHistory, histTable, histList): a sand "‹ History" link, the title, the summary line with its split bar, the bucket
 * chips, then a table that fits the window on the desktop and a list on the phone. Opened from History.
 *
 * Behaviour is the classic screen's (retired for dealers; admins keep theirs): GET /api/stats/deal-outcomes/list,
 * `?bucket=` picks the first chip, pending cars are left out of the percentages, a row opens the car (where the
 * outcome can be changed), and a deal done shows its profit.
 */
import React, { useState } from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";

import { apiFetch } from "@/src/api";
import { heading, TYPE } from "../fonts";
import { dayMonthYear, km, rand, signed } from "../format";
import { WorkspaceGrid, type ViewMode } from "../WorkspaceControls";
import { Page, PageHead } from "../Page";
import { DTable, type Col } from "../Table";
import { C, radius, useDesk } from "../tokens";
import { Back, Btn, Chip, Chips, Empty, Tag, TextLink } from "../ui";
import { useScopedLoad } from "../useScopedLoad";
import { useScopeKey } from "../useScopeKey";
import { titleOf } from "../vehicle/model";

export type OutcomeRow = {
  id: string; reference?: string; make_name?: string; model_name?: string; derivative_name?: string; year?: number; mileage?: number;
  price?: number | null; priced_at?: string | null; front_photo?: string | null; sold?: boolean; profit_zar?: number | null; auto_expired?: boolean;
};
export type Bucket = "pending" | "deal_done" | "no_deal";
type Report = {
  period_days: number; counts: Record<Bucket, number>; percentages: { deal_done: number; no_deal: number };
} & Record<Bucket, OutcomeRow[]>;

export const BUCKETS: { key: Bucket; label: string; tone: "dim" | "green" | "line" }[] = [
  { key: "pending", label: "Pending", tone: "dim" }, { key: "deal_done", label: "Deal done", tone: "green" }, { key: "no_deal", label: "No deal", tone: "line" },
];
const isBucket = (v: unknown): v is Bucket => v === "pending" || v === "deal_done" || v === "no_deal";

/** The summary line: how many have an outcome, and the split (pending cars are not counted). */
export function outcomeSummary(r: Pick<Report, "counts" | "percentages">): string {
  const answered = r.counts.deal_done + r.counts.no_deal;
  return `${answered} answered · ${r.percentages.deal_done}% deal done · ${r.percentages.no_deal}% no deal`;
}

/** The figure a row shows: the profit once the deal is done ("—" until the buy-in and sale give one), the valuation otherwise. */
export const outcomeFigure = (row: OutcomeRow, bucket: Bucket) =>
  bucket === "deal_done" ? (row.profit_zar != null ? signed(row.profit_zar) : "—") : row.price != null ? rand(row.price) : "—";

const EXPIRED_NOTE = "Auto-expired: closed with no outcome recorded. Open the car to record what happened.";

function Thumb({ uri, w, h, r }: { uri?: string | null; w: number; h: number; r: number }) {
  return (
    <View style={{ width: w, height: h, borderRadius: r, backgroundColor: C.slate, overflow: "hidden" }}>
      {uri ? <Image source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="cover" accessibilityIgnoresInvertColors /> : null}
    </View>
  );
}

function OutcomeTag({ row, bucket }: { row: OutcomeRow; bucket: Bucket }) {
  if (row.auto_expired) return <Tag label="Auto-expired" tone="amber" />;
  const b = BUCKETS.find((x) => x.key === bucket)!;
  return <Tag label={bucket === "deal_done" && row.sold ? "Sold" : b.label} tone={b.tone} />;
}

/** The split bar: deal done in green, no deal in sand, on a mist track (all mist until an outcome is recorded). */
function Split({ pct }: { pct: Report["percentages"] }) {
  return (
    <View style={s.bar} accessibilityRole="image" accessibilityLabel={`${pct.deal_done}% deal done, ${pct.no_deal}% no deal`} testID="outcomes-split">
      <View style={{ width: `${pct.deal_done}%`, backgroundColor: C.green }} />
      <View style={{ width: `${pct.no_deal}%`, backgroundColor: C.sand }} />
    </View>
  );
}

function Screen() {
  const desk = useDesk();
  const router = useRouter();
  const { bucket: asked } = useLocalSearchParams<{ bucket?: string }>();
  const [mode, setMode] = useState<ViewMode>("list");
  const [bucket, setBucket] = useState<Bucket>(isBucket(asked) ? asked : "pending");
  // A new `?bucket=` while the screen stays mounted picks that chip.
  const [seen, setSeen] = useState(asked);
  if (asked !== seen) { setSeen(asked); if (isBucket(asked)) setBucket(asked); }
  const { data: r, error, reload } = useScopedLoad<Report>((signal) => apiFetch("/api/stats/deal-outcomes/list", { signal }));

  const rows = r?.[bucket] ?? [];
  const open = (row: OutcomeRow) => router.push(`/vehicle/${row.id}` as never);
  const empty = !r ? (
    error ? (
      <Empty text="Couldn't load your deal outcomes." testID="outcomes-error">
        <Btn small label="Retry" onPress={reload} testID="outcomes-retry" />
      </Empty>
    ) : <Empty text="Loading your deal outcomes…" />
  ) : <Empty text="No cars here for the last 90 days." testID="outcomes-empty" />;

  const top = (
    <>
      <View>
        <Back label="History" onPress={() => router.push("/history" as never)} testID="outcomes-back" />
        <PageHead title="Deal outcomes" sub="Your dealership · last 90 days" style={{ marginTop: 8 }} />
      </View>
      {r ? (
        <View style={{ gap: 10 }}>
          <Text accessibilityRole="header" style={[s.h3, { fontSize: desk ? 18 : 24, lineHeight: desk ? 21 : 26 }]} testID="outcomes-summary">{outcomeSummary(r)}</Text>
          <Split pct={r.percentages} />
          <Text style={s.sand}>Pending cars are left out until an outcome is recorded.</Text>
        </View>
      ) : null}
      {r && error ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }} testID="outcomes-refresh-error">
          <Text style={[s.sand, { flex: 1 }]}>{"Couldn't refresh. Showing what loaded before."}</Text>
          <Btn small label="Retry" onPress={reload} />
        </View>
      ) : null}
      <View role="group" accessibilityLabel="Outcome">
        <Chips scroll>
          {BUCKETS.map((b) => (
            <Chip key={b.key} label={`${b.label} · ${r?.counts[b.key] ?? 0}`} on={bucket === b.key} onPress={() => setBucket(b.key)} testID={`bucket-pill-${b.key}`} />
          ))}
        </Chips>
      </View>
    </>
  );
  const note = rows.some((x) => x.auto_expired) ? <Text style={s.sand} testID="outcomes-expired-note">{EXPIRED_NOTE}</Text> : null;

  if (desk) {
    const COLS: Col<OutcomeRow>[] = [
      { key: "photo", label: "", width: 72, render: (x) => <Thumb uri={x.front_photo} w={72} h={48} r={8} /> },
      { key: "car", label: "Vehicle", flex: 1.6, render: (x) => (
        <View style={{ gap: 2 }}>
          <Text style={s.car}>{titleOf(x)}</Text>
          <Text style={s.sand}>{x.reference ?? ""}</Text>
        </View>
      ) },
      { key: "priced", label: "Valued", width: 120, render: (x) => dayMonthYear(x.priced_at) },
      { key: "km", label: "Mileage", width: 110, align: "right", render: (x) => (x.mileage != null ? km(x.mileage) : "—") },
      { key: "fig", label: bucket === "deal_done" ? "Profit" : "Valuation", width: 130, align: "right", render: (x) => <Text style={s.fig}>{outcomeFigure(x, bucket)}</Text> },
      { key: "out", label: "Outcome", flex: 0.8, render: (x) => <OutcomeTag row={x} bucket={bucket} /> },
    ];
    return (
      <Page fit={mode === "list"} testID="outcomes-page">
        {top}
        <View style={{ flexDirection: "row", gap: 8 }}><Btn small label="Grid" on={mode === "grid"} onPress={() => setMode("grid")} testID="outcomes-grid" /><Btn small label="List" on={mode === "list"} onPress={() => setMode("list")} testID="outcomes-list" /></View>
        {mode === "grid" ? <WorkspaceGrid rows={rows} rowKey={x => x.id} columns={COLS} photo={x => x.front_photo} onOpen={open} empty={empty} /> : <DTable label="Deal outcomes" columns={COLS} rows={rows} rowKey={(x) => x.id} onOpen={open} empty={empty} testID="outcomes-table" />}
        {note}
      </Page>
    );
  }
  return (
    <Page testID="outcomes-page">
      {top}
      <View>
        {rows.map((x) => (
          <Pressable key={x.id} onPress={() => open(x)} accessibilityRole="link" testID={`outcome-row-${x.reference || x.id}`}
            style={({ pressed }) => [s.prow, pressed && { opacity: 0.85 }]}>
            <Thumb uri={x.front_photo} w={72} h={72} r={radius.thumbLg} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={s.pname}>{titleOf(x)}</Text>
              <Text style={s.sand}>{[x.reference, x.mileage != null ? km(x.mileage) : null].filter(Boolean).join(" · ")}</Text>
            </View>
            <View style={{ alignItems: "flex-end", gap: 4 }}>
              <OutcomeTag row={x} bucket={bucket} />
              <Text style={s.pname}>{outcomeFigure(x, bucket)}</Text>
            </View>
          </Pressable>
        ))}
        {!rows.length ? empty : null}
      </View>
      {note}
    </Page>
  );
}

/** History's way in: a link under its title. */
export function DealOutcomesLink() {
  const router = useRouter();
  return <TextLink label="Deal outcomes · last 90 days" size={14} onPress={() => router.push("/deal-outcomes" as never)} testID="history-deal-outcomes" />;
}

/** Keyed by user and acting dealership: a change starts afresh. */
export function DealOutcomesRedesign() {
  return <Screen key={useScopeKey()} />;
}

const s = StyleSheet.create({
  car: { ...heading(600), fontSize: 16, lineHeight: 18, color: C.white },
  sand: { ...TYPE.textSm, color: C.sand },
  fig: { ...heading(600), fontSize: 18, lineHeight: 27, color: C.white },
  h3: { ...heading(600), color: C.white },
  bar: { height: 8, borderRadius: radius.barThick, overflow: "hidden", flexDirection: "row", backgroundColor: C.mist },
  prow: { flexDirection: "row", alignItems: "center", gap: 14, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: C.mist },
  pname: { ...heading(600), fontSize: 24, lineHeight: 26, color: C.white },
});
