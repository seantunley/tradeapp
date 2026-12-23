import React, { useState } from "react";
import { Image, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { useRouter } from "expo-router";
import Constants from "expo-constants";

import { carValues } from "@/src/features/vehicle/tuAnswer";
import { manualMonitoring } from "@/src/features/operations/economy";
import { sastLocaleDateString } from "@/src/utils/sast";
import { body, heading, TYPE } from "../fonts";
import { plateMatches, rand, signed } from "../format";
import { Hatch } from "../Hatch";
import { ListSearch } from "../ListToolbar";
import { ScrollRegion } from "../ScrollRegion";
import { Sheet } from "../Sheet";
import { C, radius } from "../tokens";
import { Btn, Callout, Chip, Chips, Empty, Tag } from "../ui";
import { useScopedLoad } from "../useScopedLoad";
import { VehicleListName } from "../VehicleListName";
import { deadlineRows, duration, loadFeedDeadlines, type DeadlineGroup, type DeadlineRow } from "./feedDeadlines";
import { giveVehicleIdentity } from "./filters";
import { carTitle } from "./OpenCar";
import { detailTime } from "../vehicle/desktopModel";

const groups: { key: DeadlineGroup; label: string }[] = [
  { key: "soon", label: "Next 24 hours" }, { key: "later", label: "Closing later" },
  { key: "off", label: "Covers closed · cover standing" }, { key: "unknown", label: "Timing or status unavailable" },
  { key: "history", label: "Cover history" },
];
const filters = [{ key: "all", label: "All" }, { key: "standing", label: "Standing" }, { key: "history", label: "History" }] as const;
const fullTime = (value?: number) => value == null ? "—" : detailTime(new Date(value).toISOString());

function feedLabel(row: DeadlineRow) {
  if (row.earlyClose) return "Closed early";
  if (row.left == null) return "Closing time unavailable";
  return row.left > 0 ? `${duration(row.left)} left` : "Covers closed";
}

function OfferStatus({ row }: { row: DeadlineRow }) {
  if (row.standing) return <Tag label="Standing" tone="green" />;
  if (row.group === "unknown") return <Tag label="Check status" tone="dim" />;
  const status = row.car.my_cover.status;
  if (status === "cancelled") return <View style={s.cancelled}>{/* as Covers given says it: the car may take a new cover (#1499) */}
    <Tag label="Cancelled" tone="dim" />
    <Text style={s.label}>Vehicle changed</Text>
  </View>;
  return <Tag label={status === "accepted" ? "Accepted" : status === "declined" ? "Declined" : status === "expired" ? "Expired" : "Closed"}
    tone={status === "accepted" ? "green" : status === "declined" ? "red" : "dim"} />;
}

function Metric({ label, value, note, colour }: { label: string; value: string; note: string; colour?: string }) {
  return <View style={s.metric}>
    <Text style={s.label}>{label}</Text>
    <Text style={[s.figure, colour ? { color: colour } : null]}>{value}</Text>
    <Text style={s.label}>{note}</Text>
  </View>;
}

function DeadlineCard({ row, selected, onSelect }: { row: DeadlineRow; selected: boolean; onSelect: () => void }) {
  const { car } = row;
  const timeLabel = row.earlyClose ? "Scheduled close" : row.left != null && row.left <= 0 ? "Closed" : "Covers close";
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ selected }} onPress={onSelect}
      style={({ hovered }) => [s.row, hovered && s.hover, selected && s.selectedRow]} testID={`feed-deadline-row-${car.id}`}>
      <View style={s.car}>
        <View style={s.photo} aria-hidden>
          {car.thumbnail ? <Image source={{ uri: car.thumbnail }} style={StyleSheet.absoluteFill} resizeMode="cover" /> : <Hatch />}
        </View>
        <View style={s.carText}>
          <VehicleListName vehicle={giveVehicleIdentity(car)} small />
          <Text style={s.label}>{[car.reference, car.dealership_province].filter(Boolean).join(" · ")}</Text>
        </View>
      </View>
      <Text style={s.amount}>{rand(car.my_cover.price_zar)}</Text>
      <View style={s.placed}>
        <Text style={s.label}>Placed</Text>
        <Text style={s.value}>{detailTime(car.my_cover.created_at)}</Text>
      </View>
      <View style={s.deadline}>
        <Text style={[s.value, row.group === "soon" && s.expiring]}>{feedLabel(row)}</Text>
        <Text style={s.label}>{timeLabel} · {fullTime(row.end)}</Text>
        <Text style={s.label}>Time open for covers · {duration(row.elapsed)}</Text>
      </View>
      <View style={s.status}><OfferStatus row={row} /></View>
    </Pressable>
  );
}

function CoverDetails({ row, onView, wide, height }: { row: DeadlineRow; onView: () => void; wide: boolean; height: number }) {
  const { car } = row;
  const values = carValues(car);
  const trade = values.trade;
  const facts = [
    ["First placed", detailTime(car.my_cover.created_at)],
    ...(car.my_cover.updated_at && car.my_cover.updated_at !== car.my_cover.created_at
      ? [["Last updated", detailTime(car.my_cover.updated_at)]] : []),
    ["Time open for covers", duration(row.elapsed)],
    [row.earlyClose ? "Scheduled close" : "Covers close", fullTime(row.end)],
  ];
  return (
    <View style={[s.panel, wide && s.selectedWide, { height }]} testID="feed-deadline-selected">
      <ScrollRegion style={s.detailScroll} contentContainerStyle={s.detailContent}>
        <View style={s.controlRow}><Text style={s.label}>Selected cover</Text><OfferStatus row={row} /></View>
        <Text style={s.heading}>{carTitle(car)}</Text>
        <Text style={[s.figure, s.green]}>{rand(car.my_cover.price_zar)}</Text>
        {trade == null ? null : (
          <Text style={s.label}>{signed(car.my_cover.price_zar - trade)} vs {values.estimate ? "estimated trade" : "trade value"}</Text>
        )}
        {facts.map(([label, value]) => <View key={label} style={s.fact}><Text style={s.label}>{label}</Text><Text style={s.value}>{value}</Text></View>)}
        {row.standing && row.group === "off" ? <Text style={s.label}>Your cover stays open until an outcome is recorded.</Text> : null}
      </ScrollRegion>
      <Btn small kind="graphite" icon="eye" iconColor={C.green} label="View cover" onPress={onView} testID="feed-deadline-view-cover" />
    </View>
  );
}

function DeadlinesContent({ now, onClose, desk }: { now: number; onClose: () => void; desk: boolean }) {
  const router = useRouter();
  const { width, height } = useWindowDimensions();
  const { data, loading, error, reload } = useScopedLoad(signal => loadFeedDeadlines(signal, desk), {
    watch: !desk || !manualMonitoring(), clearOnDenied: desk,
  });
  const [filter, setFilter] = useState<typeof filters[number]["key"]>("all");
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string>();
  const all = data ? deadlineRows(data, now) : [];
  const openCovers = all.filter(row => row.standing);
  const soon = openCovers.filter(row => row.group === "soon");
  const postFeed = openCovers.filter(row => row.group === "off");
  const accepted = all.filter(row => row.car.my_cover.status === "accepted");
  const total = (rows: DeadlineRow[]) => rand(rows.reduce((n, row) => n + row.car.my_cover.price_zar, 0));
  const count = (rows: DeadlineRow[]) => rows.length + (data?.truncated ? "+" : "");
  const counts = { all: all.length, standing: openCovers.length, history: all.filter(row => row.group === "history").length };
  const term = search.trim().toLowerCase();
  const visible = all.filter(row => (filter === "all" || (filter === "standing" ? row.standing : row.group === "history"))
    && (!term || [carTitle(row.car), row.car.reference, row.car.dealership_province].join(" ").toLowerCase().includes(term)
      || plateMatches(row.car.license_number, term)));
  const selected = visible.find(row => row.id === selectedId) ?? groups.flatMap(group => visible.filter(row => row.group === group.key))[0];
  const wide = width >= 1120;
  const panelHeight = Math.min(420, Math.max(356, height * 0.45));

  return <>
    {error ? <Callout lead="Cover deadlines couldn’t be refreshed" testID="feed-deadline-error">
      <Btn small kind="graphite" label="Retry" onPress={reload} />
    </Callout> : null}
    {data ? <>
      <View style={s.metrics}>
        <Metric label="Standing cover value" value={total(openCovers)} note={`${count(openCovers)} awaiting an outcome`} colour={C.green} />
        <Metric label="Closing for covers in 24h" value={count(soon)} note={`${total(soon)} in standing covers`} colour={C.amber} />
        <Metric label="Standing after covers closed" value={count(postFeed)} note={`${total(postFeed)} still open`} />
        <Metric label="Accepted covers" value={String(accepted.length)} note={`${total(accepted)} across retained history`} />
      </View>
      {data.truncated ? <Text style={s.label}>Standing counts and values cover the available results. Some cover statuses are unavailable.</Text> : null}
      {data.historyTruncated ? <Text style={s.label}>Only the latest 1 000 historical covers are included.</Text> : null}
      <View style={s.controlRow}>
        <View role="group" accessibilityLabel="Cover status"><Chips>
          {filters.map(item => <Chip key={item.key} label={`${item.label} · ${counts[item.key]}`} on={filter === item.key}
            onPress={() => setFilter(item.key)} testID={`feed-deadline-filter-${item.key}`} />)}
        </Chips></View>
        <ListSearch value={search} onChangeText={setSearch} placeholder="Search vehicle, plate or TA number" testID="feed-deadline-search" />
      </View>
      {visible.length ? (
        <View style={[s.layout, wide && s.split]}>
          <ScrollRegion style={[s.groups, wide ? [s.groupsWide, { height: panelHeight }] : { maxHeight: panelHeight }]}
            contentContainerStyle={s.groupSpace} testID="feed-deadlines-scroll">
            {groups.map(group => {
              const rows = visible.filter(row => row.group === group.key);
              return rows.length ? (
                <View key={group.key} style={s.group} testID={`feed-deadlines-${group.key}`}>
                  <Text style={s.groupHeading} accessibilityRole="header">{group.label} · {rows.length}</Text>
                  {rows.map(row => <DeadlineCard key={row.id} row={row} selected={row.id === selected?.id} onSelect={() => setSelectedId(row.id)} />)}
                </View>
              ) : null;
            })}
          </ScrollRegion>
          {selected ? <CoverDetails row={selected} wide={wide} height={panelHeight}
            onView={() => { onClose(); router.push(desk ? { pathname: "/cover/[id]", params: { id: selected.car.id, from: "trading-desk" } }
              : `/cover/${selected.car.id}` as never); }} /> : null}
        </View>
      ) : <Empty text={search || filter !== "all" ? "No covers match these filters." : "Your placed covers will appear here."} />}
    </> : loading ? <Text style={s.label}>Loading your covers…</Text> : null}
  </>;
}

export function FeedDeadlinesSheet({ open, onClose, now, desk = false }: { open: boolean; onClose: () => void; now: number; desk?: boolean }) {
  const date = sastLocaleDateString(now, "en-GB", { day: "numeric", month: "short", year: "numeric" });
  const version = Constants.expoConfig?.version;
  return (
    <Sheet open={open} onClose={onClose} title="Cover deadlines" width={1420} accent={C.amber} icon="clock" testID="feed-deadlines"
      actions={<Text style={s.footer}>{[version && `TradeApp v${version}`, date, "SAST"].filter(Boolean).join(" · ")}</Text>}>
      {open ? <DeadlinesContent now={now} onClose={onClose} desk={desk} /> : null}
    </Sheet>
  );
}

const s = StyleSheet.create({
  metrics: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  metric: { flex: 1, minWidth: 164, gap: 4, padding: 12, borderWidth: 1, borderColor: C.mist, borderRadius: radius.nav, backgroundColor: C.head },
  figure: { ...heading(700), fontSize: 28, lineHeight: 34, color: C.white, fontVariant: ["tabular-nums"] },
  label: { ...TYPE.textSm, color: C.sand },
  value: { ...body(600), fontSize: 13, lineHeight: 19, color: C.white },
  heading: { ...body(700), fontSize: 16, lineHeight: 21, color: C.white },
  controlRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 },
  layout: { gap: 12 },
  split: { flexDirection: "row", alignItems: "flex-start" },
  groups: { minWidth: 0 },
  groupsWide: { flex: 1 },
  groupSpace: { gap: 8 },
  selectedWide: { width: 284, flexShrink: 0 },
  group: { backgroundColor: C.head, borderWidth: 1, borderColor: C.mist, borderRadius: radius.nav, overflow: "hidden" },
  groupHeading: { ...body(700), fontSize: 15, lineHeight: 20, color: C.white, paddingHorizontal: 10, paddingVertical: 8 },
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10, minHeight: 70,
    paddingHorizontal: 10, paddingVertical: 8, borderTopWidth: 1, borderColor: C.mist },
  hover: { backgroundColor: C.slate },
  selectedRow: { backgroundColor: C.greenTint },
  car: { flexGrow: 2, flexBasis: 238, flexDirection: "row", alignItems: "center", minWidth: 192, gap: 8 },
  carText: { flex: 1, minWidth: 0, gap: 2 },
  photo: { position: "relative", width: 64, height: 40, borderRadius: radius.nav, overflow: "hidden", backgroundColor: C.slate },
  amount: { ...heading(600), fontSize: 22, lineHeight: 26, color: C.white, width: 94, textAlign: "right" },
  placed: { flexGrow: 1, flexBasis: 135, gap: 2 },
  deadline: { flexGrow: 1, flexBasis: 165, gap: 1 },
  status: { width: 102, alignItems: "flex-start" },
  cancelled: { alignItems: "flex-start", gap: 2 },
  expiring: { color: C.amber },
  panel: { gap: 10, padding: 12, borderWidth: 1, borderColor: C.mist, borderRadius: radius.nav, backgroundColor: C.head },
  detailScroll: { flex: 1, minHeight: 0 },
  detailContent: { gap: 10 },
  green: { color: C.green },
  fact: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", gap: 6, borderTopWidth: 1, borderColor: C.mist, paddingTop: 7 },
  footer: { ...TYPE.textSm, color: C.sand, flexGrow: 1 },
});
