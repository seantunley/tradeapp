/**
 * History (#481), built from the prototype's `vHistory`, `histTable`, `histList` (app.js) and `.fitlist`, `.subs-t`,
 * `.list` (styles.css, desktop.css). Timeframe chips, the summary (with the covers given, for a cover agent), then My cars (search, status chips, a table on the
 * desktop, a list on the phone) and, for a cover agent, Covers given. Desktop tables fit the window.
 */
import React, { useState } from "react";
import { Image, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useRouter } from "expo-router";

import { heading, TYPE } from "../fonts";
import { dayMonthYear, km, rand } from "../format";
import { Page, PageHead } from "../Page";
import { DTable, sortDate, type Col } from "../Table";
import { C, radius, useDesk } from "../tokens";
import { Btn, Chip, Chips, Empty, Field, TabsBar, Tag } from "../ui";
import { useScopeKey } from "../useScopeKey";
import { titleOf } from "../vehicle/model";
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
const carCell = (name: string, sub: string) => (
  <View style={{ gap: 2 }}>
    <Text style={s.car}>{name}</Text>
    <Text style={s.sand}>{sub}</Text>
  </View>
);

function Timeframe({ h }: { h: History }) {
  return (
    <View role="group" accessibilityLabel="Timeframe">
      <Chips scroll>
        {TIMEFRAMES.map((o) => <Chip key={o.key} label={o.label} on={h.tf === o.key} onPress={() => h.setTf(o.key)} testID={`history-tf-${o.key}`} />)}
      </Chips>
    </View>
  );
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
      <Timeframe h={h} />
      <Text accessibilityRole="header" style={[s.h3, { fontSize: desk ? 18 : 24, lineHeight: desk ? 21 : 26 }]} testID="history-summary">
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
        <TabsBar label="History" value={h.tab} onChange={(k) => h.setTab(k as "mine" | "given")} testID="history-tab"
          tabs={[{ key: "mine", label: "My cars" }, { key: "given", label: "Covers given" }]} />
      ) : null}
    </>
  );
}

function MineFilters({ h }: { h: History }) {
  return (
    <>
      <Field value={h.q} onChangeText={h.setQ} placeholder="Search reference, make or model" accessibilityLabel="Search history"
        autoCorrect={false} testID="history-search" />
      <View role="group" accessibilityLabel="Status">
        <Chips scroll>
          {CHIPS.map((c) => <Chip key={c} label={`${c} · ${h.counts[c]}`} on={h.chip === c} onPress={() => h.setChip(c)} testID={`history-chip-${c}`} />)}
        </Chips>
      </View>
    </>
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
  const wide = width >= 1180;
  const MINE: Col<Mine>[] = [
    { key: "car", label: "Vehicle", flex: 1.5, sortValue: ({ raw }) => titleOf(raw) || raw.reference, render: ({ raw }) => (
      <View style={s.desktopVehicle}>
        {wide ? <Thumb uri={photo(raw)} w={54} h={38} r={7} /> : null}
        <View style={{ flex: 1 }}>{carCell(titleOf(raw), [raw.reference, raw.mileage != null ? km(raw.mileage) : null].filter(Boolean).join(" · "))}</View>
      </View>
    ) },
    { key: "submitted", label: "Submitted", width: 91, sortValue: ({ raw }) => sortDate(raw.created_at), render: ({ raw }) => dayMonthYear(raw.created_at) },
    { key: "val", label: "Valuation", width: 90, align: "right", sortValue: ({ raw }) => raw.status === "priced" ? raw.price : null, render: ({ raw }) => (raw.status === "priced" ? fig(rand(raw.price)) : "—") },
    { key: "top", label: "Top cover", width: 90, align: "right", sortValue: ({ raw }) => raw.highest_cover_zar, render: ({ raw }) => (raw.highest_cover_zar ? fig(rand(raw.highest_cover_zar)) : "—") },
    { key: "status", label: "Status", width: 126, sortValue: ({ status }) => status, render: ({ status }) => <Tag label={status} tone={TONE[status]} /> },
  ];
  return (
    <Page fit testID="history-page">
      <PageHead title={h.tab === "given" ? "Covers given" : "History"} sub={h.tab === "given" ? "Review your covers and their recorded outcomes." : "Review your vehicles and deal outcomes."}
        right={h.tab === "mine" ? <Btn small icon="download" label="Export CSV" onPress={h.exportCsv} disabled={h.loading || !!h.error} testID="history-export" /> : null} />
      {h.tab === "mine" ? <DealOutcomesLink /> : null}
      <Top h={h} g={g} />
      {h.tab === "mine" ? (
        <>
          <MineFilters h={h} />
          <DTable label="My cars" columns={MINE} rows={h.shown} rowKey={(r) => r.raw.id} testID="history-table"
            onOpen={(r) => router.push(`/vehicle/${r.raw.id}` as never)} empty={<Nothing h={h} text={NO_MATCH} />} />
        </>
      ) : g ? <GivenTab h={h} g={g} /> : null}
    </Page>
  );
}

/** `.list` row on the phone: photo, name and line, the tag and the figure on the right. */
function ListRow({ uri, name, line, tag, tone, amount, onPress, testID }: {
  uri: string | null; name: string; line: string; tag: string; tone: React.ComponentProps<typeof Tag>["tone"]; amount: string; onPress: () => void; testID: string;
}) {
  return (
    <Pressable onPress={onPress} accessibilityRole="link" testID={testID} style={({ pressed }) => [s.prow, pressed && { opacity: 0.85 }]}>
      <Thumb uri={uri} w={72} h={72} r={radius.thumbLg} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={s.pname}>{name}</Text>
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
const givenAt = (s: Given) => dayMonthYear(s.my_cover?.updated_at || s.my_cover?.created_at);

/**
 * Covers given (cover agents only): every cover this dealer gave, newest first, with what became of it. The list is
 * History's one "Covers I gave" (CoversGiven, #464): paged from /api/cover/mine?all=1, Load more, Retry on the page
 * that failed, each cover held once, a fresh list per scope. Drawn here as the prototype's table or phone list. The
 * pages are held by the screen (Screen), as the summary counts them too.
 */
function GivenTab({ h, g }: { h: History; g: GivenPages }) {
  const desk = useDesk();
  const router = useRouter();
  const open = (s: Given) => router.push(`/cover/${s.id}` as never);
  const [query, setQuery] = useState("");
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
  if (desk) {
    const COLS: Col<Given>[] = [
      { key: "photo", label: "", width: 72, render: (r) => <Thumb uri={photo(r)} w={72} h={48} r={8} /> },
      { key: "car", label: "Vehicle", flex: 1.6, sortValue: r => titleOf(r) || r.reference, render: (r) => carCell(titleOf(r) || r.reference, r.reference ?? "") },
      { key: "placed", label: "Placed", flex: 1, sortValue: r => sortDate(r.my_cover?.updated_at || r.my_cover?.created_at), render: (r) => givenAt(r) },
      { key: "amount", label: "Your cover", width: 130, align: "right", sortValue: r => r.my_cover?.price_zar, render: (r) => fig(rand(r.my_cover?.price_zar ?? 0)) },
      { key: "result", label: "Result", flex: 1, sortValue: r => givenOutcome(r.my_cover?.status), render: (r) => <Tag label={givenOutcome(r.my_cover?.status)} tone="line" /> },
    ];
    return (
      <>
        <Field value={query} onChangeText={setQuery} placeholder="Search vehicle, reference or VIN" accessibilityLabel="Search covers given" autoCorrect={false} />
        <DTable label="Covers given" columns={COLS} rows={rows.filter(r => [titleOf(r), r.reference, r.vin].join(" ").toLowerCase().includes(query.trim().toLowerCase()))}
          rowKey={(r) => r.my_cover?.id ?? r.id} onOpen={open} empty={query.trim() && rows.length ? <Empty text="No covers match your search." /> : empty} testID="history-given" />
        {foot}
      </>
    );
  }
  return (
    <View testID="history-given">
      {rows.map((r) => (
        <ListRow key={r.my_cover?.id ?? r.id} uri={photo(r)} name={titleOf(r) || r.reference} line={[r.reference, `placed ${givenAt(r)}`].filter(Boolean).join(" · ")}
          tag={givenOutcome(r.my_cover?.status)} tone={givenTone(r.my_cover?.status)} amount={rand(r.my_cover?.price_zar ?? 0)}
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
    <Page testID="history-page">
      <PageHead title="History" sub={<DealOutcomesLink />} right={
        h.tab === "mine" ? <Btn small icon="download" label="Export CSV" onPress={h.exportCsv} disabled={h.loading || !!h.error} testID="history-export" /> : null
      } style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }} />
      <Top h={h} g={g} />
      {h.tab === "mine" ? (
        <>
          <MineFilters h={h} />
          <View>
            {h.shown.map(({ raw: r, status }) => (
              <ListRow key={r.id} uri={photo(r)} name={titleOf(r)} line={[r.reference, r.mileage != null ? km(r.mileage) : null].filter(Boolean).join(" · ")}
                tag={status} tone={TONE[status]} amount={r.highest_cover_zar ? rand(r.highest_cover_zar) : "—"}
                onPress={() => router.push(`/vehicle/${r.id}` as never)} testID={`history-row-${r.id}`} />
            ))}
            {!h.shown.length ? <Nothing h={h} text={NO_MATCH} /> : null}
          </View>
        </>
      ) : g ? <GivenTab h={h} g={g} /> : null}
    </Page>
  );
}

/** A cover agent's covers given load with the screen: the summary counts them, and the Covers given tab lists them. */
function Screen() {
  const h = useHistory();
  const desk = useDesk();
  const draw = (g: GivenPages | null) => (desk ? <Desktop h={h} g={g} /> : <Phone h={h} g={g} />);
  return h.agent ? <CoversGivenPages render={draw} /> : draw(null);
}

/** Keyed by user and acting dealership: a change starts the screen afresh (filters, search, the old rows). */
export function HistoryRedesign() {
  return <Screen key={useScopeKey()} />;
}

const s = StyleSheet.create({
  desktopVehicle: { flexDirection: "row", alignItems: "center", gap: 9, width: "100%" },
  car: { ...heading(600), fontSize: 16, lineHeight: 18, color: C.white },
  sand: { ...TYPE.textSm, color: C.sand },
  fig: { ...heading(600), fontSize: 18, lineHeight: 27, color: C.white },
  h3: { ...heading(600), color: C.white },
  prow: { flexDirection: "row", alignItems: "center", gap: 14, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: C.mist },
  pname: { ...heading(600), fontSize: 24, lineHeight: 26, color: C.white },
});
