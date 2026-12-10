import React, { useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet, Text, View, useWindowDimensions } from "react-native";
import Constants from "expo-constants";

import { parseTime, sastLocaleDateString } from "@/src/utils/sast";
import type { CoverPriceRevision } from "@/src/features/vehicle/vehicleTypes";
import { body, heading, TYPE } from "../fonts";
import { rand, signed } from "../format";
import { Sheet } from "../Sheet";
import { DTable, type Col } from "../Table";
import { C, radius } from "../tokens";
import { Btn } from "../ui";
import { useChangeWatch } from "../useChangeWatch";
import { detailTime, feedCountdown } from "./desktopModel";
import { isOpen, openCovers, type Cover } from "./model";
import type { VehicleScreen } from "./useVehicleScreen";
import { coverDealerName, coverStatus } from "./view";

function Metric({ label, value, time, tone = C.white }: { label: string; value: string | number; time?: string | null; tone?: string }) {
  return <View style={s.metric}>
    <Text style={s.label}>{label}</Text>
    <Text style={[s.metricValue, { color: tone }]}>{value}</Text>
    {time ? <Text style={s.label}>{detailTime(time)} SAST</Text> : null}
  </View>;
}

const timestamp = (value?: string | null) =>
  typeof value === "string" && value.trim().length > 10 ? parseTime(value)?.getTime() : undefined;
const placedAt = (cover: Cover) => timestamp(cover.created_at) !== undefined ? cover.created_at : undefined;

function elapsed(at: string | null | undefined, now: number, empty: string) {
  const then = timestamp(at);
  if (then === undefined) return empty;
  const mins = Math.max(0, Math.floor((now - then) / 60000));
  if (!mins) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  return hours < 24 ? `${hours}h ${mins % 60}m ago` : `${Math.floor(hours / 24)}d ${hours % 24}h ago`;
}

function Revision({ revision }: { revision: CoverPriceRevision }) {
  const change = revision.to_zar - revision.from_zar;
  return <View style={s.revision}>
    <Text style={s.numeric}>{rand(revision.from_zar)} → {rand(revision.to_zar)}</Text>
    <Text style={[s.numeric, { color: change > 0 ? C.green : C.amber }]}>{signed(change)}</Text>
  </View>;
}

function recentActivity(covers: Cover[]) {
  return covers.flatMap(cover => {
    const results: { cover: Cover; at: string; revision?: CoverPriceRevision }[] = [];
    const placed = placedAt(cover);
    if (placed) results.push({ cover, at: placed });
    if (cover.price_revision) results.push({ cover, at: cover.price_revision.at, revision: cover.price_revision });
    return results;
  }).sort((a, b) => (timestamp(b.at) ?? 0) - (timestamp(a.at) ?? 0)).slice(0, 5);
}

export function CoverTradingDesk({ x, open, now, onClose, onContact }: {
  x: VehicleScreen; open: boolean; now: number; onClose: () => void; onContact: (cover: Cover) => void;
}) {
  const { width, height } = useWindowDimensions();
  const split = width >= 1320;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [sync, setSync] = useState<{ busy: boolean; last: string | null; failed: boolean }>({ busy: false, last: null, failed: false });
  const sequence = useRef(0);
  const { loadCoverOffers, loadSub } = x.v;

  const refresh = useCallback(async () => {
    const request = ++sequence.current;
    setSync(previous => ({ ...previous, busy: true }));
    const [ok] = await Promise.all([loadCoverOffers(true), loadSub()]).catch(() => [false]);
    if (request === sequence.current) {
      setSync(previous => ({ busy: false, last: ok ? new Date().toISOString() : previous.last, failed: !ok }));
    }
  }, [loadCoverOffers, loadSub]);
  useEffect(() => {
    if (!open) return;
    void refresh();
    return () => { sequence.current += 1; };
  }, [open, refresh]);
  useChangeWatch(() => { if (!x.outcome.saving) void refresh(); }, open);

  const offers = x.committed ? [] : openCovers(x.covers);
  const lead = offers[0];
  const selected = x.covers.find(cover => cover.id === selectedId) ?? lead ?? x.covers[0];
  const ranks = new Map(offers.map((cover, i) => [cover.id, i + 1]));
  const trade = x.tu.trade;
  const tradeLabel = x.tu.estimate ? "Estimated trade" : "Trade value";
  const canDecide = x.canEdit && !x.committed && x.stage === "decide";
  const canReview = !!selected && canDecide && isOpen(selected);
  const feed = feedCountdown(x.sub?.feed_until, now);
  const updating = sync.busy || x.outcome.saving;
  const recent = recentActivity(x.covers);
  const activity = x.coverActivity;
  const bookHeight = Math.min(400, Math.max(210, height * 0.47), 82 + Math.max(2, x.covers.length) * 60);
  const status = (c: Cover) => c.status === "expired" ? "Expired" : coverStatus(c, x.sub?.deal).text;
  const version = Constants.expoConfig?.version;
  const date = sastLocaleDateString(now, "en-GB", { day: "numeric", month: "short", year: "numeric" });

  const columns: Col<Cover>[] = [
    { key: "rank", label: "Rank", width: 50, align: "center", sortValue: c => ranks.get(c.id),
      render: c => <Text style={[s.rank, ranks.get(c.id) === 1 && s.leading]}>{ranks.get(c.id) ?? "—"}</Text> },
    { key: "dealer", label: "Dealer", minWidth: 148, flex: 1.65, sortValue: coverDealerName, render: c => (
      <View style={s.dealer}>
        <Text style={[s.dealerName, c.id === selected?.id && s.leading]}>{coverDealerName(c)}</Text>
        {c.agent_dealership_province ? <Text style={s.label}>{c.agent_dealership_province}</Text> : null}
      </View>
    ) },
    { key: "price", label: "Cover", minWidth: 94, flex: 0.9, align: "right", sortValue: c => c.price_zar,
      render: c => <Text style={[s.money, ranks.get(c.id) === 1 && s.leading]}>{rand(c.price_zar)}</Text> },
    { key: "delta", label: x.tu.estimate ? "vs Est. trade" : "vs Trade", minWidth: 102, flex: 0.95, align: "right",
      sortValue: c => trade == null ? null : c.price_zar - trade,
      render: c => {
        const delta = trade == null ? null : c.price_zar - trade;
        return <Text style={[s.numeric, { color: delta == null || delta === 0 ? C.sand : delta > 0 ? C.green : C.amber }]}>
          {delta == null ? "—" : delta === 0 ? rand(0) : signed(delta)}
        </Text>;
      } },
    { key: "placed", label: "Placed (SAST)", minWidth: 130, flex: 1, sortValue: c => timestamp(placedAt(c)),
      render: c => detailTime(placedAt(c)) },
    { key: "revised", label: "Price changed (SAST)", minWidth: 145, flex: 1, sortValue: c => timestamp(c.price_revision?.at),
      render: c => c.price_revision ? detailTime(c.price_revision.at) : "—" },
    { key: "status", label: "Status", minWidth: 90, flex: 0.85, align: "center", sortValue: status,
      render: c => <Text style={[s.status, ranks.has(c.id) && s.leading]}>{status(c)}</Text> },
  ];

  return (
    <Sheet open={open} onClose={onClose} title="Cover trading desk" width={1360} accent={C.green} icon="giveCover" testID="cover-trading-desk"
      actions={<>
        <Text style={s.versionDate} testID="desk-version-date">{[version && `TradeApp v${version}`, `${date} · SAST`].filter(Boolean).join("  ·  ")}</Text>
        {canDecide ? <>
          <Btn kind="graphite" icon="info" iconColor={C.amber} label="No deal" disabled={updating} onPress={x.sheet.noDeal} testID="desk-no-deal" />
          <Btn kind="graphite" icon="check" iconColor={C.green} label={canReview ? "Review sale to selected dealer" : "Review sale"}
            style={s.review} disabled={updating} testID="desk-review-sale" onPress={() => canReview && selected ? x.sheet.recordCover(selected) : x.sheet.record()} />
        </> : null}
      </>}>
      <View style={s.toolbar}>
        <View style={s.identity}>
          <Text style={s.vehicle}>{x.title}</Text>
          <Text style={s.label}>{[x.reference, x.committed ? x.stageLabel : feed].filter(Boolean).join(" · ")}</Text>
        </View>
        <View style={s.sync}>
          <View style={s.syncStatus} role="status" testID="desk-sync-status">
            <View style={[s.dot, sync.failed && s.dotFailed, sync.busy && s.dotBusy]} />
            <Text style={[s.label, sync.failed && s.warning]}>{sync.busy ? "Checking offers…" : sync.failed ? "Refresh failed" :
              sync.last ? `Synced ${detailTime(sync.last)}` : "Waiting for first refresh"}</Text>
          </View>
          <Btn small kind="graphite" icon="history" label="Refresh" disabled={updating} onPress={() => void refresh()} testID="desk-refresh" />
        </View>
      </View>

      <View style={s.metrics}>
        <Metric label="Highest open cover" value={lead ? rand(lead.price_zar) : "—"} tone={C.green} />
        <Metric label={activity?.truncated ? "Open covers shown" : "Open covers"} value={offers.length} />
        <Metric label={activity?.truncated ? "Shown offer spread" : "Offer spread"} value={offers.length > 1 ? rand(lead.price_zar - offers[offers.length - 1].price_zar) : "—"} />
        <Metric label={tradeLabel} value={trade == null ? "—" : rand(trade)} tone={x.tu.estimate ? C.amber : C.white} />
        <Metric label={activity?.placement_incomplete ? "Latest known new cover" : "Last new cover"}
          time={activity?.latest_placed_at} value={elapsed(activity?.latest_placed_at, now, activity?.placement_incomplete ? "Unknown" : activity ? "None yet" : "—")} />
        <Metric label={activity?.revision_incomplete ? "Latest known price change" : "Last price change"}
          time={activity?.latest_revision_at} value={elapsed(activity?.latest_revision_at, now, activity?.revision_incomplete ? "Unknown" : activity ? "None yet" : "—")} />
      </View>

      <View style={[s.workspace, split && s.split]}>
        <View style={[s.book, split && s.bookSplit, { height: bookHeight }]}>
          <Text style={s.heading}>Cover book</Text>
          {activity?.truncated ? <Text style={s.label}>Showing {x.covers.length} covers. The timing figures include all covers.</Text> : null}
          <DTable spacious columns={columns} rows={x.covers} rowKey={cover => cover.id} onOpen={cover => setSelectedId(cover.id)}
            defaultSort={{ key: "rank", dir: 1 }} label="Cover book" testID="desk-covers"
            empty={<Text style={s.empty}>No covers yet. Offers will appear here as dealers respond.</Text>} />
        </View>
        <View style={[s.panel, split && s.selectedPanel]}>
          <Text style={s.label}>{selected?.id && selected.id === lead?.id ? "Leading offer" : "Selected cover"}</Text>
          {selected ? <>
            <Text style={s.heading} testID="desk-selected-dealer">{coverDealerName(selected)}</Text>
            <Text style={s.selectedPrice}>{rand(selected.price_zar)}</Text>
            <Text style={s.label}>{status(selected)}</Text>
            <Text style={s.label}>{placedAt(selected) ? `Placed ${detailTime(placedAt(selected))} SAST` : "Placement time unavailable"}</Text>
            {selected.price_revision ? <>
              <Text style={s.label}>{selected.price_history_incomplete ? "Latest known change" : "Price changed"} {detailTime(selected.price_revision.at)} SAST</Text>
              <Revision revision={selected.price_revision} />
            </> : <Text style={s.label}>{selected.price_history_incomplete ? "Price history incomplete" : "No recorded price change"}</Text>}
            {selected.agent_phone?.trim() ? <Btn small kind="graphite" icon="phone" iconColor={C.sky} label="Contact dealer"
              onPress={() => onContact(selected)} testID="desk-contact" style={s.contact} /> : <Text style={s.label}>No phone on file</Text>}
          </> : <Text style={s.empty}>Select a cover to see the dealer and offer details.</Text>}
        </View>
      </View>
      <View style={s.panel} testID="desk-offer-activity">
        <Text style={s.heading}>{activity?.truncated ? "Activity for covers shown" : "Recent cover activity"}</Text>
        {recent.length ? (
          <View style={s.activityGrid}>
            {recent.map(({ cover, at, revision }) => (
              <View key={`${cover.id}:${revision ? "revision" : "placed"}`} style={s.activityRow}>
                <View style={s.activityText}>
                  <Text style={s.dealerName}>{coverDealerName(cover)}</Text>
                  <Text style={s.label}>{revision ? "Price changed" : "New cover"} · {detailTime(at)} SAST</Text>
                  {revision ? <Revision revision={revision} /> : null}
                </View>
              </View>
            ))}
          </View>
        ) : <Text style={s.empty}>{x.covers.length ? "No dated cover activity available." : "No cover activity yet."}</Text>}
      </View>
      {!canDecide && !x.canEdit ? <Text style={s.label}>A manager at your dealership can record the outcome.</Text> : null}
      {!x.committed && feed === "Feed ended" && offers.length ? <Text style={s.label}>Existing covers stay open until an outcome is recorded.</Text> : null}
    </Sheet>
  );
}

const s = StyleSheet.create({
  toolbar: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 12 },
  identity: { minWidth: 0, flexShrink: 1, gap: 3 },
  vehicle: { ...heading(700), color: C.white, fontSize: 24, lineHeight: 28 },
  sync: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10 },
  syncStatus: { flexDirection: "row", alignItems: "center", gap: 6 },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: C.green },
  dotBusy: { backgroundColor: C.sky },
  dotFailed: { backgroundColor: C.amber },
  warning: { color: C.amber },
  versionDate: { ...TYPE.textSm, color: C.sand, flexGrow: 1 },
  review: { borderColor: "#5B8C70", borderRadius: radius.nav },
  metrics: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  metric: { flexGrow: 1, flexBasis: 140, minWidth: 0, gap: 6, backgroundColor: C.head,
    borderWidth: 1, borderColor: C.mist, borderRadius: radius.nav, padding: 12 },
  label: { ...TYPE.textSm, color: C.sand },
  status: { ...TYPE.textSm, color: C.sand, textAlign: "center" },
  metricValue: { ...heading(700), fontSize: 29, lineHeight: 34, fontVariant: ["tabular-nums"] },
  workspace: { gap: 12 },
  split: { flexDirection: "row", alignItems: "flex-start" },
  book: { minWidth: 0, gap: 8 },
  bookSplit: { flex: 1 },
  heading: { ...body(700), fontSize: 16, lineHeight: 21, color: C.white },
  dealer: { gap: 3, minWidth: 0 },
  dealerName: { ...body(600), fontSize: 14, lineHeight: 19, color: C.white },
  rank: { ...TYPE.textMd, color: C.sand, fontVariant: ["tabular-nums"] },
  money: { ...heading(600), fontSize: 23, lineHeight: 28, color: C.white, fontVariant: ["tabular-nums"] },
  numeric: { ...body(600), fontSize: 13, lineHeight: 19, color: C.white, fontVariant: ["tabular-nums"] },
  leading: { color: C.green },
  selectedPanel: { width: 280, flexShrink: 0 },
  panel: { gap: 8, padding: 12, borderRadius: radius.nav, backgroundColor: C.head, borderWidth: 1, borderColor: C.mist },
  selectedPrice: { ...heading(700), fontSize: 30, lineHeight: 34, color: C.green },
  contact: { alignSelf: "flex-start", borderRadius: radius.nav },
  activityGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  activityRow: { flexDirection: "row", alignItems: "center", gap: 8, flexGrow: 1, flexBasis: 235,
    padding: 8, borderWidth: 1, borderColor: C.mist, borderRadius: radius.nav, backgroundColor: C.ink },
  activityText: { flex: 1, minWidth: 0, gap: 2 },
  revision: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  empty: { ...TYPE.textSm, color: C.sand, paddingVertical: 8 },
});
