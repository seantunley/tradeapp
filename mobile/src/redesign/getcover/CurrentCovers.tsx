import React, { useState } from "react";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useRouter } from "expo-router";

import { apiFetch } from "@/src/api";
import { STATUS, statusOf } from "../carStatus";
import { heading } from "../fonts";
import { ago, km, plateMatches, rand } from "../format";
import { ListSearch, ListToolbar } from "../ListToolbar";
import { DTable, nextTableSort, sortDate, sortTableRows, type Col, type TableSort } from "../Table";
import { C } from "../tokens";
import { Btn, Empty, Tag } from "../ui";
import { useNow } from "../useNow";
import { useScopedLoad } from "../useScopedLoad";
import { stageOf, titleOf } from "../vehicle/model";
import { useVehicleLayout, VehicleBlock, VehicleBlocks, VehicleBlockSort, VehicleBlockStats, VehicleLayoutSwitch } from "../VehicleBlocks";
import { vehicleIdentityColumns } from "../VehicleIdentityColumns";
import { VEHICLE_PREVIEW_COMPACT_AT, VehicleRowPreview } from "../VehicleRowPreview";
import { feedLeft } from "./model";

type Submission = {
  id: string;
  retracted?: boolean;
  status?: string;
  deal?: { done?: boolean | null };
  mileage?: number | null;
  reference?: string | null;
  license_number?: string | null;
  front_photo?: string | null;
  thumbnail?: string | null;
  open_cover_count?: number | null;
  cover_count?: number | null;
  top_cover_zar?: number | null;
  highest_cover_zar?: number | null;
  last_cover_at?: string | null;
  feed_until?: string | null;
};

const photo = (car: Submission) => car.front_photo || car.thumbnail;
const description = (car: Submission) => [
  car.reference, car.mileage != null ? km(car.mileage).replace(/ /g, "\u00a0") : null,
].filter(Boolean).join(" · ");
const count = (car: Submission) => car.open_cover_count ?? car.cover_count ?? 0;
const highest = (car: Submission) => car.top_cover_zar ?? (car.open_cover_count == null ? car.highest_cover_zar : null);
const coverStatus = (car: Submission) => STATUS[statusOf(car)];

function Status({ car, centered }: { car: Submission; centered?: boolean }) {
  return <Tag large {...coverStatus(car)} style={centered ? s.centeredStatus : undefined} />;
}

export function CurrentCovers({ draftActions }: { draftActions?: React.ReactNode }) {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const now = useNow();
  const compact = width < VEHICLE_PREVIEW_COMPACT_AT;
  const wide = width >= 1360;
  const metric = (minWidth: number, flex: number) => wide ? { minWidth, flex } : { width: minWidth };
  const layout = useVehicleLayout("get-cover");
  const [sort, setSort] = useState<TableSort>();
  const [query, setQuery] = useState("");
  const { data, error, loading, reload } = useScopedLoad(async signal => {
    const mine: Submission[] | { submissions?: Submission[] } | null = await apiFetch("/api/submissions/my", { signal });
    const submissions = Array.isArray(mine) ? mine : mine?.submissions ?? [];
    return submissions.filter(car => !car.retracted && (stageOf(car) === "await" || stageOf(car) === "decide"));
  }, { watch: true });
  const open = (car: Submission) => router.push(`/vehicle/${car.id}` as never);
  const sortBy = (key: string) => setSort(previous => nextTableSort(previous, key));
  const lastCover = (car: Submission) => car.last_cover_at ? ago(car.last_cover_at, now) : "—";
  const feed = (car: Submission) => feedLeft(car.feed_until, now);

  const columns: Col<Submission>[] = [
    { key: "car", label: "Vehicle", flex: 2.8, minWidth: compact ? 136 : 300, sortValue: titleOf, render: car => (
      <VehicleRowPreview photo={photo(car)} title={titleOf(car)} compact={compact}>
        {compact ? <Status car={car} /> : null}
      </VehicleRowPreview>
    ) },
    ...vehicleIdentityColumns<Submission>(car => car, { referenceWidth: compact ? 138 : 152 }),
    { key: "n", label: "Covers", ...metric(64, 0.55), align: "center", sortValue: count, render: car => <Text style={s.figure}>{count(car)}</Text> },
    { key: "hi", label: "Highest cover", ...metric(compact ? 106 : 114, 1), align: "right", sortValue: highest,
      render: car => <Text style={s.figure}>{rand(highest(car))}</Text> },
    { key: "last", label: "Last cover", ...metric(88, 0.8), align: "center", sortValue: car => sortDate(car.last_cover_at), render: lastCover },
    { key: "feed", label: "Live feed", ...metric(compact ? 94 : 100, 0.9), align: "center", sortValue: car => sortDate(car.feed_until), render: feed },
    { key: "st", label: "Status", ...metric(124, 0.95), align: "center", sortValue: car => coverStatus(car).label, render: car => <Status car={car} centered /> },
    { key: "open", label: "", width: compact ? 68 : 84, align: "right", render: car => (
      <Btn label="Open" onPress={() => open(car)} accessibilityLabel={`Open ${titleOf(car)}`} textStyle={s.openText} />
    ) },
  ];
  const term = query.trim().toLowerCase();
  const matches = (data ?? []).filter(car => !term || [titleOf(car), car.reference].join(" ").toLowerCase().includes(term) || plateMatches(car.license_number, term));
  const rows = sortTableRows(matches, columns.find(column => column.key === sort?.key)?.sortValue, sort?.dir);
  const listColumns = columns.filter(column => (wide || column.key !== "last") && (!compact || column.key !== "st"));
  const empty = <Empty text={loading ? "Loading current covers…" : error ? "Couldn't load current covers." : term ? "No current covers match your search." : "No current covers."}>
    {error ? <Btn small label="Retry" onPress={reload} /> : null}
  </Empty>;

  return (
    <View style={s.section}>
      <View style={s.heading}>
        <ListToolbar beforeSearch={draftActions}
          search={<ListSearch value={query} onChangeText={setQuery} placeholder="Search vehicle, plate or reference" testID="current-search" />}
          filters={<>
            <Text accessibilityRole="header" style={s.title}>Current covers</Text>
            {layout.layout === "grid" ? <VehicleBlockSort columns={columns} sort={sort} onChange={setSort} testID="current-block-sort" /> : null}
          </>}>
          <VehicleLayoutSwitch layout={layout.layout} onChange={layout.change} />
        </ListToolbar>
      </View>
      {layout.layout === "grid" ? (
        <VehicleBlocks label="Current covers" rows={rows} rowKey={car => car.id} empty={empty} testID="current-blocks" renderBlock={car => {
          const countdown = feed(car);
          return (
            <VehicleBlock photo={photo(car)} title={titleOf(car)} description={description(car)} plate={car.license_number} action="Open submission"
              titleBadge={<Tag {...coverStatus(car)} />} plateAside={countdown !== "—" ? <Text style={s.blockFeed}>{countdown}</Text> : null}
              onPress={() => open(car)} testID={`current-block-${car.id}`}>
              <VehicleBlockStats items={[
                { label: "Covers", value: count(car) },
                { label: "Top cover", value: rand(highest(car)) },
                { label: "Last cover", value: lastCover(car) },
              ]} />
            </VehicleBlock>
          );
        }} />
      ) : (
        <DTable spacious label="Current covers" columns={listColumns} rows={rows} rowKey={car => car.id} onOpen={open}
          sort={sort} onSort={sortBy} empty={empty} testID="current" />
      )}
    </View>
  );
}

const s = StyleSheet.create({
  section: { flex: 1, minHeight: 0, gap: 10 },
  heading: { marginTop: 8 },
  title: { ...heading(700), fontSize: 24, lineHeight: 28, color: C.white },
  blockFeed: { color: C.sand, fontSize: 12, lineHeight: 18 },
  centeredStatus: { alignSelf: "center" },
  figure: { ...heading(600), fontSize: 22, lineHeight: 27, color: C.white, textAlign: "right", fontVariant: ["tabular-nums"] },
  openText: { fontSize: 15 },
});
