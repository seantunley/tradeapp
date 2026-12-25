/**
 * Deal outcomes (#627): the dealership's cars from the last 90 days, by submission status, with
 * the deal-done share of the answered ones. Phone cards and the desktop table use the same buckets.
 *
 * Behaviour is the classic screen's (retired for dealers; admins keep theirs), read a page at a time (#1444):
 * `?bucket=` picks the first chip, pending cars are left out of the percentages, a row opens the car (where the
 * outcome can be changed). Every row shows the valuation's recorded value; there is no profit (#833).
 */
import React, { useState } from "react";
import { Image, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";

import { SUBMISSION_STATUS } from "../carStatus";
import { heading, TYPE } from "../fonts";
import { dayMonthYear, km, rand } from "../format";
import { Page, PageControls, PageHead, PhoneListPage } from "../Page";
import { useListWindow } from "../submissions/useListWindow";
import { DTable, nextTableSort, sortDate, type Col, type TableSort } from "../Table";
import { VALUATION_TIP } from "../keyTerms";
import { NavIcon } from "../NavIcon";
import { phone as p, PhoneCard } from "../Phone";
import { PhoneFilters } from "../PhoneFilters";
import { C, HOME, radius, useDesk } from "../tokens";
import { Back, Btn, Chip, Chips, Empty, Tag, TextLink } from "../ui";
import { useScopeKey } from "../useScopeKey";
import { ListPhoto, listPicture, type ListPicture } from "../ListPhoto";
import { ListSearch, ListToolbar } from "../ListToolbar";
import { titleOf } from "../vehicle/model";
import { useVehicleLayout, VehicleBlock, VehicleBlocks, VehicleBlockSort, VehicleBlockStats, VehicleLayoutSwitch } from "../VehicleBlocks";
import { vehicleIdentityColumns } from "../VehicleIdentityColumns";
import { CoverStatus, CoverVehicle, OpenLabel, coverList } from "../CoverList";
import { VehicleListName } from "../VehicleListName";

export type OutcomeRow = {
  id: string; reference?: string; license_number?: string | null; make_name?: string; model_name?: string; derivative_name?: string; year?: number; mileage?: number;
  price?: number | null; priced_at?: string | null; front_photo?: string | null; thumbnail_pending?: boolean; updated_at?: string | null; sold?: boolean; auto_expired?: boolean;
};
export type Bucket = "pending" | "deal_done" | "no_deal";
type Report = {
  change_version?: string | null; submissions: OutcomeRow[]; total: number; next_offset: number | null; auto_expired: boolean;
  period_days: number; counts: Record<Bucket, number>; percentages: { deal_done: number; no_deal: number };
};

const BUCKET_STATUS = { pending: SUBMISSION_STATUS.progress, deal_done: SUBMISSION_STATUS.done, no_deal: SUBMISSION_STATUS.nodeal } as const;
export const BUCKETS = ["pending", "deal_done", "no_deal"] as const;
const isBucket = (v: unknown): v is Bucket => v === "pending" || v === "deal_done" || v === "no_deal";

/** The summary line: how many have an outcome, and the split (pending cars are not counted). */
export function outcomeSummary(r: Pick<Report, "counts" | "percentages">): string {
  const answered = r.counts.deal_done + r.counts.no_deal;
  return `${answered} answered · ${r.percentages.deal_done}% deal done · ${r.percentages.no_deal}% no deal`;
}

/** The figure a row shows: the valuation's recorded value, whatever the outcome. */
export const outcomeFigure = (row: OutcomeRow) => (row.price != null ? rand(row.price) : "—");

const EXPIRED_NOTE = "Auto-expired: closed with no outcome recorded. Open the car to record what happened.";

function Thumb({ photo, w, h, r }: { photo: ListPicture; w: number; h: number; r: number }) {
  return (
    <View style={{ width: w, height: h, borderRadius: r, backgroundColor: HOME.base, alignItems: "center", justifyContent: "center", overflow: "hidden" }}>
      <ListPhoto photo={photo}>
        {uri => uri ? <Image source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="cover" accessibilityIgnoresInvertColors /> : <NavIcon name="gallery" size={21} color={HOME.hint} />}
      </ListPhoto>
    </View>
  );
}

function OutcomeTag({ row, bucket, large }: { row: OutcomeRow; bucket: Bucket; large?: boolean }) {
  return (
    <View style={s.outcomeStatus}>
      <Tag large={large} {...BUCKET_STATUS[bucket]} />
      {row.auto_expired ? <Text style={s.expired}>Auto-expired</Text> : null}
    </View>
  );
}

function DesktopVehicles({ list, bucket, sort, setSort, open, empty, filters }: {
  list: { q: string; setQ: (q: string) => void; data: Report | null; more?: () => void };
  bucket: Bucket; sort?: TableSort; setSort: React.Dispatch<React.SetStateAction<TableSort | undefined>>;
  open: (row: OutcomeRow) => void; empty: React.ReactNode; filters: React.ReactNode;
}) {
  const compact = useWindowDimensions().width < 1360;
  const layout = useVehicleLayout("deal-outcomes");
  const columns: Col<OutcomeRow>[] = [
    { key: "car", label: "Vehicle", flex: 3, minWidth: compact ? 245 : 300, sortValue: titleOf, render: row => (
      <CoverVehicle target="history" photo={listPicture(row)} car={row} plate={row.license_number} compact={compact} />
    ) },
    { key: "priced", label: "Recorded", width: 112, sortValue: row => sortDate(row.priced_at), render: row => dayMonthYear(row.priced_at) },
    { key: "fig", label: "TransUnion trade", tip: VALUATION_TIP, width: 152, align: "right", sortValue: row => row.price,
      render: row => <Text style={coverList.amount}>{outcomeFigure(row)}</Text> },
    { key: "out", label: "Outcome", width: 116, sortValue: row => !!row.auto_expired, render: row => (
      <View style={s.outcomeStatus}>
        <CoverStatus {...BUCKET_STATUS[bucket]} />
        {row.auto_expired ? <Text style={s.expired}>Auto-expired</Text> : null}
      </View>
    ) },
    { key: "open", label: "", width: 100, render: () => <OpenLabel /> },
  ];
  const sortColumns = [...columns, ...vehicleIdentityColumns<OutcomeRow>(row => row)];
  const shown = list.data?.submissions ?? [];
  const noRows = list.q.trim() && list.data?.counts[bucket] ? <Empty text="No deal outcomes match your search." /> : empty;
  return (
    <>
      <ListToolbar search={<ListSearch value={list.q} onChangeText={list.setQ} placeholder="Search vehicle, registration or TA number" testID="outcomes-search" />}
        filters={<>
          {filters}
          <VehicleBlockSort columns={sortColumns} sort={sort} onChange={setSort} testID="outcomes-block-sort" />
        </>}>
        <VehicleLayoutSwitch layout={layout.layout} onChange={layout.change} />
      </ListToolbar>
      {layout.layout === "grid" ? (
        <VehicleBlocks label="Deal outcomes" rows={shown} rowKey={row => row.id} onEnd={list.more} empty={noRows} testID="outcomes-blocks" renderBlock={row => (
          <VehicleBlock photo={listPicture(row)} vehicle={row} fallback={row.reference ?? undefined} description={row.reference ?? ""} plate={row.license_number} action="Open valuation"
            titleBadge={<OutcomeTag row={row} bucket={bucket} />} onPress={() => open(row)} testID={`outcomes-block-${row.id}`}>
            <VehicleBlockStats items={[
              { label: "TransUnion trade", value: outcomeFigure(row) },
              { label: "Mileage", value: km(row.mileage) },
              { label: "Recorded", value: dayMonthYear(row.priced_at) },
            ]} />
          </VehicleBlock>
        )} />
      ) : (
        <DTable vehicleRows label="Deal outcomes" columns={columns} rows={shown} rowKey={row => row.id} onOpen={open} onEnd={list.more} empty={noRows}
          sort={sort} onSort={key => setSort(previous => nextTableSort(previous, key))} testID="outcomes-table" />
      )}
    </>
  );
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

function PhoneSummary({ report }: { report: Report }) {
  const { counts, percentages } = report;
  const answered = counts.deal_done + counts.no_deal;
  return <PhoneCard>
    <View accessible accessibilityLabel={outcomeSummary(report)} testID="outcomes-summary" style={p.row}>
      <View style={p.grow}>
        <Text style={p.meta}>Answered</Text>
        <Text style={p.name}>{answered}</Text>
      </View>
      <View style={p.grow}>
        <Text style={p.meta}>Deal done</Text>
        <Text style={[p.name, { color: HOME.tiles.get.light }]}>{percentages.deal_done}%</Text>
      </View>
      <View style={p.grow}>
        <Text style={p.meta}>No deal</Text>
        <Text style={[p.name, { color: C.sand }]}>{percentages.no_deal}%</Text>
      </View>
    </View>
    <Split pct={percentages} />
    <Text style={p.meta}>Percentages exclude cars still in progress.</Text>
  </PhoneCard>;
}

function Screen() {
  const desk = useDesk();
  const router = useRouter();
  const { bucket: asked } = useLocalSearchParams<{ bucket?: string }>();
  const [bucket, setBucket] = useState<Bucket>(isBucket(asked) ? asked : "pending");
  // A new `?bucket=` while the screen stays mounted picks that chip.
  const [seen, setSeen] = useState(asked);
  if (asked !== seen) { setSeen(asked); if (isBucket(asked)) setBucket(asked); }
  const [sort, setSort] = useState<TableSort>();
  const order = desk ? { sort: sort?.key, direction: sort?.dir } : {};
  const list = useListWindow<OutcomeRow, Report>("/api/stats/deal-outcomes/page", { bucket, ...order },
    { channel: "dealer_version", again: { snapshot: true } });
  if (!desk && list.q) list.setQ(""); // the phone has no search
  const { last: r, error, reload } = list; // the figures are every bucket's: they stay while another one loads

  const open = (row: OutcomeRow) => router.push(`/vehicle/${row.id}` as never);
  const empty = !list.data ? (
    error ? (
      <Empty text="Couldn't load your deal outcomes." testID="outcomes-error">
        <Btn small label="Retry" onPress={reload} testID="outcomes-retry" />
      </Empty>
    ) : <Empty text="Loading your deal outcomes…" />
  ) : <Empty text="No cars here for the last 90 days." testID="outcomes-empty" />;

  const top = (
    <>
      <View>
        <Back label={desk ? "Back to Valuation History" : "History"} onPress={() => router.push("/history" as never)} testID="outcomes-back" />
        {desk ? <PageHead title="Deal outcomes" sub="Your dealership · last 90 days" /> :
          <View style={{ gap: 4 }}>
            <Text accessibilityRole="header" style={p.title}>Deal outcomes</Text>
            <Text style={p.small}>Your dealership · last 90 days</Text>
          </View>}
      </View>
      {r && !desk ? <PhoneSummary report={r} /> : r ? (
        <View style={{ gap: 10 }}>
          <Text accessibilityRole="header" style={[s.h3, { fontSize: 18, lineHeight: 21 }]} testID="outcomes-summary">{outcomeSummary(r)}</Text>
          <Split pct={r.percentages} />
          <Text style={s.sand}>Pending cars are left out until an outcome is recorded.</Text>
        </View>
      ) : null}
      {list.data && error ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }} testID="outcomes-refresh-error">
          <Text style={[s.sand, { flex: 1 }]}>{"Couldn't refresh. Showing what loaded before."}</Text>
          <Btn small label="Retry" onPress={reload} />
        </View>
      ) : null}
    </>
  );
  const filters = desk ? (
    <View role="group" accessibilityLabel="Outcome" style={s.filters}>
      <Chips>
        {BUCKETS.map(key => (
          <Chip key={key} label={`${BUCKET_STATUS[key].label} · ${r?.counts[key] ?? 0}`} on={bucket === key} onPress={() => setBucket(key)} testID={`bucket-pill-${key}`} />
        ))}
      </Chips>
    </View>
  ) : <PhoneFilters label="Outcome" choices={BUCKETS.map(key => ({
    label: BUCKET_STATUS[key].label, count: r?.counts[key], selected: bucket === key,
    onPress: () => setBucket(key), testID: `bucket-pill-${key}`,
  }))} />;
  const note = list.data?.auto_expired ? <Text style={s.sand} testID="outcomes-expired-note">{EXPIRED_NOTE}</Text> : null;

  if (desk) {
    return (
      <Page fit testID="outcomes-page">
        <PageControls gap={14}>{top}</PageControls>
        <DesktopVehicles list={list} bucket={bucket} sort={sort} setSort={setSort} open={open} empty={empty} filters={filters} />
        {note}
      </Page>
    );
  }
  return (
    <PhoneListPage testID="outcomes-page" data={list.data?.submissions ?? []} rowKey={x => x.id} onEnd={list.more}
      header={<>{top}{filters}</>} empty={empty} footer={note}
      renderRow={x => (
        <Pressable onPress={() => open(x)} accessibilityRole="link" testID={`outcome-row-${x.reference || x.id}`}
          style={({ pressed }) => pressed && { opacity: 0.85 }}>
          <PhoneCard>
            <View style={p.row}>
              <Thumb photo={listPicture(x)} w={80} h={62} r={radius.thumbLg} />
              <View style={p.grow}>
                <VehicleListName vehicle={x} small />
                <Text style={p.meta}>{[x.reference, x.mileage != null ? km(x.mileage) : null].filter(Boolean).join(" · ")}</Text>
              </View>
            </View>
            <View style={[p.row, { borderTopColor: HOME.divider, borderTopWidth: 1, paddingTop: 9, flexWrap: "wrap", justifyContent: "space-between" }]}>
              <OutcomeTag row={x} bucket={bucket} />
              <View style={{ alignItems: "flex-end" }}>
                <Text style={p.meta}>TransUnion trade</Text>
                <Text style={p.sub}>{outcomeFigure(x)}</Text>
              </View>
            </View>
          </PhoneCard>
        </Pressable>
      )} />
  );
}

/** History's way in: a link under its title. */
export function DealOutcomesLink() {
  const router = useRouter();
  return <TextLink label="Deal outcomes · last 90 days" size={14} onPress={() => router.push("/deal-outcomes" as never)} testID="history-deal-outcomes" style={{ alignSelf: "flex-start" }} />;
}

/** Keyed by user and acting dealership: a change starts afresh. */
export function DealOutcomesRedesign() {
  return <Screen key={useScopeKey()} />;
}

const s = StyleSheet.create({
  outcomeStatus: { alignItems: "flex-start", gap: 2 },
  expired: { ...TYPE.textXs, color: C.amber },
  filters: { flexShrink: 1, minWidth: 0 },
  sand: { ...TYPE.textSm, color: C.sand },
  h3: { ...heading(600), color: C.white },
  bar: { height: 8, borderRadius: radius.barThick, overflow: "hidden", flexDirection: "row", backgroundColor: C.mist },
});
