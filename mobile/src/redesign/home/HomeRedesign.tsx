import { measureNavigation } from "@/src/utils/navigationPerformance";
import { useCoverPreviewPrefetch } from "../give/useCoverPreviewPrefetch";
import { useReadScope } from "../useSessionLists";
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
import { Columns, Main, Page, PageHead, Rail } from "../Page";
import { DTable, type Col } from "../Table";
import { C, radius, useDesk } from "../tokens";
import { Btn, Callout, Chip, Chips, Empty, Panel, Row, Rows, Sec, Tag, TextLink } from "../ui";
import { titleOf } from "../vehicle/model";
import { activity, coverRange, coversLine, feedState, inFilter, left, mineLabel, month, sinceList, TODO_FILTERS, when, type Todo, type TodoFilter } from "./model";
import { useNow } from "../useNow";
import { SAMPLE_MARKET, SAMPLE_NEWS } from "./sample";
import { NO_AGENT, useHome, type Home } from "./useHome";
import { useScreenPerformance } from "@/src/utils/useScreenPerformance";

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
    <Callout tone="ok" testID="home-new">
      <View style={{ flexDirection: "row", alignItems: "center", gap: 14 }}>
        <Text style={[heading(700), { fontSize: 40, lineHeight: 40, color: C.green }]}>{n}</Text>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={[body(700), { fontSize: 16, lineHeight: 24, color: C.green }]}>{`New cover${n > 1 ? "s" : ""} since your last visit`}</Text>
          <Text style={sand}>{`On ${groups.length} of your car${groups.length > 1 ? "s" : ""}. Any cover can be chosen.`}</Text>
          {h.unreadLine ? <Text style={sand} testID="home-unread">{h.unreadLine}</Text> : null}
        </View>
        <Btn kind="primary" small label="See what's new" onPress={() => measureNavigation("/since", () => router.push("/since" as never))} testID="home-since" />
      </View>
    </Callout>
  );
}

function ToDo({ h, scope }: { h: Home; scope: string }) {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const [f, setF] = useState<TodoFilter>("all");
  const now = useNow(); // the list's times tick while Home is open (#676 review)
  const filters = TODO_FILTERS.filter((x) => !x.agent || h.agent);
  const shown = h.items.filter((t) => inFilter(f, t, now));
  const hot = (t: Todo) => feedState(t, now) === "in" && t.at! - now <= DAY;
  const prefetch = useCoverPreviewPrefetch("owner");
  const open = (t: Todo) => measureNavigation((t.k === "give" ? `/cover/${t.id}` : `/vehicle/${t.id}`), () => router.push((t.k === "give" ? `/cover/${t.id}` : `/vehicle/${t.id}`) as never));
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
      ? <Btn small label="Choose a cover" onPress={() => measureNavigation(`/vehicle/${t.id}`, () => router.push(`/vehicle/${t.id}` as never))} accessibilityLabel={`Choose a cover for ${titleOf(t.s)}`} testID={`home-choose-${t.id}`} />
      : t.k === "mine"
      ? <Btn small kind="ghost" label="Open" onPress={() => measureNavigation(`/vehicle/${t.id}`, () => router.push(`/vehicle/${t.id}` as never))} accessibilityLabel={`Open ${titleOf(t.s)}`} testID={`home-open-${t.id}`} />
      : <Btn small kind={hot(t) ? "primary" : "ghost"} label="Give cover" onPress={() => measureNavigation(`/cover/${t.id}`, () => router.push(`/cover/${t.id}` as never))} accessibilityLabel={`Give cover on ${titleOf(t.s)}`} testID={`home-give-${t.id}`} /> },
  ];
  const empty = h.items.length
    ? <Empty text="Nothing matches this filter."><TextLink label="Show all" size={14} onPress={() => setF("all")} /></Empty>
    : <Empty text={h.data ? "No open cars right now. New cars and covers show here." : h.error ? "Couldn't load your cars." : "Checking…"} />;
  return (
    <Panel title="Cars, soonest first" style={{ flex: 1, minHeight: 0, paddingBottom: 8 }} testID="home-todo" right={
      <View style={{ flexDirection: "row", alignItems: "center" }}>
        <TextLink label="Submissions" size={14} onPress={() => measureNavigation("/submissions", () => router.push("/submissions" as never))} />
        {h.agent ? <Text style={sand}>{" · "}</Text> : null}
        {h.agent ? <TextLink label="Cover queue" size={14} onPress={() => measureNavigation("/cover", () => router.push("/cover" as never))} /> : null}
      </View>
    }>
      <NewBanner h={h} />
      <View role="group" accessibilityLabel="Filter the to-do list">
        <Chips>
          {filters.map((x) => <Chip key={x.key} label={`${x.label} · ${h.items.filter((t) => inFilter(x.key, t, now)).length}`} on={f === x.key} onPress={() => setF(x.key)} testID={`home-f-${x.key}`} />)}
        </Chips>
      </View>
      <CutNote h={h} />
      <DTable flat label="To do" columns={cols} rows={shown} rowKey={(t) => `${t.k}-${t.id}`} onOpen={open} onIntent={(t) => { if (t.k !== "give") prefetch.start(t.id); else prefetch.cancel(); }} onIntentEnd={(t) => prefetch.cancel(t.id)} empty={empty} testID="home-todo-table" scrollScope={scope} scrollReady={!!h.data && !h.error} scrollViewKey={f} />
    </Panel>
  );
}

function RailPanels({ h }: { h: Home }) {
  const router = useRouter();
  const m = h.data ? month(h.data.mine, h.data.given, new Date(h.now)) : null;
  const acts = h.data ? activity(h.data.mine, h.data.queue, h.data.given ?? [], h.data.covers, h.now) : [];
  const n = (v: number | null | undefined) => (v == null ? "–" : String(v));
  return (
    <Rail>
      <Panel title="This month" testID="home-month">
        <Rows>
          <Row label="Cars submitted" value={n(m?.submitted)} />
          <Row label="Deals done" value={n(m?.done)} />
          {h.agent ? <Row label="Covers given" value={`${n(h.data?.givenCount ?? m?.given)}${h.data?.givenCut ? "+" : ""}`} /> : null}
          {h.agent && h.data?.givenFailed ? <Text style={sand}>Cover count unavailable.</Text> : null}
        </Rows>
      </Panel>
      <Panel title="Recent activity" right={<TextLink label="History" size={14} onPress={() => measureNavigation("/history", () => router.push("/history" as never))} />} testID="home-activity">
        {acts.length ? (
          <Rows>
            {acts.map((a, i) => (
              <Pressable key={i} onPress={() => measureNavigation(a.to, () => router.push(a.to as never))} accessibilityRole="link" style={s.act}>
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
        ) : <Text style={sand}>{h.data && !h.data.detailsPending && !h.data.givenFailed && !h.data.unread ? "Nothing yet. Covers and new cars show here." : h.data?.givenFailed || (h.data?.unread && !h.data.detailsPending) ? "Some activity could not be checked." : "Checking…"}</Text>}
        {h.data?.detailsPending && acts.length ? <Text style={sand}>Checking remaining activity…</Text> : null}
        {h.data?.givenFailed ? <Text style={sand}>Cover history unavailable. <TextLink label="Retry" onPress={h.reload} /></Text> : null}
        {h.unreadLine ? <Text style={sand}>{"Covers on some of your cars aren't shown here."}</Text> : null}
      </Panel>
      {/* Market and Industry news: sample data until real sources are chosen (see sample.ts). */}
      <Panel title="Market" right={<Text style={sand}>Sample figures</Text>} testID="home-market">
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
      <Panel title="Industry news" right={<Text style={sand}>Sample headlines</Text>} testID="home-news">
        <Rows>
          {SAMPLE_NEWS.map(([headline, days]) => (
            <View key={headline} style={{ gap: 2, paddingVertical: 10 }}>
              <Text style={[body(600), { fontSize: 14, lineHeight: 19, color: C.white }]}>{headline}</Text>
              <Text style={sand}>{days === 1 ? "Yesterday" : `${days} days ago`}</Text>
            </View>
          ))}
        </Rows>
      </Panel>
    </Rail>
  );
}

function Desktop({ h, scope }: { h: Home; scope: string }) {
  const router = useRouter();
  return (
    <Page fit testID="home-page" scrollScope={scope} scrollReady={!!h.data && !h.error}>
      <PageHead title={h.dealership || "Home"} sub={<SubLine h={h} />}
        right={<Btn kind="primary" icon="getCover" label="Get cover" onPress={() => measureNavigation("/get-cover", () => router.push("/get-cover" as never))} testID="home-get-cover" />} />
      <LoadError h={h} />
      <Columns style={{ gap: 48 }}>{/* `.dh-grid` gap */}
        <Main><ToDo h={h} scope={scope} /></Main>
        <RailPanels h={h} />
      </Columns>
    </Page>
  );
}

// ---------------------------------------------------------------- phone

function Phone({ h, scope }: { h: Home; scope: string }) {
  const router = useRouter();
  const waiting = h.items.filter((t) => t.k === "give");
  return (
    <Page testID="home-page" scrollScope={scope} scrollReady={!!h.data && !h.error}>
      <View>
        <Text accessibilityRole="header" style={[TYPE.displayMd, { color: C.white }]}>{h.dealership || "Home"}</Text>
        <View style={{ marginTop: 6 }}><SubLine h={h} phone /></View>
        <Pressable onPress={() => measureNavigation("/scan", () => router.push("/scan" as never))} accessibilityRole="button" testID="home-scan" style={({ pressed }) => [s.scanbig, pressed && { opacity: 0.9 }]}>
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
        <Pressable onPress={() => measureNavigation("/cover", () => router.push("/cover" as never))} disabled={!h.agent} accessibilityRole="button" testID="home-cover"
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
  const now = useNow();
  const filters = TODO_FILTERS.filter((x) => !x.agent || h.agent);
  const shown = h.items.filter((t) => inFilter(f, t, now));
  const sub = (t: Todo) => t.k === "call" ? `${coverRange(t.s, h.data?.covers[t.id])} · ${coversLine(t.s)}`
    : t.k === "mine" ? `${mineLabel(t.s)} · ${coversLine(t.s)}`
    : t.declined != null ? `Declined ${rand(t.declined)} · give another price` : "Give cover";
  const feed = (t: Todo) => { const st = feedState(t, now); return st === "in" ? `${left(t.at, now)} left` : st === "out" ? "Out of the feed" : "—"; };
  return (
    <View>
      <Sec title="Your cars" style={{ marginTop: 14 }} />
      {h.unreadLine ? <Text style={[sand, { marginBottom: 12 }]} testID="home-unread">{h.unreadLine}</Text> : null}
      <View role="group" accessibilityLabel="Filter your cars">
        <Chips>
          {filters.map((x) => <Chip key={x.key} label={`${x.label} · ${h.items.filter((t) => inFilter(x.key, t, now)).length}`} on={f === x.key} onPress={() => setF(x.key)} testID={`home-pf-${x.key}`} />)}
        </Chips>
      </View>
      <CutNote h={h} />
      {shown.length ? (
        <Rows>
          {shown.map((t) => (
            <Pressable key={`${t.k}-${t.id}`} onPress={() => measureNavigation((t.k === "give" ? `/cover/${t.id}` : `/vehicle/${t.id}`), () => router.push((t.k === "give" ? `/cover/${t.id}` : `/vehicle/${t.id}`) as never))}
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
          {h.data ? <Btn kind="link" label="See all submissions" onPress={() => measureNavigation("/submissions", () => router.push("/submissions" as never))} /> : null}
        </Panel>
      )}
    </View>
  );
}

export function HomeRedesign() {
  const h = useHome();
  useScreenPerformance("home", !!h.data, !!h.error);
  const { scope } = useReadScope();
  return useDesk() ? <Desktop key={scope} h={h} scope={scope} /> : <Phone key={scope} h={h} scope={scope} />;
}


const s = StyleSheet.create({
  act: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, paddingVertical: 8 },
  mkt: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 14, paddingVertical: 14 },
  scanbig: { flexDirection: "row", alignItems: "center", minHeight: 92, paddingHorizontal: 22, borderRadius: radius.tile, backgroundColor: C.white, marginTop: 22 },
  queue: { flexDirection: "row", alignItems: "center", gap: 16, padding: 18, borderWidth: 1.5, borderColor: C.mist, borderRadius: radius.tile },
  stk: { borderWidth: 2, borderColor: C.void, borderRadius: 10 },
});
