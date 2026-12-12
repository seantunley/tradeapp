import React, { useState } from "react";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useRouter } from "expo-router";

import { readMyVehicles } from "../submissions/readMyVehicles";
import { needsSubmissionCheck, submissionStatusOf, SUBMISSION_STATUS } from "../carStatus";
import { body } from "../fonts";
import { km, rand, VEHICLE_SEARCH_PLACEHOLDER, vehicleMatchesSearch } from "../format";
import { ListSearch } from "../ListToolbar";
import { SubmissionAttention } from "../SubmissionAttention";
import { DTable, nextTableSort, sortDate, sortTableRows, type Col, type TableSort } from "../Table";
import { C } from "../tokens";
import { Btn, Empty, Tag } from "../ui";
import { useNow } from "../useNow";
import { useScopedLoad } from "../useScopedLoad";
import { titleOf } from "../vehicle/model";
import { useVehicleLayout, VehicleBlock, VehicleBlocks, VehicleBlockSort, VehicleBlockStats, VehicleLayoutSwitch } from "../VehicleBlocks";
import { CoverDeadline, CoverVehicle, OpenLabel, activityTime, coverList as row } from "../CoverList";
import type { VehicleListIdentity } from "../VehicleListName";
import { feedLeft } from "./model";

type Submission = VehicleListIdentity & {
  id: string;
  retracted?: boolean;
  status?: string;
  deal?: { done?: boolean | null };
  mileage?: number | null;
  reference?: string | null;
  license_number?: string | null;
  vin?: string | null;
  front_photo?: string | null;
  thumbnail?: string | null;
  open_cover_count?: number | null;
  cover_count?: number | null;
  top_cover_zar?: number | null;
  highest_cover_zar?: number | null;
  last_cover_activity?: "first" | "new" | "raised" | "lowered" | "declined" | "updated" | null;
  last_cover_at?: string | null;
  can_place_cover?: boolean;
  feed_until?: string | null;
};

const photo = (car: Submission) => car.front_photo || car.thumbnail;
const description = (car: Submission) => [
  car.reference, car.mileage != null ? km(car.mileage).replace(/ /g, "\u00a0") : null,
].filter(Boolean).join(" · ");
const count = (car: Submission) => car.open_cover_count ?? car.cover_count ?? 0;
const highest = (car: Submission) => car.top_cover_zar ?? (car.open_cover_count == null ? car.highest_cover_zar : null);
const coverStatus = (car: Submission) => SUBMISSION_STATUS[submissionStatusOf(car)];

const activity = { first: "First cover", new: "New cover", raised: "Price raised", lowered: "Price lowered", declined: "Cover declined", updated: "Cover updated" };

export function CurrentCovers() {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const now = useNow();
  const compact = width < 1360;
  const layout = useVehicleLayout("get-cover");
  const [sort, setSort] = useState<TableSort | undefined>({ key: "feed", dir: 1 });
  const [query, setQuery] = useState("");
  const { data, error, loading, reload } = useScopedLoad(async (signal, auto) => {
    const mine = await readMyVehicles(signal, auto);
    const rows = (mine.submissions as Submission[]).filter(car => !car.retracted && submissionStatusOf(car) === "progress");
    return { rows, version: mine.changeVersion };
  }, { watch: true, skipUnchanged: true, clearOnDenied: true, versionOf: result => result.version });
  const open = (car: Submission) => router.push(`/vehicle/${car.id}` as never);
  const sortBy = (key: string) => setSort(previous => nextTableSort(previous, key));
  const feed = (car: Submission) => feedLeft(car.feed_until, now);

  const columns: Col<Submission>[] = [
    { key: "car", label: "Vehicle", flex: 3.15, minWidth: compact ? 252 : 325, sortValue: titleOf, render: car => (
      <CoverVehicle target="submissions" car={car} plate={car.license_number} photo={photo(car)} compact={compact}>
        {needsSubmissionCheck(car) ? <SubmissionAttention /> : null}
      </CoverVehicle>
    ) },
    { key: "feed", label: "Time left", minWidth: 92, sortValue: car => sortDate(car.feed_until),
      render: car => <CoverDeadline until={car.feed_until} now={now} ended={car.can_place_cover === false} /> },
    { key: "activity", label: "Last activity", minWidth: 100, flex: 1.25, sortValue: car => sortDate(car.last_cover_at),
      render: car => <View style={row.stack}>
        <Text style={row.strong}>{car.last_cover_activity ? activity[car.last_cover_activity] : car.last_cover_at || count(car) ? "Cover received" : "Awaiting cover"}</Text>
        {car.last_cover_at ? <Text style={row.secondary}>{activityTime(car.last_cover_at, now)}</Text> : null}
      </View> },
    { key: "n", label: "Open covers", minWidth: compact ? 78 : 102, align: "center", sortValue: count,
      render: car => <Text style={row.amount}>{count(car)}</Text> },
    { key: "hi", label: "Highest", minWidth: 86, align: "right", sortValue: highest,
      render: car => <Text style={row.amount}>{rand(highest(car))}</Text> },
    { key: "open", label: "", width: 82, render: () => <OpenLabel /> },
  ];
  const term = query.trim();
  const matches = (data?.rows ?? []).filter(car => vehicleMatchesSearch(term, titleOf(car), car));
  const rows = sortTableRows(matches, columns.find(column => column.key === sort?.key)?.sortValue, sort?.dir);
  const empty = <Empty text={loading ? "Loading current valuations…" : error ? "Couldn't load current valuations." : term ? "No current valuations match your search." : "No current valuations."}>
    {error ? <Btn small label="Retry" onPress={reload} /> : null}
  </Empty>;

  return (
    <View style={s.section}>
      <View style={s.heading}>
        <Text accessibilityRole="header" style={s.title}>Current valuations</Text>
        {layout.layout === "grid" ? <VehicleBlockSort columns={columns} sort={sort} onChange={setSort} testID="current-block-sort" /> : null}
        <View style={s.tools}>
          <View style={{ width: compact ? 198 : 214 }}><ListSearch fluid value={query} onChangeText={setQuery} placeholder="Search your vehicles"
            accessibilityLabel={VEHICLE_SEARCH_PLACEHOLDER} testID="current-search" /></View>
          <VehicleLayoutSwitch layout={layout.layout} onChange={layout.change} accent={C.white} />
          <Btn small kind="graphite" label="All valuations" icon="external" onPress={() => router.push("/submissions")} testID="all-valuations" />
        </View>
      </View>
      {layout.layout === "grid" ? (
        <VehicleBlocks label="Current valuations" rows={rows} rowKey={car => car.id} empty={empty} testID="current-blocks" renderBlock={car => {
          const countdown = feed(car);
          return (
            <VehicleBlock photo={photo(car)} vehicle={car} fallback={car.reference ?? undefined} description={description(car)} plate={car.license_number} action="Open valuation"
              titleBadge={<Tag {...coverStatus(car)} />} plateAside={countdown !== "—" ? <Text style={s.blockFeed}>{countdown}</Text> : null}
              onPress={() => open(car)} testID={`current-block-${car.id}`}>
              <VehicleBlockStats items={[
                { label: "Covers", value: count(car) },
                { label: "Highest cover", value: rand(highest(car)) },
              ]} />
              {needsSubmissionCheck(car) ? <SubmissionAttention /> : null}
            </VehicleBlock>
          );
        }} />
      ) : (
        <DTable vehicleRows label="Current valuations" columns={columns} rows={rows} rowKey={car => car.id} onOpen={open}
          sort={sort} onSort={sortBy} empty={empty} testID="current" />
      )}
    </View>
  );
}

const s = StyleSheet.create({
  section: { flex: 1, minHeight: 0, gap: 10 },
  heading: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 10 },
  tools: { flexDirection: "row", marginLeft: "auto", alignItems: "center", gap: 8 },
  title: { ...body(700), fontSize: 18, lineHeight: 28, color: C.white },
  blockFeed: { color: C.sand, fontSize: 12, lineHeight: 18 },
});
