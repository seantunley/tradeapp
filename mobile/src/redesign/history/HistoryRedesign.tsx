/**
 * History (#481), built from the prototype's `vHistory`, `histTable`, `histList` (app.js) and `.fitlist`, `.subs-t`,
 * `.list` (styles.css, desktop.css). Timeframe chips, the summary (with the covers given, for a cover agent), then My cars (search, status chips, a table on the
 * desktop, a list on the phone) and, for a cover agent, Covers given. Desktop tables fit the window.
 */
import React, { useState } from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";
import { Redirect, useLocalSearchParams, useRouter } from "expo-router";

import { carValues, valueSource } from "@/src/features/vehicle/tuAnswer";
import { CoverStatus, CoverVehicle, OpenLabel, submittedTime, VehicleListCard, coverList as row } from "../CoverList";
import { CHECK_SUBMISSION } from "../carStatus";
import { heading, TYPE } from "../fonts";
import { VehiclePager } from "../submissions/VehiclePager";
import { dayMonthYear, km, rand, VEHICLE_SEARCH_PLACEHOLDER } from "../format";
import { Page, PageControls, PageHead, PhoneListPage } from "../Page";
import { SubmissionAttention } from "../SubmissionAttention";
import { DTable, nextTableSort, sortDate, sortTableRows, type Col, type TableSort } from "../Table";
import { ListPhoto, listPicture, type ListPicture } from "../ListPhoto";
import { ListSearch, ListToolbar } from "../ListToolbar";
import { VALUATION_TIP } from "../keyTerms";
import { phone as p } from "../Phone";
import { PhoneFilters } from "../PhoneFilters";
import { C, HOME, radius, useDesk } from "../tokens";
import { Btn, Chip, Chips, Empty, Field, TabsBar, Tag } from "../ui";
import { useAuth } from "@/src/context/AuthContext";
import { useScreenPerformance } from "@/src/utils/useScreenPerformance";
import { useNow } from "../useNow";
import { useScopeKey } from "../useScopeKey";
import { titleOf } from "../vehicle/model";
import { useVehicleLayout, VehicleBlock, VehicleBlocks, VehicleBlockSort, VehicleBlockStats, VehicleLayoutSwitch } from "../VehicleBlocks";
import { vehicleIdentityColumns } from "../VehicleIdentityColumns";
import { VehicleListName, type VehicleListIdentity } from "../VehicleListName";
import { CoversGivenPages, givenOutcome, type GivenPages } from "./CoversGiven";
import { CHIPS, closedAt, inSpan, plural, range, TIMEFRAMES, TONE, type Timeframe as Period } from "./model";
import { useHistory, type History } from "./useHistory";
import { DealOutcomesLink } from "./DealOutcomes";

type Mine = History["shown"][number];
type Given = Record<string, any>; // a car from /api/cover/mine with this dealer's `my_cover`

const NO_MATCH = "Nothing matches. Try another timeframe or clear the search.";
const NO_GIVEN = "You haven't given a cover yet.";

/** `.th` / `.dthumb`: the car's photo, slate while there is none. */
function Thumb({ photo, w, h, r }: { photo: ListPicture; w: number; h: number; r: number }) {
  return (
    <View style={{ width: w, height: h, borderRadius: r, backgroundColor: C.slate, overflow: "hidden" }}>
      <ListPhoto photo={photo}>
        {uri => uri ? <Image source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="cover" accessibilityIgnoresInvertColors /> : null}
      </ListPhoto>
    </View>
  );
}

const description = (car: Record<string, any>) => [car.reference, car.mileage != null ? km(car.mileage) : null].filter(Boolean).join(" · ");
const valuation = (car: Mine) => car.raw.status === "priced" ? car.raw.price : null;

function Timeframe({ h }: { h: Pick<History, "tf" | "setTf"> }) {
  return (
    <View role="group" accessibilityLabel="Timeframe">
      <Chips scroll>
        {TIMEFRAMES.map((o) => <Chip key={o.key} label={o.label} on={h.tf === o.key} onPress={() => h.setTf(o.key)} testID={`history-tf-${o.key}`} />)}
      </Chips>
    </View>
  );
}

function PhonePeriod({ h }: { h: History }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const current = TIMEFRAMES.find(t => t.key === h.tf)?.label ?? "Timeframe";
  return <>
    <View style={[p.row, { flexWrap: "wrap", gap: 8 }]}>
      <Btn small kind="graphite" label={current} icon={open ? "chevUp" : "down"} iconColor={HOME.tiles.get.light}
        style={s.period} accessibilityLabel={`Timeframe, ${current}`} expanded={open}
        onPress={() => setOpen(!open)} testID="history-period" />
      <Btn small kind="graphite" icon="history" iconColor={HOME.tiles.get.light} label="Deal outcomes"
        accessibilityLabel="Deal outcomes · last 90 days" style={s.period}
        onPress={() => router.push("/deal-outcomes" as never)} testID="history-deal-outcomes" />
    </View>
    {open ? <PhoneFilters label="Timeframe" choices={TIMEFRAMES.map(t => ({
      label: t.label, testID: `history-tf-${t.key}`, selected: h.tf === t.key,
      onPress: () => { h.setTf(t.key); setOpen(false); },
    }))} /> : null}
  </>;
}

const placedAt = (r: Given) => r.my_cover?.updated_at || r.my_cover?.created_at;

/**
 * "N covers given" in the timeframe (prototype vHistory). The covers load a page at a time, ordered by when each was
 * first placed, but a cover counts by when it was last changed, so any page not loaded yet may still hold some from
 * the timeframe: while there is one (or one failed), the count is a lower bound, "N+" (#632 review). Nothing until the
 * first page is in, and nothing when it failed: unknown, never "0 covers given".
 */
export function givenSummary(g: Pick<GivenPages, "rows" | "more" | "busy" | "failed">, inTimeframe: (iso: unknown) => boolean): string | null {
  if (!g.rows.length && (g.busy || g.failed)) return null;
  const n = g.rows.filter((r) => inTimeframe(placedAt(r))).length;
  return g.more || g.failed ? `${n}+ covers given` : `${plural(n, "cover")} given`;
}

/** Above the list: the timeframe, the summary, a refresh failure, and on the phone the tabs for a cover agent. */
function Top({ h, g }: { h: History; g: GivenPages | null }) {
  const desk = useDesk();
  const given = g ? givenSummary(g, h.inTimeframe) : null;
  return (
    <>
      {desk ? <Timeframe h={h} /> : <PhonePeriod h={h} />}
      <Text accessibilityRole="header" style={desk ? [s.h3, { fontSize: 18, lineHeight: 21 }] : p.small} testID="history-summary">
        {given ? `${h.summary} · ${given}` : h.summary}
      </Text>
      {h.refreshError ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }} testID="history-refresh-error">
          <Text style={[s.sand, { flex: 1 }]}>{"Couldn't refresh your history. Showing what loaded before."}</Text>
          <Btn small label="Retry" onPress={h.reload} testID="history-refresh-retry" />
        </View>
      ) : null}
      {h.agent && !desk ? (
        <TabsBar mint label="History" value={h.tab} onChange={(k) => h.setTab(k as "mine" | "given")} testID="history-tab"
          tabs={[{ key: "mine", label: "My cars" }, { key: "given", label: "Covers given" }]} />
      ) : null}
    </>
  );
}

function MineSearch({ h }: { h: History }) {
  return <Field value={h.q} onChangeText={h.setQ} style={{ borderRadius: 12, backgroundColor: HOME.panel }} placeholder={VEHICLE_SEARCH_PLACEHOLDER} accessibilityLabel="Search history"
    autoCorrect={false} testID="history-search" />;
}

function MineFilters({ h, phone }: { h: History; phone?: boolean }) {
  const selected = h.chip === CHECK_SUBMISSION;
  const needsCheck = h.counts[CHECK_SUBMISSION];
  return (
    <View style={s.filterControls}>
      {phone ? <View style={{ width: "100%" }}>
        <PhoneFilters label="Valuation status" choices={CHIPS.map(c => ({
          label: c, count: h.counts[c], selected: h.chip === c,
          onPress: () => h.setChip(c), testID: `history-chip-${c}`,
        }))} />
      </View> : <View role="group" accessibilityLabel="Valuation status" style={s.filters}>
        <Chips>
          {CHIPS.map((c) => <Chip key={c} label={`${c} · ${h.counts[c]}`} on={h.chip === c} onPress={() => h.setChip(c)} testID={`history-chip-${c}`} />)}
        </Chips>
      </View>}
      {needsCheck || selected ? <Btn small kind="graphite" on={selected} icon="info" iconColor={selected ? C.void : C.amber}
        label={`${CHECK_SUBMISSION} · ${needsCheck}`} onPress={() => h.setChip(selected ? "All" : CHECK_SUBMISSION)} testID="history-check-submissions" /> : null}
    </View>
  );
}

function HistoryControls({ h, children }: { h: History; children: React.ReactNode }) {
  return (
    <PageControls gap={14}>
      <PageHead title="Valuation History" sub="Cars you have finished with, and how each one ended."
        right={<Btn small icon="download" label={h.busy ? "Exporting…" : `Export filtered results (${h.exportCount})`} onPress={h.exportCsv} disabled={h.busy || h.loading || !!h.error || !h.exportCount} testID="history-export" />} />
      <DealOutcomesLink />
      <Top h={h} g={null} />
      {children}
    </PageControls>
  );
}

/** The empty state: a failed first load with Retry, loading, or nothing in this timeframe. */
function Nothing({ h, text }: { h: History; text: string }) {
  if (h.error) {
    return (
      <Empty text="Couldn't load your history.">
        <Btn small label="Retry" onPress={h.reload} testID="history-retry" />
      </Empty>
    );
  }
  return <Empty text={h.loading ? "Loading your history…" : text} />;
}

function Desktop({ h }: { h: History }) {
  const router = useRouter();
  const layout = useVehicleLayout("history");
  const { sort, setSort } = h;
  const open = (car: Mine) => router.push(`/vehicle/${car.raw.id}` as never);
  const columns: Col<Mine>[] = [
    { key: "car", label: "Vehicle", flex: 3, minWidth: 252, sortValue: ({ raw }) => titleOf(raw) || raw.reference, render: ({ raw, needsCheck }) => (
      <CoverVehicle target="history" photo={listPicture(raw)} car={raw} plate={raw.license_number} compact>
        {needsCheck ? <SubmissionAttention /> : null}
      </CoverVehicle>
    ) },
    { key: "submitted", label: "Submitted", minWidth: 94, sortValue: ({ raw }) => sortDate(raw.created_at), render: ({ raw }) => dayMonthYear(raw.created_at) },
    { key: "closed", label: "Closed", minWidth: 94, sortValue: ({ raw }) => sortDate(closedAt(raw)), render: ({ raw }) => dayMonthYear(closedAt(raw)) },
    { key: "val", label: "TransUnion trade", tip: VALUATION_TIP, minWidth: 134, align: "right", sortValue: valuation, render: r => <Text style={row.amount}>{rand(valuation(r))}</Text> },
    { key: "top", label: "Highest cover", minWidth: 96, align: "right", sortValue: ({ raw }) => raw.highest_cover_zar, render: ({ raw }) => <Text style={row.amount}>{rand(raw.highest_cover_zar || null)}</Text> },
    { key: "status", label: "Status", minWidth: 104, align: "center", sortValue: ({ status }) => status, render: ({ status }) => <CoverStatus label={status} tone={TONE[status]} /> },
    { key: "open", label: "", width: 82, render: () => <OpenLabel /> },
  ];
  const sortColumns = [...columns, ...vehicleIdentityColumns<Mine>(r => r.raw)];
  const rows = h.shown;
  const empty = <Nothing h={h} text={NO_MATCH} />;
  return (
    <Page fit testID="history-page">
      <HistoryControls h={h}>
        <HistoryToolbar layout={layout} columns={sortColumns} sort={sort} onSort={setSort} testID="history-block-sort"
          search={<ListSearch value={h.q} onChangeText={h.setQ} placeholder={VEHICLE_SEARCH_PLACEHOLDER} accessibilityLabel="Search history" testID="history-search" />}
          filters={<MineFilters h={h} />} />
      </HistoryControls>
      {layout.layout === "grid" ? (
        <VehicleBlocks key={h.offset} label="My cars" rows={rows} rowKey={r => r.raw.id} empty={empty} testID="history-blocks" renderBlock={r => (
          <VehicleBlock photo={listPicture(r.raw)} vehicle={r.raw} fallback={r.raw.reference} description={description(r.raw)} plate={r.raw.license_number} action="Open valuation"
            titleBadge={<Tag label={r.status} tone={TONE[r.status]} />} onPress={() => open(r)} testID={`history-block-${r.raw.id}`}>
            <VehicleBlockStats items={[
              { label: "Highest cover", value: rand(r.raw.highest_cover_zar || null) },
              { label: "TransUnion trade", value: rand(valuation(r)) },
              { label: "Closed", value: dayMonthYear(closedAt(r.raw)) },
            ]} />
            {r.needsCheck ? <SubmissionAttention /> : null}
          </VehicleBlock>
        )} />
      ) : (
        <DTable key={h.offset} vehicleRows label="My cars" columns={columns} rows={rows} rowKey={r => r.raw.id} testID="history-table"
          sort={sort} onSort={key => setSort(previous => nextTableSort(previous, key))} onOpen={open} empty={empty} />
      )}
      <VehiclePager page={h} id="history" />
    </Page>
  );
}

function HistoryToolbar<T>({ layout, columns, sort, onSort, testID, search, filters }: {
  layout: ReturnType<typeof useVehicleLayout>; columns: Col<T>[]; sort?: TableSort;
  onSort: (sort: TableSort | undefined) => void; testID: string; search: React.ReactNode; filters?: React.ReactNode;
}) {
  return (
    <ListToolbar search={search} filters={<>
      {filters}
      <VehicleBlockSort columns={columns} sort={sort} onChange={onSort} testID={testID} />
    </>}>
      <VehicleLayoutSwitch layout={layout.layout} onChange={layout.change} />
    </ListToolbar>
  );
}

/** `.list` row on the phone: photo, name and line, the tag and the figure on the right. */
function ListRow({ photo, vehicle, line, tag, tone, amount, onPress, testID }: {
  photo: ListPicture; vehicle: VehicleListIdentity & { reference?: string | null }; line: string;
  tag: string; tone: React.ComponentProps<typeof Tag>["tone"]; amount: string; onPress: () => void; testID: string;
}) {
  return (
    <Pressable onPress={onPress} accessibilityRole="link" testID={testID} style={({ pressed }) => [s.prow, pressed && { opacity: 0.85 }]}>
      <Thumb photo={photo} w={72} h={72} r={radius.thumbLg} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <VehicleListName vehicle={vehicle} fallback={vehicle.reference ?? undefined} small />
        <Text style={s.sand}>{line}</Text>
      </View>
      <View style={{ alignItems: "flex-end", gap: 4 }}>
        <Tag label={tag} tone={tone} style={{ alignSelf: "flex-end" }} />
        <Text style={s.pname}>{amount}</Text>
      </View>
    </Pressable>
  );
}

/** Result tag tones on the phone list (prototype): green once accepted, white while open, mist otherwise. */
const givenTone = (status?: string) => (status === "accepted" ? "green" : !status || status === "active" ? "white" : "dim");
const givenAt = (s: Given) => dayMonthYear(placedAt(s));
const givenKey = (car: Given) => car.my_cover?.id ?? car.id;

/**
 * Covers given (cover agents only): every cover this dealer gave, newest first, with what became of it. The list is
 * History's one "Covers I gave" (CoversGiven, #464): paged from /api/cover/mine?all=1, Load more, Retry on the page
 * that failed, each cover held once, a fresh list per scope. Drawn here as the prototype's table or phone list. The
 * pages are held by the screen (Screen), as the summary counts them too.
 */
function GivenTab({ inTimeframe, g, layout, head }: {
  inTimeframe: (iso: unknown) => boolean; g: GivenPages;
  /** The desktop page: its layout, and what stands above the list. */
  layout?: ReturnType<typeof useVehicleLayout>; head?: React.ReactNode;
}) {
  const router = useRouter();
  const open = (s: Given) => router.push(`/cover/${s.id}` as never);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<TableSort>();
  // The pages come newest first; the timeframe keeps the covers placed in it, and Load more reaches further back.
  const rows = g.rows.filter((r) => inTimeframe(placedAt(r)));
  const empty = <Empty text={g.busy && !g.rows.length ? "Loading your covers…" : g.failed && !g.rows.length ? "Couldn't load your covers."
    : !g.rows.length ? NO_GIVEN : g.more ? "No covers in this timeframe among those loaded. Load more to look further back." : "No covers given in this timeframe."} />;
  const foot = g.failed ? (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
      <Text style={[s.sand, { flex: 1, color: C.white }]}>{g.failed.message}</Text>
      <Btn small label="Retry" onPress={g.retry} disabled={g.busy} testID="covers-given-retry" />
    </View>
  ) : g.more ? (
    <Btn small label={g.busy ? "Loading…" : "Load more"} onPress={g.loadMore} disabled={g.busy} style={{ alignSelf: "flex-start" }} testID="covers-given-more" />
  ) : null;
  if (layout) {
    const columns: Col<Given>[] = [
      { key: "car", label: "Vehicle", flex: 3, minWidth: 252, sortValue: r => titleOf(r) || r.reference, render: r => (
        <CoverVehicle target="history" photo={listPicture(r)} car={r} plate={r.license_number} compact />
      ) },
      { key: "placed", label: "Given", minWidth: 94, sortValue: r => sortDate(placedAt(r)), render: givenAt },
      { key: "amount", label: "Your cover", minWidth: 104, align: "right", sortValue: r => r.my_cover?.price_zar, render: r => <Text style={row.amount}>{rand(r.my_cover?.price_zar)}</Text> },
      { key: "result", label: "Result", minWidth: 130, align: "center", sortValue: r => givenOutcome(r.my_cover?.status),
        render: r => <CoverStatus label={givenOutcome(r.my_cover?.status)} tone={givenTone(r.my_cover?.status)} /> },
      { key: "open", label: "", width: 82, render: () => <OpenLabel /> },
    ];
    const sortColumns = [...columns, ...vehicleIdentityColumns<Given>(car => car)];
    const matching = rows.filter(r => [titleOf(r), r.reference, r.vin].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
    const shown = sortTableRows(matching, sortColumns.find(column => column.key === sort?.key)?.sortValue, sort?.dir);
    const noRows = query.trim() && rows.length ? <Empty text="No covers match your search." /> : empty;
    return (
      <>
        <PageControls gap={14}>
          {head}
          <HistoryToolbar layout={layout} columns={sortColumns} sort={sort} onSort={setSort} testID="history-given-sort"
            search={<ListSearch value={query} onChangeText={setQuery} placeholder="Search vehicle, reference or VIN" accessibilityLabel="Search covers given" testID="history-given-search" />} />
        </PageControls>
        {layout.layout === "grid" ? (
          <VehicleBlocks label="Covers given" rows={shown} rowKey={givenKey} empty={noRows} testID="history-given-blocks" renderBlock={r => (
            <VehicleBlock photo={listPicture(r)} vehicle={r} fallback={r.reference} description={description(r)} plate={r.license_number} action="Open vehicle"
              titleBadge={<Tag label={givenOutcome(r.my_cover?.status)} tone={givenTone(r.my_cover?.status)} />}
              onPress={() => open(r)} testID={`history-given-block-${givenKey(r)}`}>
              <VehicleBlockStats items={[
                { label: "Your cover", value: rand(r.my_cover?.price_zar) },
                { label: "Given", value: givenAt(r) },
              ]} />
            </VehicleBlock>
          )} />
        ) : (
          <DTable vehicleRows label="Covers given" columns={columns} rows={shown} rowKey={givenKey} onOpen={open} empty={noRows}
            sort={sort} onSort={key => setSort(previous => nextTableSort(previous, key))} testID="history-given" />
        )}
        {foot}
      </>
    );
  }
  return (
    <View testID="history-given">
      {rows.map((r) => (
        <ListRow key={r.my_cover?.id ?? r.id} photo={listPicture(r)} vehicle={r} line={[r.reference, `given ${givenAt(r)}`].filter(Boolean).join(" · ")}
          tag={givenOutcome(r.my_cover?.status)} tone={givenTone(r.my_cover?.status)} amount={rand(r.my_cover?.price_zar)}
          onPress={() => open(r)} testID={`given-${r.id}`} />
      ))}
      {!rows.length ? empty : null}
      {foot ? <View style={{ marginTop: 12 }}>{foot}</View> : null}
    </View>
  );
}

function Phone({ h, g }: { h: History; g: GivenPages | null }) {
  const router = useRouter();
  const heading = <>
    <View style={p.row}>
      <Text style={[p.title, p.grow]} accessibilityRole="header">History</Text>
      {h.tab === "mine" ? <Btn small kind="graphite" icon="download" iconColor={HOME.tiles.get.light} label={h.busy ? "Exporting…" : `Export (${h.exportCount})`} accessibilityLabel={`Export filtered results (${h.exportCount})`} onPress={h.exportCsv} disabled={h.busy || h.loading || !!h.error || !h.exportCount} testID="history-export" /> : null}
    </View>
    <Top h={h} g={g} />
  </>;
  if (h.tab !== "mine") return (
    <Page style={[p.page, { gap: 10 }]} key="given" testID="history-page">
      {heading}
      {g ? <GivenTab inTimeframe={h.inTimeframe} g={g} /> : null}
    </Page>
  );
  return (
    <PhoneListPage key={h.revision} testID="history-page" data={h.shown} rowKey={item => item.raw.id} gap={10}
      header={<>{heading}<MineSearch h={h} /><MineFilters h={h} phone /></>}
      renderRow={({ raw: r, status, needsCheck }) => (
        <VehicleListCard target="history" photo={listPicture(r)} car={r} status={{ label: status, tone: TONE[status] }}
          amount={{ label: "Highest cover", value: rand(r.highest_cover_zar || null) }}
          footer={[submittedTime(r.created_at), valueSource(carValues(r))].filter(Boolean).join(" · ")}
          onPress={() => router.push(`/vehicle/${r.id}` as never)} testID={`history-row-${r.id}`}>
          {needsCheck ? <SubmissionAttention /> : null}
        </VehicleListCard>
      )}
      empty={<Nothing h={h} text={NO_MATCH} />}
      footer={h.previous || h.more ? <VehiclePager page={h} id="history" /> : null} />
  );
}

/** On the phone a cover agent's covers given load with the screen: the summary counts them, and the Covers given tab
 *  lists them. The desktop has My Covers for that. */
function Screen() {
  const h = useHistory();
  useScreenPerformance("history", !h.loading && !h.error, !!h.error);
  const desk = useDesk();
  if (desk) return <Desktop h={h} />;
  return h.agent ? <CoversGivenPages render={g => <Phone h={h} g={g} />} /> : <Phone h={h} g={null} />;
}

/** Keyed by user and acting dealership: a change starts the screen afresh (filters, search, the old rows). */
export function HistoryRedesign() {
  const scope = useScopeKey();
  const desk = useDesk();
  const { user } = useAuth();
  const { tab } = useLocalSearchParams<{ tab?: string }>();
  // An older link to the covers given: on the desktop they are My Covers.
  if (desk && tab === "given" && (user?.is_cover_agent ?? user?.is_pricing_agent)) return <Redirect href="/my-covers" />;
  return <Screen key={scope} />;
}

/** The desktop's My Covers page (#1536). All time at first, so a cover that still stands is never out of sight. */
export function MyCoversRedesign() {
  return <MyCovers key={useScopeKey()} />;
}

function MyCovers() {
  const [tf, setTf] = useState<Period>("all");
  const layout = useVehicleLayout("my-covers");
  const span = range(tf, new Date(useNow())).span;
  const inTimeframe = (iso: unknown) => inSpan(iso, span);
  return <CoversGivenPages render={g => (
    <Page fit testID="my-covers-page">
      <GivenTab inTimeframe={inTimeframe} g={g} layout={layout} head={<>
        <PageHead title="My Covers" sub="Every cover you gave, and what became of it." />
        <Timeframe h={{ tf, setTf }} />
        <Text accessibilityRole="header" style={[s.h3, { fontSize: 18, lineHeight: 21 }]} testID="my-covers-summary">{givenSummary(g, inTimeframe) ?? " "}</Text>
      </>} />
    </Page>
  )} />;
}

const s = StyleSheet.create({
  period: { minHeight: 44, flexBasis: 130, flexGrow: 1, paddingHorizontal: 6 },
  filterControls: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, minWidth: 0 },
  filters: { flexShrink: 1, minWidth: 0 },
  sand: { ...TYPE.textSm, color: C.sand },
  h3: { ...heading(600), color: C.white },
  prow: { flexDirection: "row", alignItems: "center", gap: 14, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: C.mist },
  pname: { ...heading(600), fontSize: 24, lineHeight: 26, color: C.white },
});
