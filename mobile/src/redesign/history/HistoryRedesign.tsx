/**
 * History (#481), built from the prototype's `vHistory`, `histTable`, `histList` (app.js) and `.fitlist`, `.subs-t`,
 * `.list` (styles.css, desktop.css). Timeframe chips, the summary (with the covers given, for a cover agent), then My cars (search, status chips, a table on the
 * desktop, a list on the phone) and, for a cover agent, Covers given. Desktop tables fit the window.
 */
import React, { useState } from "react";
import { Image, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useRouter } from "expo-router";

import { carValues, valueSource } from "@/src/features/vehicle/tuAnswer";
import { CoverStatus, CoverVehicle, OpenLabel, submittedTime, VehicleListCard, coverList as row } from "../CoverList";
import { CHECK_SUBMISSION } from "../carStatus";
import { heading, TYPE } from "../fonts";
import { dayMonthYear, km, rand } from "../format";
import { Page, PageControls, PageHead } from "../Page";
import { SubmissionAttention } from "../SubmissionAttention";
import { DTable, nextTableSort, sortDate, sortTableRows, type Col, type TableSort } from "../Table";
import { ListSearch, ListToolbar } from "../ListToolbar";
import { VALUATION_TIP } from "../keyTerms";
import { phone as p } from "../Phone";
import { PhoneFilters } from "../PhoneFilters";
import { C, HOME, radius, useDesk } from "../tokens";
import { Btn, Chip, Chips, Empty, Field, TabsBar, Tag } from "../ui";
import { useScreenPerformance } from "@/src/utils/useScreenPerformance";
import { useScopeKey } from "../useScopeKey";
import { titleOf } from "../vehicle/model";
import { useVehicleLayout, VehicleBlock, VehicleBlocks, VehicleBlockSort, VehicleBlockStats, VehicleLayoutSwitch } from "../VehicleBlocks";
import { vehicleIdentityColumns } from "../VehicleIdentityColumns";
import { VEHICLE_PREVIEW_COMPACT_AT, VehicleRowPreview } from "../VehicleRowPreview";
import { VehicleListName, type VehicleListIdentity } from "../VehicleListName";
import { CoversGivenPages, givenOutcome, type GivenPages } from "./CoversGiven";
import { CHIPS, plural, TIMEFRAMES, TONE } from "./model";
import { useHistory, type History } from "./useHistory";
import { DealOutcomesLink } from "./DealOutcomes";

type Mine = History["shown"][number];
type Given = Record<string, any>; // a car from /api/cover/mine with this dealer's `my_cover`

const NO_MATCH = "Nothing matches. Try another timeframe or clear the search.";
const NO_GIVEN = "You haven't given a cover yet.";

/** `.th` / `.dthumb`: the car's photo, slate while there is none. */
function Thumb({ uri, w, h, r }: { uri?: string | null; w: number; h: number; r: number }) {
  return (
    <View style={{ width: w, height: h, borderRadius: r, backgroundColor: C.slate, overflow: "hidden" }}>
      {uri ? <Image source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="cover" accessibilityIgnoresInvertColors /> : null}
    </View>
  );
}

const photo = (s: Record<string, any>) => s.front_photo ?? s.thumbnail ?? null;
const fig = (v: string) => <Text style={s.fig}>{v}</Text>;
const description = (car: Record<string, any>) => [car.reference, car.mileage != null ? km(car.mileage) : null].filter(Boolean).join(" · ");
const valuation = (car: Mine) => car.raw.status === "priced" ? car.raw.price : null;

function Timeframe({ h }: { h: History }) {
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

/** Above the tables: the timeframe, the summary, a refresh failure, and the tabs for a cover agent. */
function Top({ h, g }: { h: History; g: GivenPages | null }) {
  const desk = useDesk();
  const given = g ? givenSummary(g, h.inTimeframe) : null;
  return (
    <>
      {desk ? <Timeframe h={h} /> : <PhonePeriod h={h} />}
      <Text accessibilityRole="header" style={desk ? [s.h3, { fontSize: 18, lineHeight: 21 }] : p.small} testID="history-summary">
        {given ? `${h.summary} · ${given}` : h.summary}
      </Text>
      {h.partial ? (
        <Text style={s.sand} testID="history-partial">Only your newest 4 000 cars are listed here; older ones are not shown.</Text>
      ) : null}
      {h.refreshError ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }} testID="history-refresh-error">
          <Text style={[s.sand, { flex: 1 }]}>{"Couldn't refresh your history. Showing what loaded before."}</Text>
          <Btn small label="Retry" onPress={h.reload} testID="history-refresh-retry" />
        </View>
      ) : null}
      {h.agent ? (
        <TabsBar mint={!desk} label="History" value={h.tab} onChange={(k) => h.setTab(k as "mine" | "given")} testID="history-tab"
          tabs={[{ key: "mine", label: "My cars" }, { key: "given", label: "Covers given" }]} />
      ) : null}
    </>
  );
}

function MineSearch({ h }: { h: History }) {
  return <Field value={h.q} onChangeText={h.setQ} style={{ borderRadius: 12, backgroundColor: HOME.panel }} placeholder="Search reference, make or model" accessibilityLabel="Search history"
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

function HistoryControls({ h, g, children }: {
  h: History; g: GivenPages | null; children: React.ReactNode;
}) {
  const mine = h.tab === "mine";
  return (
    <PageControls gap={14}>
      <PageHead title={mine ? "Valuation History" : "Covers given"} sub={mine ? "Review your vehicles and deal outcomes." : "Review your covers and their recorded outcomes."}
        right={mine ? <Btn small icon="download" label={`Export filtered results (${h.exportCount})`} onPress={h.exportCsv} disabled={h.loading || !!h.error} testID="history-export" /> : null} />
      {mine ? <DealOutcomesLink /> : null}
      <Top h={h} g={g} />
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

function Desktop({ h, g }: { h: History; g: GivenPages | null }) {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const compact = width < 1360;
  const layout = useVehicleLayout("history");
  const { sort, setSort } = h;
  const open = (car: Mine) => router.push(`/vehicle/${car.raw.id}` as never);
  const columns: Col<Mine>[] = [
    { key: "car", label: "Vehicle", flex: 3, minWidth: compact ? 252 : 320, sortValue: ({ raw }) => titleOf(raw) || raw.reference, render: ({ raw, needsCheck }) => (
      <CoverVehicle target="history" photo={photo(raw)} car={raw} plate={raw.license_number} compact={compact}>
        {needsCheck ? <SubmissionAttention /> : null}
      </CoverVehicle>
    ) },
    { key: "submitted", label: "Submitted", minWidth: 94, sortValue: ({ raw }) => sortDate(raw.created_at), render: ({ raw }) => submittedTime(raw.created_at) },
    { key: "val", label: "Recorded value", tip: VALUATION_TIP, minWidth: 114, align: "right", sortValue: valuation, render: r => <Text style={row.amount}>{rand(valuation(r))}</Text> },
    { key: "top", label: "Top cover", minWidth: 96, align: "right", sortValue: ({ raw }) => raw.highest_cover_zar, render: ({ raw }) => <Text style={row.amount}>{rand(raw.highest_cover_zar || null)}</Text> },
    { key: "status", label: "Status", minWidth: 104, align: "center", sortValue: ({ status }) => status, render: ({ status }) => <CoverStatus label={status} tone={TONE[status]} /> },
    { key: "open", label: "", width: 82, render: () => <OpenLabel /> },
  ];
  const sortColumns = [...columns, ...vehicleIdentityColumns<Mine>(r => r.raw)];
  const rows = sortTableRows(h.shown, sortColumns.find(column => column.key === sort?.key)?.sortValue, sort?.dir);
  const empty = <Nothing h={h} text={NO_MATCH} />;
  return (
    <Page fit testID="history-page">
      {h.tab === "mine" ? (
        <>
          <HistoryControls h={h} g={g}>
            <HistoryToolbar listSort layout={layout} columns={sortColumns} sort={sort} onSort={setSort} testID="history-block-sort"
              search={<ListSearch value={h.q} onChangeText={h.setQ} placeholder="Search reference, make or model" accessibilityLabel="Search history" testID="history-search" />}
              filters={<MineFilters h={h} />} />
          </HistoryControls>
          {layout.layout === "grid" ? (
            <VehicleBlocks onEnd={h.onEnd} label="My cars" rows={rows} rowKey={r => r.raw.id} empty={empty} testID="history-blocks" renderBlock={r => (
              <VehicleBlock photo={photo(r.raw)} vehicle={r.raw} fallback={r.raw.reference} description={description(r.raw)} plate={r.raw.license_number} action="Open valuation"
                titleBadge={<Tag label={r.status} tone={TONE[r.status]} />} onPress={() => open(r)} testID={`history-block-${r.raw.id}`}>
                <VehicleBlockStats items={[
                  { label: "Top cover", value: rand(r.raw.highest_cover_zar || null) },
                  { label: "Recorded value", value: rand(valuation(r)) },
                  { label: "Submitted", value: dayMonthYear(r.raw.created_at) },
                ]} />
                {r.needsCheck ? <SubmissionAttention /> : null}
              </VehicleBlock>
            )} />
          ) : (
            <DTable onEnd={h.onEnd} vehicleRows label="My cars" columns={columns} rows={rows} rowKey={r => r.raw.id} testID="history-table"
              sort={sort} onSort={key => setSort(previous => nextTableSort(previous, key))} onOpen={open} empty={empty} />
          )}
          {h.more && !h.denied ? <Btn small label={h.moreLabel} onPress={h.more} testID="history-more" /> : null}
        </>
      ) : g ? <GivenTab h={h} g={g} layout={layout} /> : null}
    </Page>
  );
}

function HistoryToolbar<T>({ listSort, layout, columns, sort, onSort, testID, search, filters }: {
  listSort?: boolean; layout: ReturnType<typeof useVehicleLayout>; columns: Col<T>[]; sort?: TableSort;
  onSort: (sort: TableSort | undefined) => void; testID: string; search: React.ReactNode; filters?: React.ReactNode;
}) {
  return (
    <ListToolbar search={search} filters={<>
      {filters}
      {listSort || layout.layout === "grid" ? <VehicleBlockSort columns={columns} sort={sort} onChange={onSort} testID={testID} /> : null}
    </>}>
      <VehicleLayoutSwitch layout={layout.layout} onChange={layout.change} />
    </ListToolbar>
  );
}

/** `.list` row on the phone: photo, name and line, the tag and the figure on the right. */
function ListRow({ uri, vehicle, line, tag, tone, amount, onPress, testID }: {
  uri: string | null; vehicle: VehicleListIdentity & { reference?: string | null }; line: string;
  tag: string; tone: React.ComponentProps<typeof Tag>["tone"]; amount: string; onPress: () => void; testID: string;
}) {
  return (
    <Pressable onPress={onPress} accessibilityRole="link" testID={testID} style={({ pressed }) => [s.prow, pressed && { opacity: 0.85 }]}>
      <Thumb uri={uri} w={72} h={72} r={radius.thumbLg} />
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
function GivenTab({ h, g, layout }: { h: History; g: GivenPages; layout?: ReturnType<typeof useVehicleLayout> }) {
  const router = useRouter();
  const compact = useWindowDimensions().width < VEHICLE_PREVIEW_COMPACT_AT;
  const open = (s: Given) => router.push(`/cover/${s.id}` as never);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<TableSort>();
  // The pages come newest first; the timeframe keeps the covers placed in it, and Load more reaches further back.
  const rows = g.rows.filter((r) => h.inTimeframe(placedAt(r)));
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
      { key: "car", label: "Vehicle", flex: 2.3, minWidth: compact ? 136 : 265, sortValue: r => titleOf(r) || r.reference, render: r => (
        <VehicleRowPreview photo={photo(r)} vehicle={r} fallback={r.reference} compact={compact} />
      ) },
      ...vehicleIdentityColumns<Given>(row => row),
      { key: "placed", label: "Placed", width: 108, sortValue: r => sortDate(placedAt(r)), render: givenAt },
      { key: "amount", label: "Your cover", width: 112, align: "right", sortValue: r => r.my_cover?.price_zar, render: r => fig(rand(r.my_cover?.price_zar)) },
      { key: "result", label: "Result", width: compact ? 135 : 184, sortValue: r => givenOutcome(r.my_cover?.status),
        render: r => <Tag large label={givenOutcome(r.my_cover?.status)} tone={givenTone(r.my_cover?.status)} /> },
    ];
    const matching = rows.filter(r => [titleOf(r), r.reference, r.vin].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
    const shown = sortTableRows(matching, columns.find(column => column.key === sort?.key)?.sortValue, sort?.dir);
    const noRows = query.trim() && rows.length ? <Empty text="No covers match your search." /> : empty;
    return (
      <>
        <HistoryControls h={h} g={g}>
          <HistoryToolbar layout={layout} columns={columns} sort={sort} onSort={setSort} testID="history-given-sort"
            search={<ListSearch value={query} onChangeText={setQuery} placeholder="Search vehicle, reference or VIN" accessibilityLabel="Search covers given" testID="history-given-search" />} />
        </HistoryControls>
        {layout.layout === "grid" ? (
          <VehicleBlocks label="Covers given" rows={shown} rowKey={givenKey} empty={noRows} testID="history-given-blocks" renderBlock={r => (
            <VehicleBlock photo={photo(r)} vehicle={r} fallback={r.reference} description={description(r)} plate={r.license_number} action="Open vehicle"
              titleBadge={<Tag label={givenOutcome(r.my_cover?.status)} tone={givenTone(r.my_cover?.status)} />}
              onPress={() => open(r)} testID={`history-given-block-${givenKey(r)}`}>
              <VehicleBlockStats items={[
                { label: "Your cover", value: rand(r.my_cover?.price_zar) },
                { label: "Placed", value: givenAt(r) },
              ]} />
            </VehicleBlock>
          )} />
        ) : (
          <DTable spacious label="Covers given" columns={columns} rows={shown} rowKey={givenKey} onOpen={open} empty={noRows}
            sort={sort} onSort={key => setSort(previous => nextTableSort(previous, key))} testID="history-given" />
        )}
        {foot}
      </>
    );
  }
  return (
    <View testID="history-given">
      {rows.map((r) => (
        <ListRow key={r.my_cover?.id ?? r.id} uri={photo(r)} vehicle={r} line={[r.reference, `placed ${givenAt(r)}`].filter(Boolean).join(" · ")}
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
  return (
    <Page style={[p.page, { gap: 10 }]} onEnd={h.tab === "mine" ? h.onEnd : undefined} testID="history-page">
      <View style={p.row}>
        <Text style={[p.title, p.grow]} accessibilityRole="header">History</Text>
        {h.tab === "mine" ? <Btn small kind="graphite" icon="download" iconColor={HOME.tiles.get.light} label={`Export (${h.exportCount})`} accessibilityLabel={`Export filtered results (${h.exportCount})`} onPress={h.exportCsv} disabled={h.loading || !!h.error} testID="history-export" /> : null}
      </View>
      <Top h={h} g={g} />
      {h.tab === "mine" ? (
        <>
          <MineSearch h={h} />
          <MineFilters h={h} phone />
          <View style={row.cards}>
            {h.shown.map(({ raw: r, status, needsCheck }) => (
              <VehicleListCard key={r.id} target="history" photo={photo(r)} car={r} status={{ label: status, tone: TONE[status] }}
                amount={{ label: "Highest cover", value: rand(r.highest_cover_zar || null) }}
                footer={[submittedTime(r.created_at), valueSource(carValues(r))].filter(Boolean).join(" · ")}
                onPress={() => router.push(`/vehicle/${r.id}` as never)} testID={`history-row-${r.id}`}>
                {needsCheck ? <SubmissionAttention /> : null}
              </VehicleListCard>
            ))}
            {!h.shown.length ? <Nothing h={h} text={NO_MATCH} /> : null}
            {h.more && !h.denied ? <Btn small label={h.moreLabel} onPress={h.more} testID="history-more" /> : null}
          </View>
        </>
      ) : g ? <GivenTab h={h} g={g} /> : null}
    </Page>
  );
}

/** A cover agent's covers given load with the screen: the summary counts them, and the Covers given tab lists them. */
function Screen() {
  const h = useHistory();
  useScreenPerformance("history", !h.loading && !h.error, !!h.error);
  const desk = useDesk();
  const draw = (g: GivenPages | null) => (desk ? <Desktop h={h} g={g} /> : <Phone h={h} g={g} />);
  return h.agent ? <CoversGivenPages render={draw} /> : draw(null);
}

/** Keyed by user and acting dealership: a change starts the screen afresh (filters, search, the old rows). */
export function HistoryRedesign() {
  return <Screen key={useScopeKey()} />;
}

const s = StyleSheet.create({
  period: { minHeight: 44, flexBasis: 130, flexGrow: 1, paddingHorizontal: 6 },
  filterControls: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, minWidth: 0 },
  filters: { flexShrink: 1, minWidth: 0 },
  sand: { ...TYPE.textSm, color: C.sand },
  fig: { ...heading(600), fontSize: 22, lineHeight: 27, color: C.white, fontVariant: ["tabular-nums"] },
  h3: { ...heading(600), color: C.white },
  prow: { flexDirection: "row", alignItems: "center", gap: 14, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: C.mist },
  pname: { ...heading(600), fontSize: 24, lineHeight: 26, color: C.white },
});
