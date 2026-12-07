/**
 * History (#481), built from the prototype's `vHistory`, `histTable`, `histList` (app.js) and `.fitlist`, `.subs-t`,
 * `.list` (styles.css, desktop.css). Timeframe chips, the summary, then My cars (search, status chips, a table on the
 * desktop, a list on the phone) and, for a cover agent, Covers given. Desktop tables fit the window.
 */
import React from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";

import { heading, TYPE } from "../fonts";
import { dayMonthYear, km, rand } from "../format";
import { Page, PageHead } from "../Page";
import { Select } from "../submit/controls";
import { DTable, type Col } from "../Table";
import { C, radius, useDesk } from "../tokens";
import { Btn, Chip, Chips, Empty, Field, TabsBar, Tag } from "../ui";
import { useScopeKey } from "../useScopeKey";
import { titleOf } from "../vehicle/model";
import { CHIPS, TIMEFRAMES, TONE } from "./model";
import { useHistory, type History } from "./useHistory";

type Mine = History["shown"][number];
type Given = NonNullable<History["covers"]>[number];

const NO_MATCH = "Nothing matches. Try another timeframe or clear the search.";
const NO_GIVEN = "No covers given in this timeframe.";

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
  const labels = h.months.map((m) => m.label);
  const toMonth = (l: string) => h.months.find((m) => m.label === l)?.m ?? h.custom[0];
  return (
    <View style={{ gap: 10 }}>
      <View role="group" accessibilityLabel="Timeframe">
        <Chips scroll>
          {TIMEFRAMES.map((o) => <Chip key={o.key} label={o.label} on={h.tf === o.key} onPress={() => h.setTf(o.key)} testID={`history-tf-${o.key}`} />)}
        </Chips>
      </View>
      {h.tf === "custom" ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View style={{ width: 120 }}>
            <Select title="From" value={labels.find((l) => toMonth(l) === h.custom[0]) ?? null} options={labels}
              onChange={(l) => h.setCustom([toMonth(l), h.custom[1]])} testID="history-from" />
          </View>
          <Text style={s.sand}>to</Text>
          <View style={{ width: 120 }}>
            <Select title="To" value={labels.find((l) => toMonth(l) === h.custom[1]) ?? null} options={labels}
              onChange={(l) => h.setCustom([h.custom[0], toMonth(l)])} testID="history-to" />
          </View>
        </View>
      ) : null}
    </View>
  );
}

/** Above the tables: the timeframe, the summary, a refresh failure, and the tabs for a cover agent. */
function Top({ h }: { h: History }) {
  const desk = useDesk();
  return (
    <>
      <Timeframe h={h} />
      <Text accessibilityRole="header" style={[s.h3, { fontSize: desk ? 18 : 24, lineHeight: desk ? 21 : 26 }]} testID="history-summary">{h.summary}</Text>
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

function Desktop({ h }: { h: History }) {
  const router = useRouter();
  const MINE: Col<Mine>[] = [
    { key: "photo", label: "", width: 72, render: ({ raw }) => <Thumb uri={photo(raw)} w={72} h={48} r={8} /> },
    { key: "car", label: "Vehicle", flex: 1.6, render: ({ raw }) => carCell(titleOf(raw), raw.reference ?? "") },
    { key: "submitted", label: "Submitted", width: 120, render: ({ raw }) => dayMonthYear(raw.created_at) },
    { key: "km", label: "Mileage", width: 110, align: "right", render: ({ raw }) => (raw.mileage != null ? km(raw.mileage) : "—") },
    { key: "val", label: "Valuation", width: 120, align: "right", render: ({ raw }) => (raw.status === "priced" ? fig(rand(raw.price)) : "—") },
    { key: "top", label: "Top cover", width: 120, align: "right", render: ({ raw }) => (raw.highest_cover_zar ? fig(rand(raw.highest_cover_zar)) : "—") },
    { key: "status", label: "Status", flex: 0.8, render: ({ status }) => <Tag label={status} tone={TONE[status]} /> },
  ];
  const GIVEN: Col<Given>[] = [
    { key: "photo", label: "", width: 72, render: ({ raw }) => <Thumb uri={photo(raw)} w={72} h={48} r={8} /> },
    { key: "car", label: "Vehicle", flex: 1.6, render: ({ raw }) => carCell(titleOf(raw), raw.reference ?? "") },
    { key: "placed", label: "Placed", flex: 1, render: (g) => dayMonthYear(g.at) },
    { key: "amount", label: "Your cover", width: 130, align: "right", render: (g) => fig(rand(g.amount)) },
    { key: "result", label: "Result", flex: 1, render: (g) => <Tag label={g.result} tone="line" /> },
  ];
  return (
    <Page fit testID="history-page">
      <PageHead title="History" right={
        <Btn small icon="download" label="Export CSV" onPress={h.exportCsv} disabled={h.loading || !!h.error} testID="history-export" />
      } />
      <Top h={h} />
      {h.tab === "mine" ? (
        <>
          <MineFilters h={h} />
          <DTable label="My cars" columns={MINE} rows={h.shown} rowKey={(r) => r.raw.id} testID="history-table"
            onOpen={(r) => router.push(`/vehicle/${r.raw.id}` as never)} empty={<Nothing h={h} text={NO_MATCH} />} />
        </>
      ) : (
        <DTable label="Covers given" columns={GIVEN} rows={h.covers ?? []} rowKey={(g) => g.raw.id} testID="history-given"
          onOpen={(g) => router.push(`/cover/${g.raw.id}` as never)} empty={<Nothing h={h} text={NO_GIVEN} />} />
      )}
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

function Phone({ h }: { h: History }) {
  const router = useRouter();
  return (
    <Page testID="history-page">
      <PageHead title="History" right={
        <Btn small icon="download" label="Export CSV" onPress={h.exportCsv} disabled={h.loading || !!h.error} testID="history-export" />
      } style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }} />
      <Top h={h} />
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
      ) : (
        <View>
          {(h.covers ?? []).map((g) => (
            <ListRow key={g.raw.id} uri={photo(g.raw)} name={titleOf(g.raw)} line={`${g.raw.reference ?? ""} · placed ${dayMonthYear(g.at)}`}
              tag={g.result} tone={g.result === "Accepted" ? "green" : g.result === "Open" ? "white" : "dim"} amount={rand(g.amount)}
              onPress={() => router.push(`/cover/${g.raw.id}` as never)} testID={`history-given-${g.raw.id}`} />
          ))}
          {!h.covers?.length ? <Nothing h={h} text={NO_GIVEN} /> : null}
        </View>
      )}
    </Page>
  );
}

function Screen() {
  const h = useHistory();
  return useDesk() ? <Desktop h={h} /> : <Phone h={h} />;
}

/** Keyed by user and acting dealership: a change starts the screen afresh (filters, search, the old rows). */
export function HistoryRedesign() {
  return <Screen key={useScopeKey()} />;
}

const s = StyleSheet.create({
  car: { ...heading(600), fontSize: 16, lineHeight: 18, color: C.white },
  sand: { ...TYPE.textSm, color: C.sand },
  fig: { ...heading(600), fontSize: 18, lineHeight: 27, color: C.white },
  h3: { ...heading(600), color: C.white },
  prow: { flexDirection: "row", alignItems: "center", gap: 14, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: C.mist },
  pname: { ...heading(600), fontSize: 24, lineHeight: 26, color: C.white },
});
