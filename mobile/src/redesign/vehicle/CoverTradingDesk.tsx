import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SUBMISSION_STATUS } from "../carStatus";
import { Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import Constants from "expo-constants";

import { parseTime, sastLocaleDateString } from "@/src/utils/sast";
import { body, heading, TYPE } from "../fonts";
import { rand, signed } from "../format";
import { ScrollRegion } from "../ScrollRegion";
import { Sheet } from "../Sheet";
import { C, radius } from "../tokens";
import { Btn } from "../ui";
import { useChangeWatch } from "../useChangeWatch";
import { coverEvents, offerAge, type CoverEvent } from "./coverActivity";
import { detailTime, feedCountdown } from "./desktopModel";
import { isOpen, openCovers, type Cover } from "./model";
import type { VehicleScreen } from "./useVehicleScreen";
import { coverAgentName, coverDealerName, coverStatus } from "./view";

function Metric({ label, value, detail, tone = C.white }: { label: string; value: string | number; detail?: string; tone?: string }) {
  return <View style={s.metric}>
    <Text style={s.label}>{label}</Text>
    <Text style={[s.metricValue, { color: tone }]}>{value}</Text>
    {detail ? <Text style={s.label}>{detail}</Text> : null}
  </View>;
}

const eventTime = (event: CoverEvent) => new Date(event.at).toISOString();
const eventLabel = { placed: "Cover placed", raised: "Cover raised", reduced: "Cover reduced" } as const;
const eventColor = { placed: C.sky, raised: C.green, reduced: C.amber } as const;
const ACTIVITY_PAGE = 15;

function AgentName({ cover }: { cover: Cover }) {
  const agent = coverAgentName(cover);
  return agent ? <Text style={s.label} testID={`desk-agent-${cover.id}`}>{agent}</Text> : null;
}

export function CoverTradingDesk({ x, open, now, onClose, onContact, initialCoverId }: {
  x: VehicleScreen; open: boolean; now: number; onClose: () => void; onContact: (cover: Cover) => void; initialCoverId?: string;
}) {
  const { width, height } = useWindowDimensions();
  const split = width >= 1070;
  const [selectedId, setSelectedId] = useState<string | null>(initialCoverId ?? null);
  const [selectedEvent, setSelectedEvent] = useState<string | null>(null);
  const [activityLimit, setActivityLimit] = useState(ACTIVITY_PAGE);
  const [sync, setSync] = useState<{ busy: boolean; last: string | null; message: string | null }>({ busy: false, last: null, message: null });
  const sequence = useRef(0);
  const { loadCoverOffers, loadSub, totalCoverOffers } = x.v;
  const activity = useMemo(() => coverEvents(x.covers), [x.covers]);

  const refresh = useCallback(async () => {
    const request = ++sequence.current;
    setSync(previous => ({ ...previous, busy: true }));
    const [covers, vehicle] = await Promise.allSettled([loadCoverOffers(true), loadSub()]);
    const coversCurrent = covers.status === "fulfilled" && covers.value === true;
    const vehicleCurrent = vehicle.status === "fulfilled" && vehicle.value === true;
    const message = coversCurrent && vehicleCurrent ? null : coversCurrent ? "Covers updated · vehicle refresh failed"
      : vehicleCurrent ? "Vehicle updated · covers refresh failed" : "Vehicle and covers refresh failed";
    if (request === sequence.current) {
      setSync(previous => ({ busy: false, last: message ? previous.last : new Date().toISOString(), message }));
    }
  }, [loadCoverOffers, loadSub]);
  useEffect(() => {
    if (!open) return;
    let active = true;
    queueMicrotask(() => { if (active) void refresh(); });
    return () => { active = false; sequence.current += 1; };
  }, [open, refresh]);
  useChangeWatch(() => { if (!x.outcome.saving) void refresh(); }, open);

  const offers = x.committed ? [] : openCovers(x.covers);
  const lead = offers[0];
  const selected = x.covers.find(cover => cover.id === selectedId) ?? lead ?? x.covers[0];
  const trade = x.tu.trade;
  const tradeLabel = x.tu.estimate ? "Estimated trade" : "Trade value";
  const canDecide = x.canEdit && !x.committed && x.stage === "decide";
  const canReview = !!selected && canDecide && isOpen(selected);
  const feed = feedCountdown(x.sub?.feed_until, now);
  const updating = sync.busy || x.outcome.saving;
  const status = (c: Cover) => c.status === "expired" ? "Expired" : coverStatus(c, x.sub?.deal).text;
  const summary = x.coverActivity;
  const selectedChange = selected && activity.find(event => event.cover.id === selected.id && event.kind !== "placed");
  const selectedPlacement = selected && activity.find(event => event.cover.id === selected.id && event.kind === "placed");
  const incomplete = summary?.truncated || (typeof totalCoverOffers === "number" && totalCoverOffers > x.covers.length);
  const workspaceHeight = Math.min(440, Math.max(300, height * 0.45));
  const version = Constants.expoConfig?.version;
  const date = sastLocaleDateString(now, "en-GB", { day: "numeric", month: "short", year: "numeric" });
  function timing(date: string | null | undefined, uncertain: boolean | undefined) {
    const at = parseTime(date)?.getTime();
    return at == null ? { value: uncertain ? "Unknown" : summary ? "None yet" : "—" }
      : { value: offerAge(at, now), detail: `${detailTime(date)} SAST` };
  }

  return (
    <Sheet open={open} onClose={onClose} title="Cover trading desk" width={1360} accent={C.green} icon="giveCover" testID="cover-trading-desk"
      actions={<>
        <Text style={s.versionDate} testID="desk-version-date">{[version && `TradeApp v${version}`, `${date} · SAST`].filter(Boolean).join("  ·  ")}</Text>
        {selected?.agent_phone?.trim() ? (
          <Btn kind="graphite" icon="phone" iconColor={C.sky} label="Contact dealer" onPress={() => onContact(selected)} testID="desk-contact" />
        ) : null}
        {canDecide ? <>
          <Btn kind="graphite" icon="info" iconColor={C.amber} label={SUBMISSION_STATUS.nodeal.label} disabled={updating} onPress={x.sheet.noDeal} testID="desk-no-deal" />
          <Btn kind="graphite" icon="check" iconColor={C.green} label={canReview && selected ? `Review sale · ${coverDealerName(selected)} · ${rand(selected.price_zar)}` : "Review sale"}
            style={s.review} disabled={updating} testID="desk-review-sale" onPress={() => canReview && selected ? x.sheet.recordCover(selected) : x.sheet.record()} />
        </> : null}
      </>}>
      <View style={s.toolbar}>
        <View style={s.identity}>
          <Text style={s.vehicle}>{x.title}</Text>
          <Text style={s.label}>{[x.reference, x.committed ? x.statusBadge.label : feed].filter(Boolean).join(" · ")}</Text>
        </View>
        <View style={s.sync}>
          <View style={s.syncStatus} role="status" testID="desk-sync-status">
            <View style={[s.dot, sync.message && s.dotFailed, sync.busy && s.dotBusy]} />
            <Text style={[s.label, sync.message && s.warning]}>{sync.busy ? "Checking vehicle and covers…" : sync.message ?? (
              sync.last ? `Synced ${detailTime(sync.last)}` : "Waiting for first refresh")}</Text>
          </View>
          <Btn small kind="graphite" icon="history" label="Refresh" disabled={updating} onPress={() => void refresh()} testID="desk-refresh" />
        </View>
      </View>

      <View style={s.metrics}>
        <Metric label="Highest cover" value={lead ? rand(lead.price_zar) : "—"} tone={C.green}
          detail={`${offers.length} cover${offers.length === 1 ? "" : "s"} received${incomplete ? " shown" : ""}`} />
        <Metric label={summary?.placement_incomplete ? "Latest known new cover" : "Last new cover"}
          {...timing(summary?.latest_placed_at, summary?.placement_incomplete)} />
        <Metric label={summary?.revision_incomplete ? "Latest known price change" : "Last price change"}
          {...timing(summary?.latest_revision_at, summary?.revision_incomplete)} />
        <Metric label={tradeLabel} value={trade == null ? "—" : rand(trade)} tone={x.tu.estimate ? C.amber : C.white} />
      </View>

      <View style={[s.workspace, split && [s.split, { height: workspaceHeight }]]}>
        <View style={[s.panel, split && s.timelineWide]} testID="desk-offer-activity">
          <View style={s.panelHead}>
            <Text style={s.heading}>Offer timeline</Text>
            <Text style={s.label}>Newest first · SAST</Text>
          </View>
          {incomplete ? <Text style={s.label}>Timeline for {x.covers.length} of {totalCoverOffers} covers. Timing figures include all covers.</Text> : null}
          {activity.length ? (
            <ScrollRegion style={split ? s.scrollingPanel : { maxHeight: workspaceHeight }} testID="desk-timeline-scroll">
              {activity.slice(0, activityLimit).map(event => (
                <Pressable key={event.key} accessibilityRole="button" accessibilityState={{ selected: event.key === selectedEvent }}
                  aria-pressed={event.key === selectedEvent} onPress={() => { setSelectedId(event.cover.id); setSelectedEvent(event.key); }}
                  style={({ hovered }) => [s.activityRow, hovered && s.hover, event.key === selectedEvent && s.selectedEvent]} testID={`desk-event-${event.cover.id}-${event.kind}`}>
                  <Text style={s.eventTime}>{detailTime(eventTime(event))}</Text>
                  <View style={[s.dot, { backgroundColor: eventColor[event.kind] }]} />
                  <View style={s.activityText}>
                    <Text style={s.dealerName}>{coverDealerName(event.cover)}</Text>
                    <AgentName cover={event.cover} />
                    <Text style={s.label}>{eventLabel[event.kind]}</Text>
                  </View>
                  <View style={s.eventValues}>
                    {event.previous != null ? <Text style={s.previousPrice}>{rand(event.previous)}</Text> : null}
                    <Text style={[s.numeric, { color: eventColor[event.kind] }]}>{event.amount == null ? "Price unavailable" : rand(event.amount)}</Text>
                  </View>
                </Pressable>
              ))}
              {activity.length > activityLimit ? (
                <View style={s.more}>
                  <Btn small kind="graphite" label="Show earlier activity" onPress={() => setActivityLimit(n => n + ACTIVITY_PAGE)} />
                </View>
              ) : null}
            </ScrollRegion>
          ) : <Text style={s.empty}>No dated cover activity yet.</Text>}
        </View>
        <View style={[s.panel, split && s.sidebarWide]} testID="desk-selected-cover">
          <ScrollRegion style={split ? s.scrollingPanel : { maxHeight: workspaceHeight }} contentContainerStyle={s.sidebarContent}>
            <View style={s.selectedDetails}>
              <Text style={s.label}>{selected?.id && selected.id === lead?.id ? "Leading offer" : "Selected cover"}</Text>
              {selected ? <>
                <Text style={s.heading} testID="desk-selected-dealer">{coverDealerName(selected)}</Text>
                <AgentName cover={selected} />
                <Text style={s.label}>Current cover</Text>
                <Text style={s.selectedPrice}>{rand(selected.price_zar)}</Text>
                {trade != null ? <Text style={s.label}>{signed(selected.price_zar - trade)} vs {x.tu.estimate ? "estimated trade" : "trade"}</Text> : null}
                <Text style={s.label}>{status(selected)} · Placed {detailTime(selected.created_at)}</Text>
                {selectedPlacement?.amount != null && selectedChange ? (
                  <Text style={s.label}>Original offer {rand(selectedPlacement.amount)}</Text>
                ) : null}
                {selectedChange && selectedChange.amount != null && selectedChange.previous != null ? (
                  <Text style={[s.label, { color: eventColor[selectedChange.kind] }]}>
                    {signed(selectedChange.amount - selectedChange.previous)} at {detailTime(eventTime(selectedChange))}
                  </Text>
                ) : null}
                {selected.price_history_incomplete ? <Text style={s.label}>Price history incomplete</Text> : null}
                {selected.agent_phone?.trim() ? null : <Text style={s.label}>No phone on file</Text>}
              </> : <Text style={s.empty}>Select a cover to see the dealer and offer details.</Text>}
            </View>
            <View style={s.panelHead}>
              <Text style={s.heading}>{x.committed ? "Recorded covers" : "Open covers"}</Text>
              <Text style={s.label}>Highest first</Text>
            </View>
            <View testID="desk-covers">
              {(x.committed ? x.covers : offers).map((cover, index) => (
                <Pressable key={cover.id} accessibilityRole="button" accessibilityState={{ selected: cover.id === selected?.id }}
                  onPress={() => { setSelectedId(cover.id); setSelectedEvent(null); }} style={({ hovered }) => [s.offerRow, hovered && s.hover]}
                  testID={`desk-covers-row-${cover.id}`}>
                  <Text style={s.rank}>{index + 1}</Text>
                  <View style={s.activityText}>
                    <Text style={[s.dealerName, cover.id === selected?.id && s.leading]}>{coverDealerName(cover)}</Text>
                    <AgentName cover={cover} />
                    <Text style={s.label}>{x.committed ? status(cover) : `Placed ${detailTime(cover.created_at)}`}</Text>
                  </View>
                  <Text style={s.numeric}>{rand(cover.price_zar)}</Text>
                </Pressable>
              ))}
              {!(x.committed ? x.covers.length : offers.length) ? <Text style={s.empty}>No {x.committed ? "recorded" : "open"} covers.</Text> : null}
            </View>
          </ScrollRegion>
        </View>
      </View>
      {!canDecide && !x.canEdit ? <Text style={s.label}>A manager at your dealership can record the outcome.</Text> : null}
      {!x.committed && feed === "Covers closed" && offers.length ? <Text style={s.label}>Existing covers stay open until an outcome is recorded.</Text> : null}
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
  metricValue: { ...heading(700), fontSize: 29, lineHeight: 34, fontVariant: ["tabular-nums"] },
  workspace: { gap: 12 },
  split: { flexDirection: "row", alignItems: "stretch" },
  timelineWide: { flex: 1 },
  sidebarWide: { width: 360, flexShrink: 0 },
  scrollingPanel: { flex: 1, minHeight: 0 },
  sidebarContent: { gap: 8 },
  selectedDetails: { gap: 6, paddingBottom: 12, borderBottomWidth: 1, borderColor: C.mist },
  heading: { ...body(700), fontSize: 16, lineHeight: 21, color: C.white },
  dealerName: { ...body(600), fontSize: 14, lineHeight: 19, color: C.white },
  rank: { ...TYPE.textMd, color: C.sand, fontVariant: ["tabular-nums"] },
  numeric: { ...body(600), fontSize: 13, lineHeight: 19, color: C.white, fontVariant: ["tabular-nums"] },
  leading: { color: C.green },
  panel: { gap: 8, padding: 12, borderRadius: radius.nav, backgroundColor: C.head, borderWidth: 1, borderColor: C.mist },
  selectedPrice: { ...heading(700), fontSize: 30, lineHeight: 34, color: C.green },
  panelHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  activityRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, rowGap: 5,
    minHeight: 62, paddingHorizontal: 8, paddingVertical: 10, borderTopWidth: 1, borderColor: C.mist },
  eventTime: { ...TYPE.textSm, color: C.paper, width: 156, fontVariant: ["tabular-nums"] },
  eventValues: { flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center", justifyContent: "flex-end" },
  previousPrice: { ...TYPE.textSm, color: C.sand, textDecorationLine: "line-through" },
  offerRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 6, paddingVertical: 8,
    borderTopWidth: 1, borderColor: C.mist },
  more: { paddingTop: 8, alignItems: "flex-start" },
  hover: { backgroundColor: C.slate },
  selectedEvent: { backgroundColor: C.greenTint },
  activityText: { flex: 1, minWidth: 0, gap: 2 },
  empty: { ...TYPE.textSm, color: C.sand, paddingVertical: 8 },
});
