/**
 * Home (#477), built from the prototype's `vHome` and `homeDesk` (app.js) and `.home-d`, `.dh-*`, `.todo*`, `.scanbig`,
 * `.queue`, `.tile` (styles.css, desktop.css). Desktop: the to-do table as the main column, with the new-covers banner
 * and filter chips, and a rail of This month, Recent activity, Market and Industry news. Phone: Get cover, the Give
 * cover queue card, then the cars ready to sell as photo tiles.
 */
import React, { useState } from "react";
import { Image, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useRouter } from "expo-router";

import { body, heading, TYPE } from "../fonts";
import { km, rand } from "../format";
import { NavIcon } from "../NavIcon";
import { Page, PageHead } from "../Page";
import { DTable, type Col } from "../Table";
import { C, radius, useDesk } from "../tokens";
import { Btn, Callout, Chip, Chips, Empty, Field, Panel, Row, Rows, Sec, Tag, TextLink } from "../ui";
import { titleOf } from "../vehicle/model";
import { activity, coverRange, coversLine, feedState, inFilter, left, mineLabel, month, sinceList, TODO_FILTERS, when, type Todo, type TodoFilter } from "./model";
import { WorkspaceControls, type ViewMode } from "../WorkspaceControls";
import { statusOf } from "../carStatus";
import { useNow } from "../useNow";
import { SAMPLE_MARKET, SAMPLE_NEWS } from "./sample";
import { NO_AGENT, useHome, type Home } from "./useHome";

export { NO_AGENT, dealershipLabel } from "./useHome";

const DAY = 86_400_000;
const sand = { ...TYPE.textSm, color: C.sand };
const fig = { ...heading(600), fontSize: 18, lineHeight: 27, color: C.white };
const photo = (s: Record<string, any>) => s.front_photo ?? s.thumbnail ?? null;

/** `.th` / `.dthumb`: the car's photo, slate while there is none. */
function Thumb({ uri, w, h, r }: { uri?: string | null; w: number; h: number; r: number }) {
  return (
    <View style={{ width: w, height: h, borderRadius: r, backgroundColor: C.slate, overflow: "hidden" }}>
      {uri ? <Image source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="cover" accessibilityIgnoresInvertColors /> : null}
    </View>
  );
}

/** The sub line under the dealership's name: ready to sell in amber, then the queue and awaiting valuation. */
function SubLine({ h, phone }: { h: Home; phone?: boolean }) {
  const rest = [h.waitLine, phone ? null : h.valuingLine].filter(Boolean);
  return (
    <Text style={[TYPE.textMd, { color: C.sand }]} testID="home-sub">
      <Text style={{ color: h.calls ? C.amber : C.sand }}>{h.readyLine}</Text>
      {rest.length ? ` · ${rest.join(" · ")}` : ""}
    </Text>
  );
}

/** A failed load: said, with Retry; what loaded before stays. */
function LoadError({ h }: { h: Home }) {
  if (!h.error) return null;
  return (
    <Callout testID="home-counts-error">
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <Text style={[sand, { flex: 1, color: C.white }]}>{`Couldn't load your Home (${h.error}).`}</Text>
        <Btn small label="Retry" onPress={h.reload} testID="home-counts-retry" />
      </View>
    </Callout>
  );
}

// ---------------------------------------------------------------- desktop

function NewBanner({ h }: { h: Home }) {
  const router = useRouter();
  const groups = h.data ? sinceList(h.data.mine, h.data.covers, h.since) : [];
  const n = groups.reduce((a, g) => a + g.fresh.length, 0);
  if (!n) return h.unreadLine ? <Text style={sand} testID="home-unread">{h.unreadLine}</Text> : null;
  return (
    <View style={s.newBanner} testID="home-new">
      <Text style={[body(700), { fontSize: 24, color: C.green }]}>{n}</Text>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={[body(700), { color: C.white, fontSize: 16 }]}>{`New cover${n > 1 ? "s" : ""} since your last visit · on ${groups.length} car${groups.length > 1 ? "s" : ""}`}</Text>
        <Text style={sand}>Any cover can be chosen.</Text>
        {h.unreadLine ? <Text style={sand} testID="home-unread">{h.unreadLine}</Text> : null}
      </View>
      <TextLink label="See what's new →" onPress={() => router.push("/since" as never)} testID="home-since" style={{ color: C.green }} />
    </View>
  );
}

/** Home's dedicated photo-first card. Do not reuse desktop table cells as a grid. */
function HomeCar({ t, h, now, open, width }: { t: Todo; h: Home; now: number; open: () => void; width: "32%" | "48.5%" }) {
  const name = titleOf(t.s), uri = photo(t.s), state = feedState(t, now);
  const label = t.k === "call" ? "Ready to sell" : t.k === "give" ? "Cover needed" : mineLabel(t.s);
  const color = t.k === "call" ? C.green : t.k === "give" ? C.amber : C.sand;
  const count = t.s.open_cover_count ?? t.s.cover_count ?? 0;
  const action = t.k === "call" ? "Choose a cover" : t.k === "give" ? "Give cover" : "Open";
  return <View style={[s.homeCard, { width }]} testID={`home-card-${t.id}`}>
    <Pressable accessibilityRole="link" accessibilityLabel={`Open ${name}`} onPress={open} style={s.cardPhoto}>
      {uri ? <Image source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="cover" accessibilityIgnoresInvertColors /> : <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}><NavIcon name="gallery" size={24} color={C.fog} /></View>}
      <View style={s.photoBadges}>
        <View style={s.timer}><NavIcon name="clock" size={15} color={C.amber} /><Text style={[body(700), { color: C.amber, fontSize: 14 }]}>{state === "in" ? left(t.at, now) : state === "out" ? "Out of the feed" : "—"}</Text></View>
        <View style={[s.status, { backgroundColor: color }]}><Text style={[body(700), { fontSize: 12, color: C.void }]}>{label}</Text></View>
      </View>
    </Pressable>
    <View style={s.cardBody}>
      <Text style={[body(700), { fontSize: 16, lineHeight: 21, color: C.white }]}>{name}</Text>
      <Text style={sand}>{[t.s.reference, t.s.mileage != null ? km(t.s.mileage) : null, t.k === "give" ? t.s.dealership_province : null].filter(Boolean).join(" · ")}</Text>
      {t.k === "call" ? <View style={s.valueLine}><Text style={[body(700), { fontSize: 14, color: C.white }]}>{`${count} cover${count === 1 ? "" : "s"}`}</Text><Text style={sand}>|</Text><Text style={[TYPE.textSm, { color: C.white }]}>{coverRange(t.s, h.data?.covers[t.id])}</Text>{t.isNew ? <Tag label="New covers" tone="green" /> : null}</View> : t.k === "mine" ? <Text style={sand}>{`Covers: ${coversLine(t.s)}`}</Text> : t.declined != null ? <Tag label={`Declined ${rand(t.declined)} · give another price`} tone="amber" /> : null}
      {state === "out" ? <Text style={sand}>covers stay open</Text> : state === "in" ? <Text style={[TYPE.textXs, { color: C.sand }]}>left in the feed</Text> : null}
      <Btn small block kind={t.k === "call" ? "primary" : "ghost"} label={action} onPress={open} accessibilityLabel={t.k === "call" ? `Choose a cover for ${name}` : t.k === "give" ? `Give cover on ${name}` : `Open ${name}`} testID={`home-${t.k === "call" ? "choose" : t.k === "give" ? "give" : "open"}-${t.id}`} style={{ borderRadius: 7, marginTop: "auto" }} />
    </View>
  </View>;
}

function ToDo({ h }: { h: Home }) {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const [f, setF] = useState<TodoFilter | "await">("all");
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<ViewMode>("grid");
  const [filtersOpen, setFiltersOpen] = useState(true);
  const [reverse, setReverse] = useState(false);
  const [page, setPage] = useState(0);
  const now = useNow(); // the list's times tick while Home is open (#676 review)
  const filters = TODO_FILTERS.filter((x) => !x.agent || h.agent);
  const matches = (key: TodoFilter | "await", t: Todo) => key === "await" ? t.k === "mine" && statusOf(t.s) === "await" : inFilter(key, t, now);
  const q = query.trim().toLowerCase();
  const shown = h.items.filter(t => matches(f, t) && (!q || [titleOf(t.s), t.s.reference].filter(Boolean).join(" ").toLowerCase().includes(q)));
  if (reverse) shown.sort((a, b) => {
    const priority = (t: Todo) => t.k === "give" && t.declined != null ? 0 : 1;
    return priority(a) - priority(b) || (b.at ?? -Infinity) - (a.at ?? -Infinity);
  });
  const hot = (t: Todo) => feedState(t, now) === "in" && t.at! - now <= DAY;
  const open = (t: Todo) => router.push((t.k === "give" ? `/cover/${t.id}` : `/vehicle/${t.id}`) as never);
  const cols: Col<Todo>[] = [
    ...(width >= 1100 ? [{ key: "photo", label: "", width: 72, render: (t: Todo) => <Thumb uri={photo(t.s)} w={72} h={48} r={8} /> }] : []),
    { key: "car", label: "Car", flex: 1.6, render: (t) => (
      <View style={{ gap: 2 }}>
        <Text style={[heading(600), { fontSize: 16, lineHeight: 18, color: C.white }]}>{titleOf(t.s)}</Text>
        <Text style={sand}>{[t.s.reference, t.k === "give" ? t.s.dealership_province : null].filter(Boolean).join(" · ")}</Text>
        {t.k === "call" && t.isNew ? <Tag label="New covers" style={{ marginTop: 4 }} /> : null}
        {t.k === "mine" ? <Tag label={mineLabel(t.s)} style={{ marginTop: 4 }} /> : null}
        {t.k === "give" && t.declined != null ? <Tag label={`Declined ${rand(t.declined)} · give another price`} style={{ marginTop: 4 }} /> : null}
      </View>
    ) },
    { key: "value", label: "Covers or trade value", flex: 1.1, align: "right", render: (t) => (
      <View style={{ alignItems: "flex-end" }}>
        {t.k === "call" ? (
          <>
            <Text style={sand}>{`${t.s.open_cover_count ?? t.s.cover_count} cover${(t.s.open_cover_count ?? t.s.cover_count) === 1 ? "" : "s"}`}</Text>
            <Text style={[fig, { textAlign: "right" }]}>{coverRange(t.s, h.data?.covers[t.id])}</Text>
          </>
        ) : t.k === "mine" ? (
          <>
            <Text style={sand}>Covers</Text>
            <Text style={[body(600), { fontSize: 16, lineHeight: 27, color: C.white }]}>{coversLine(t.s)}</Text>
          </>
        ) : (
          <>
            <Text style={sand}>Mileage</Text>
            <Text style={[body(600), { fontSize: 16, lineHeight: 27, color: C.white }]}>{t.s.mileage != null ? km(t.s.mileage) : "—"}</Text>
          </>
        )}
      </View>
    ) },
    { key: "feed", label: "Live feed", width: 130, align: "right", render: (t) => (
      <View style={{ alignItems: "flex-end" }}>
        {feedState(t, now) === "unknown" ? <Text style={sand}>—</Text> : feedState(t, now) === "in" ? (
          <>
            <Text style={[TYPE.textSm, { color: t.k === "give" && hot(t) ? C.amber : C.white }]}>{left(t.at, now)}</Text>
            <Text style={sand}>left in the feed</Text>
          </>
        ) : (
          <>
            <Text style={sand}>Out of the feed</Text>
            <Text style={sand}>covers stay open</Text>
          </>
        )}
      </View>
    ) },
    { key: "act", label: "", width: 150, align: "right", render: (t) => t.k === "call"
      ? <Btn small label="Choose a cover" onPress={() => router.push(`/vehicle/${t.id}` as never)} accessibilityLabel={`Choose a cover for ${titleOf(t.s)}`} testID={`home-choose-${t.id}`} />
      : t.k === "mine"
      ? <Btn small kind="ghost" label="Open" onPress={() => router.push(`/vehicle/${t.id}` as never)} accessibilityLabel={`Open ${titleOf(t.s)}`} testID={`home-open-${t.id}`} />
      : <Btn small kind={hot(t) ? "primary" : "ghost"} label="Give cover" onPress={() => router.push(`/cover/${t.id}` as never)} accessibilityLabel={`Give cover on ${titleOf(t.s)}`} testID={`home-give-${t.id}`} /> },
  ];
  const empty = h.items.length
    ? <Empty text="Nothing matches this filter."><TextLink label="Show all" size={14} onPress={() => { setF("all"); setQuery(""); setPage(0); }} /></Empty>
    : <Empty text={h.data ? "No open cars right now. New cars and covers show here." : h.error ? "Couldn't load your cars." : "Checking…"} />;
  return (
    <Panel flat style={{ gap: 10 }} testID="home-todo"> 
      <NewBanner h={h} />
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}><Text style={[body(600), { color: C.sand, fontSize: 14 }]}>{reverse ? "Cars, latest first" : "Cars, soonest first"}</Text>
      <View style={{ flexDirection: "row", alignItems: "center" }}>
        <TextLink label="Submissions" size={14} onPress={() => router.push("/submissions" as never)} />
        {h.agent ? <Text style={sand}>{" · "}</Text> : null}
        {h.agent ? <TextLink label="Cover queue" size={14} onPress={() => router.push("/cover" as never)} /> : null}
      </View>
      </View>
      <WorkspaceControls query={query} onQuery={v => { setQuery(v); setPage(0); }} placeholder="Search vehicles or reference" filtersOpen={filtersOpen} onFilters={() => setFiltersOpen(v => !v)} sortLabel={reverse ? "Latest first" : "Soonest first"} onSort={() => { setReverse(v => !v); setPage(0); }} mode={mode} onMode={setMode} searchID="home-search" />
      {filtersOpen ? <View role="group" accessibilityLabel="Filter the to-do list">
        <Chips>
          {filters.map((x) => <Chip key={x.key} label={`${x.label} · ${h.items.filter((t) => matches(x.key, t)).length}`} on={f === x.key} onPress={() => { setF(x.key); setPage(0); }} testID={`home-f-${x.key}`} />)}
          <Chip label={`Awaiting valuation · ${h.items.filter(t => matches("await", t)).length}`} on={f === "await"} onPress={() => { setF("await"); setPage(0); }} testID="home-f-await" />
        </Chips>
      </View> : null}
      <CutNote h={h} />
      {mode === "grid" ? (shown.length ? <><View style={s.cardGrid}>{shown.slice(Math.min(page, Math.max(0, Math.ceil(shown.length / 12) - 1)) * 12, (Math.min(page, Math.max(0, Math.ceil(shown.length / 12) - 1)) + 1) * 12).map(t => <HomeCar key={`${t.k}-${t.id}`} t={t} h={h} now={now} open={() => open(t)} width={width >= 1280 ? "32%" : "48.5%"} />)}</View>{shown.length > 12 ? <View style={s.valueLine}><Btn small label="Previous" disabled={page <= 0} onPress={() => setPage(p => Math.max(0, p - 1))} /><Text style={sand}>{`${Math.min(page + 1, Math.ceil(shown.length / 12))} / ${Math.ceil(shown.length / 12)}`}</Text><Btn small label="Next" disabled={page + 1 >= Math.ceil(shown.length / 12)} onPress={() => setPage(p => p + 1)} /></View> : null}</> : empty) : <DTable flat style={{ height: 460, flex: 0 }} label="To do" columns={cols} rows={shown} rowKey={(t) => `${t.k}-${t.id}`} onOpen={open} empty={empty} testID="home-todo-table" />}
    </Panel>
  );
}

function RailPanels({ h }: { h: Home }) {
  const router = useRouter();
  const m = h.data ? month(h.data.mine, h.data.given, new Date(h.now)) : null;
  const acts = h.data ? activity(h.data.mine, h.data.queue, h.data.given ?? [], h.data.covers, h.now) : [];
  const n = (v: number | null | undefined) => (v == null ? "–" : String(v));
  return (
    <View style={s.summaryGrid}>
      <View style={s.monthStrip} testID="home-month">
        <Text style={[body(700), { fontSize: 14, color: C.white }]}>This month:</Text>
        <Text style={sand}>Cars submitted  <Text style={{ color: C.white }}>{n(m?.submitted)}</Text></Text>
        <Text style={sand}>Deals done  <Text style={{ color: C.white }}>{n(m?.done)}</Text></Text>
        {h.agent ? <Text style={sand}>Covers given  <Text style={{ color: C.white }}>{`${n(m?.given)}${h.data?.givenCut ? "+" : ""}`}</Text></Text> : null}
        <View style={{ flex: 1 }} /><TextLink label="Recent activity →" onPress={() => router.push("/history" as never)} style={{ color: C.green }} />
      </View>
      <Panel style={s.summaryPanel} title="Recent activity" right={<TextLink label="History" size={14} onPress={() => router.push("/history" as never)} />} testID="home-activity">
        {acts.length ? (
          <Rows>
            {acts.map((a, i) => (
              <Pressable key={i} onPress={() => router.push(a.to as never)} accessibilityRole="link" style={s.act}>
                {({ hovered }: any) => (
                  <>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={[TYPE.textMd, { color: C.white, textDecorationLine: hovered ? "underline" : "none" }]}>{a.text}</Text>
                      <Text style={sand}>{when(a.at, h.now)}</Text>
                    </View>
                    {a.value ? <Text style={[body(700), { fontSize: 16, color: C.white, fontVariant: ["tabular-nums"] }]}>{a.value}</Text> : null}
                  </>
                )}
              </Pressable>
            ))}
          </Rows>
        ) : <Text style={sand}>{h.data ? "Nothing yet. Covers and new cars show here." : "Checking…"}</Text>}
        {h.unreadLine ? <Text style={sand}>{"Covers on some of your cars aren't shown here."}</Text> : null}
      </Panel>
      {/* Market and Industry news: sample data until real sources are chosen (see sample.ts). */}
      <Panel style={s.summaryPanel} title="Market" right={<Text style={sand}>Sample figures</Text>} testID="home-market">
        <Rows>
          {SAMPLE_MARKET.map(([label, value, change, dir]) => (
            <View key={label} style={s.mkt}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={[TYPE.textMd, { color: C.sand }]}>{label}</Text>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                  {dir ? <NavIcon name={dir === "up" ? "up" : "downArrow"} size={14} color={C.sand} /> : null}
                  <Text style={sand}>{change}</Text>
                </View>
              </View>
              <Text style={fig}>{value}</Text>
            </View>
          ))}
        </Rows>
      </Panel>
      <Panel style={s.summaryPanel} title="Industry news" right={<Text style={sand}>Sample headlines</Text>} testID="home-news">
        <Rows>
          {SAMPLE_NEWS.map(([headline, days]) => (
            <View key={headline} style={{ gap: 2, paddingVertical: 10 }}>
              <Text style={[body(600), { fontSize: 14, lineHeight: 19, color: C.white }]}>{headline}</Text>
              <Text style={sand}>{days === 1 ? "Yesterday" : `${days} days ago`}</Text>
            </View>
          ))}
        </Rows>
      </Panel>
    </View>
  );
}

function Desktop({ h }: { h: Home }) {
  const router = useRouter();
  return (
    <Page testID="home-page">
      <PageHead title={h.dealership || "Home"} sub={<SubLine h={h} />}
        right={<Btn kind="primary" icon="getCover" label="Get cover" onPress={() => router.push("/get-cover" as never)} testID="home-get-cover" />} />
      <LoadError h={h} />
      <ToDo h={h} />
      <RailPanels h={h} />
    </Page>
  );
}

// ---------------------------------------------------------------- phone

function Phone({ h }: { h: Home }) {
  const router = useRouter();
  const waiting = h.items.filter((t) => t.k === "give");
  return (
    <Page testID="home-page">
      <View>
        <Text accessibilityRole="header" style={[TYPE.displayMd, { color: C.white }]}>{h.dealership || "Home"}</Text>
        <View style={{ marginTop: 6 }}><SubLine h={h} phone /></View>
        <Pressable onPress={() => router.push("/scan" as never)} accessibilityRole="button" testID="home-scan" style={({ pressed }) => [s.scanbig, pressed && { opacity: 0.9 }]}>
          <View style={{ flex: 1 }}>
            <Text style={[TYPE.displayMd, { color: C.void }]}>Get cover</Text>
            <Text style={[TYPE.textSm, { color: C.void }]}>Scan the licence disc or upload a photo</Text>
          </View>
          <NavIcon name="getCover" size={22} color={C.void} />
        </Pressable>
      </View>
      <LoadError h={h} />
      <View>
        <Sec title="Give cover" style={{ marginTop: 14 }} />
        <Pressable onPress={() => router.push("/cover" as never)} disabled={!h.agent} accessibilityRole="button" testID="home-cover"
          accessibilityState={{ disabled: !h.agent }} style={({ pressed }) => [s.queue, pressed && { opacity: 0.85 }]}>
          {h.agent && waiting.length ? (
            <View style={{ flexDirection: "row" }}>
              {waiting.slice(0, 4).map((t, i) => <View key={t.id} style={[s.stk, i > 0 && { marginLeft: -14 }]}><Thumb uri={photo(t.s)} w={40} h={54} r={8} /></View>)}
            </View>
          ) : null}
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={[TYPE.displaySm, { color: C.white }]}>{!h.agent ? "Give cover" : !h.data ? (h.error ? "Couldn't check" : "Checking…") : waiting.length ? `${waiting.length}${h.data.queueCut ? "+" : ""} car${waiting.length === 1 && !h.data.queueCut ? "" : "s"} waiting` : "Queue clear"}</Text>
            <Text style={sand}>{!h.agent ? NO_AGENT : waiting.length ? "Place your cover, one car at a time" : "New cars appear here as dealers submit them"}</Text>
          </View>
          {h.agent ? <NavIcon name="chevron" size={22} color={C.white} /> : null}
        </Pressable>
      </View>
      <PhoneCars h={h} />
    </Page>
  );
}

/** Said under the filters when the server cut your cars at its limit (its newest first): never shown as if complete. */
function CutNote({ h }: { h: Home }) {
  return h.data?.mineCut
    ? <Text style={[sand, { marginBottom: 8 }]} testID="home-cut">Only your newest cars are listed here. Open Submissions for the rest.</Text>
    : null;
}

/** The phone's list (#676 review): the same filters and rows as desktop, one car per row, soonest out of the feed
 *  first; a row opens the car (yours) or Give cover (another dealer's). */
function PhoneCars({ h }: { h: Home }) {
  const router = useRouter();
  const [f, setF] = useState<TodoFilter>("all");
  const [q, setQ] = useState("");
  const now = useNow();
  const filters = TODO_FILTERS.filter((x) => !x.agent || h.agent);
  const needle = q.trim().toLowerCase();
  const shown = h.items.filter((t) => inFilter(f, t, now) && (!needle || [titleOf(t.s), t.s.reference].filter(Boolean).join(" ").toLowerCase().includes(needle)));
  const sub = (t: Todo) => t.k === "call" ? `${coverRange(t.s, h.data?.covers[t.id])} · ${coversLine(t.s)}`
    : t.k === "mine" ? `${mineLabel(t.s)} · ${coversLine(t.s)}`
    : t.declined != null ? `Declined ${rand(t.declined)} · give another price` : "Give cover";
  const feed = (t: Todo) => { const st = feedState(t, now); return st === "in" ? `${left(t.at, now)} left` : st === "out" ? "Out of the feed" : "—"; };
  return (
    <View>
      <Sec title="Your cars" style={{ marginTop: 14 }} />
      {h.unreadLine ? <Text style={[sand, { marginBottom: 12 }]} testID="home-unread">{h.unreadLine}</Text> : null}
      <Field value={q} onChangeText={setQ} placeholder="Search vehicles or reference" accessibilityLabel="Search your cars" autoCorrect={false} testID="home-phone-search" style={{ marginBottom: 12 }} />
      <View role="group" accessibilityLabel="Filter your cars">
        <Chips>
          {filters.map((x) => <Chip key={x.key} label={`${x.label} · ${h.items.filter((t) => inFilter(x.key, t, now)).length}`} on={f === x.key} onPress={() => setF(x.key)} testID={`home-pf-${x.key}`} />)}
        </Chips>
      </View>
      <CutNote h={h} />
      {shown.length ? (
        <Rows>
          {shown.map((t) => (
            <Pressable key={`${t.k}-${t.id}`} onPress={() => router.push((t.k === "give" ? `/cover/${t.id}` : `/vehicle/${t.id}`) as never)}
              accessibilityRole="link" testID={`home-row-${t.id}`} style={s.act}>
              <Thumb uri={photo(t.s)} w={56} h={40} r={8} />
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text style={[TYPE.textMd, { color: C.white }]} numberOfLines={1}>{titleOf(t.s)}</Text>
                <Text style={sand} numberOfLines={1}>{[t.s.reference, sub(t)].filter(Boolean).join(" · ")}</Text>
              </View>
              <Text style={sand}>{feed(t)}</Text>
            </Pressable>
          ))}
        </Rows>
      ) : (
        <Panel>
          <Text style={[TYPE.textMd, { color: C.sand }]}>{!h.data ? (h.error ? "Couldn't load your cars." : "Checking…") : h.items.length ? "Nothing matches this filter." : "No open cars right now. New cars and covers show here."}</Text>
          {h.data ? <Btn kind="link" label="See all submissions" onPress={() => router.push("/submissions" as never)} /> : null}
        </Panel>
      )}
    </View>
  );
}

export function HomeRedesign() {
  const h = useHome();
  return useDesk() ? <Desktop h={h} /> : <Phone h={h} />;
}


const s = StyleSheet.create({
  newBanner: { flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: C.greenTint, borderColor: C.green, borderWidth: 1, borderRadius: 8, paddingHorizontal: 14, paddingVertical: 6 },
  cardGrid: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", gap: 10 },
  homeCard: { borderWidth: 1, borderColor: C.mist, borderRadius: 10, overflow: "hidden", backgroundColor: C.ink },
  cardPhoto: { aspectRatio: 3.35, backgroundColor: C.slate },
  photoBadges: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", padding: 8, gap: 6 },
  timer: { flexDirection: "row", gap: 5, alignItems: "center", backgroundColor: C.void, borderRadius: 8, paddingHorizontal: 7, paddingVertical: 3 },
  status: { paddingVertical: 3, paddingHorizontal: 8, borderRadius: 8 },
  cardBody: { paddingHorizontal: 12, paddingVertical: 8, gap: 3, flex: 1 },
  valueLine: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  monthStrip: { width: "100%", flexDirection: "row", flexWrap: "wrap", alignItems: "center", borderTopWidth: 1, borderBottomWidth: 1, borderColor: C.mist, paddingVertical: 10, gap: 20 },
  summaryGrid: { flexDirection: "row", flexWrap: "wrap", gap: 12, alignItems: "flex-start" },
  summaryPanel: { flexBasis: 300, flexGrow: 1, minWidth: 0 },
  act: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, paddingVertical: 8 },
  mkt: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 14, paddingVertical: 14 },
  scanbig: { flexDirection: "row", alignItems: "center", minHeight: 92, paddingHorizontal: 22, borderRadius: radius.tile, backgroundColor: C.white, marginTop: 22 },
  queue: { flexDirection: "row", alignItems: "center", gap: 16, padding: 18, borderWidth: 1.5, borderColor: C.mist, borderRadius: radius.tile },
  stk: { borderWidth: 2, borderColor: C.void, borderRadius: 10 },
});
