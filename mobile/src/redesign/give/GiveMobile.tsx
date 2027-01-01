/** Give cover on a phone: the browser, the installed web app and the native apps share this list (#1673). */
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useIsFocused } from "expo-router";
import { Image, type LayoutChangeEvent, Modal, Platform, Pressable, SectionList, StyleSheet, Text, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { SafeAreaView } from "react-native-safe-area-context";
import { ToastHost } from "@/src/components/feedback/ToastHost";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";
import { carValues, valueLabel } from "@/src/features/vehicle/tuAnswer";
import { CoverDeadline } from "../CoverList";
import { km, rand } from "../format";
import { Hatch } from "../Hatch";
import type { PhotoNetwork } from "../photoPlan";
import { phone as p, PhoneRow } from "../Phone";
import { Sheet } from "../Sheet";
import { C, HOME } from "../tokens";
import { TransUnionMark } from "../TransUnionLogo";
import { Btn, Empty } from "../ui";
import { useNow } from "../useNow";
import { useScopeKey } from "../useScopeKey";
import { amount, Bookmark, CarPills, PhotoPill, Pill, TrustPill, vehicleName } from "./AppControls";
import { AppFilters, AppliedFilters } from "./AppFilters";
import { CoverCar } from "./CoverCar";
import { CoverPicture, Pictures } from "./CoverPicture";
import { NO_FILTERS, timeLeft, type GiveCar } from "./filters";
import { KeepPlace, RowHeights } from "./KeepPlace";
import { BodyTypes, ListTools, SortSheet } from "./ListControls";
import { ListStatus } from "./ListStatus";
import { carTitle } from "./OpenCar";
import { FavouriteMake, MakePreference, PickReason } from "./Recommendation";
import { SaveSearch } from "./SavedSearches";
import { scheduleDraft } from "./scheduleDraft";
import { TABS, type GiveScreenProps } from "./shared";
import { useDetailLaunch } from "./useCarDetail";
import type { Give } from "./useGiveCover";
import { closingSoon, rowTag, takesCovers } from "./view";

type Target = "details" | "price" | "reports";
type OpenCar = (c: GiveCar, target: Target) => void;

// Only reuse the list's inline display copy. Never request an external photo or a grant in advance.
function inlineThumbnail(car: GiveCar, pictures: Pictures) {
  const uri = car.thumbnail ?? pictures.get(car);
  return typeof uri === "string" && uri.length <= 512 * 1024 && /^data:image\/(jpeg|webp|png);base64,/.test(uri)
    ? uri : undefined;
}

function nextPreview(car: GiveCar, pictures: Pictures): GiveCar {
  return { id: car.id, thumbnail: inlineThumbnail(car, pictures) };
}

/** How far ahead cars are drawn, and so their photos read: less on a slow or metered connection. */
function screensAhead() {
  const network = Platform.OS === "web" && typeof navigator !== "undefined"
    ? (navigator as Navigator & { connection?: PhotoNetwork }).connection : undefined;
  return network?.saveData || network?.effectiveType === "slow-2g" || network?.effectiveType === "2g" ? 2 : 5;
}

const tagOf = (car: GiveCar, g: Give) => rowTag(car, car.declined_at ? "declined" : g.savedOnly ? "waiting" : g.tab);

const CarCard = React.memo(function CarCard({ car, g, now, pictures, opening, open }: {
  car: GiveCar; g: Give; now: number; pictures: Pictures; opening: boolean; open: OpenCar;
}) {
  const { name, derivative } = vehicleName(car);
  const v = carValues(car);
  const tag = tagOf(car, g);
  const left = timeLeft(car, now);
  const again = car.my_cover?.status === "declined" || car.my_cover?.status === "cancelled";
  const trade = valueLabel("trade", v.estimate);
  const covers = car.open_cover_count;
  return (
    <LinearGradient colors={HOME.surfaces.normal} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={s.card} testID={`card-${car.id}`}>
      <View style={s.photo}>
        <Pressable style={StyleSheet.absoluteFill} accessibilityRole="button" accessibilityLabel={"View " + carTitle(car)} onPress={() => open(car, "details")}>
          <CoverPicture car={car} pictures={pictures}>{uri => uri
            ? <Image source={{ uri }} fadeDuration={0} style={StyleSheet.absoluteFill} resizeMode="cover" testID="feed-photo" /> : <Hatch />}</CoverPicture>
        </Pressable>
        <View pointerEvents="none" style={s.deadline}>
          <PhotoPill icon="clock" text={left.endsWith(" left") ? "Open for covers · " + left : left} color={closingSoon(left) ? C.amber : C.white} />
        </View>
        {car.has_trust_report === true ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Trust Report" onPress={() => open(car, "reports")} style={s.report} testID="feed-report">
            <TrustPill />
          </Pressable>
        ) : null}
        <Bookmark id={car.id} saved={g.savedCars} />
      </View>
      <View style={s.info}>
        <View style={[p.row, { gap: 0 }]}>
          <Text accessibilityRole="header" style={[p.name, { flexShrink: 1, fontSize: 23, lineHeight: 29 }]}>{name}</Text>
          <View style={s.pick}><MakePreference car={car} g={g} phone /></View>
        </View>
        {derivative ? <Text numberOfLines={1} style={p.small}>{derivative}</Text> : null}
        <CarPills car={car}>{tag ? <Pill gold text={tag.label} /> : null}</CarPills>
        <PickReason car={car} g={g} />
        <View style={s.money}>
          <View style={{ flexShrink: 1 }}>
            <View style={[p.row, { gap: 5 }]}>
              {trade.startsWith("TransUnion") ? <TransUnionMark size={13} color={HOME.hint} /> : null}
              <Text style={p.meta}>{trade}</Text>
            </View>
            <Text numberOfLines={1} adjustsFontSizeToFit style={[amount(32, 38), { color: C.green }]}>{rand(v.trade)}</Text>
          </View>
          <View style={{ alignItems: "flex-end" }}>
            <Text style={p.meta}>{v.estimate ? "Estimated retail" : "Retail"} <Text style={s.strong}>{rand(v.retail)}</Text></Text>
            {covers != null ? <Text style={p.meta}><Text style={s.strong}>{covers}</Text> cover{covers === 1 ? "" : "s"}</Text> : null}
          </View>
        </View>
        <View style={[p.row, { gap: 8, marginTop: 12 }]}>
          <Btn kind="graphite" small label={opening ? "Opening…" : "Details"} onPress={() => open(car, "details")} style={[p.grow, { paddingHorizontal: 8 }]} testID={`details-${car.id}`} />
          {/* A cover that stands is changed on the car's page. */}
          {takesCovers(car) && tag?.tone !== "green" ? (
            <Btn kind="primary" small icon="giveCover" label={again ? "Give another price" : "Place cover"} style={[s.place, again && { flex: 1.6 }]}
              textStyle={{ flexShrink: 1 }} onPress={() => open(car, "price")} testID={`place-${car.id}`} />
          ) : null}
        </View>
      </View>
    </LinearGradient>
  );
});

// A web Modal traps focus above the price confirmation and report portals. Keep
// the detail and those dialogs on the same focus stack in the browser.
function DetailLayer({ close, children }: { close: () => void; children: React.ReactNode }) {
  if (Platform.OS === "web") {
    return <Sheet open fullScreen transparent title="Give cover" onClose={close} testID="feed-detail">{children}</Sheet>;
  }
  return (
    <Modal visible transparent animationType="none" onRequestClose={close}>
      {children}
      <ToastHost />
    </Modal>
  );
}

function Header({ g, apply, status }: { g: Give; apply: (filters: Give["f"]) => void; status: React.ReactNode }) {
  return <>
    <View style={[p.row, { paddingTop: 8 }]}>
      <Text accessibilityRole="header" style={[p.title, p.grow, { fontSize: 31, lineHeight: 44 }]}>Give cover</Text>
      {!g.savedOnly && g.tab === "waiting" && g.picks !== undefined ? <Btn kind="graphite" small label="My picks" onPress={() => g.edit(true)} /> : null}
    </View>
    <View accessibilityRole="tablist" accessibilityLabel="Give cover lists" style={[p.row, p.edge, { gap: 3, justifyContent: "space-between", marginTop: 2 }]}>
      {[...TABS, ["saved", "Saved"] as const].map(([key, label]) => {
        const saved = key === "saved";
        const active = saved ? g.savedOnly : !g.savedOnly && g.tab === key;
        return (
          <Pressable
            key={key}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            testID={saved ? "give-saved" : `give-tab-${key}`}
            onPress={() => {
              if (!saved) g.setTab(key);
              g.setSavedOnly(saved);
            }}
            style={[s.tab, { borderBottomColor: active ? C.sky : "transparent" }]}
          >
            <Text style={[p.meta, active && { color: C.white }]}>
              {label}{" "}
              <Text style={{ color: active ? C.sky : HOME.hint }}>
                {saved ? (g.hasData ? g.savedLabel ?? g.savedN : "–") : g.counts[key]}
              </Text>
            </Text>
          </Pressable>
        );
      })}
    </View>
    <BodyTypes g={g} apply={apply} />
    <AppliedFilters g={g} apply={apply} />
    {g.flashText ? (
      <Pressable accessibilityRole="button" accessibilityLabel="Dismiss message" onPress={g.unflash} style={{ paddingTop: 8 }}>
        <Text style={p.small}>{g.flashText}</Text>
      </Pressable>
    ) : null}
    {status}
  </>;
}

function NoCars({ g, apply }: { g: Give; apply: (filters: Give["f"]) => void }) {
  if (g.loading || (!g.hasData && g.error)) return null;
  const waiting = !g.savedOnly && g.tab === "waiting";
  return (
    <Empty text={g.more ? "No matches in the cars loaded so far." : g.on ? "No cars match." : g.savedOnly ? "Save a car to find it here."
      : waiting ? "You’re through the queue." : g.tab === "given" ? "No active covers." : "No declined cars."}>
      {g.on ? <Btn small label="Clear filters" onPress={() => apply(NO_FILTERS)} />
        : waiting ? <Btn label="See covers you’ve given" onPress={() => g.setTab("given")} /> : null}
    </Empty>
  );
}

/** Under the cars. More load as the list is scrolled; the button is for when that didn't start or failed. */
function MoreCars({ g }: { g: Give }) {
  if (!g.more) return null;
  return (
    <View style={{ alignItems: "center", paddingVertical: 8 }} testID="give-more-cars">
      {g.pageError ? <Text style={p.small}>{g.pageError}</Text> : null}
      <Btn kind="link" small disabled={g.fetching} label={g.fetching ? "Loading more cars…" : g.pageError ? "Try again" : "Load more cars"}
        onPress={() => void g.loadMore()} testID="give-more" />
    </View>
  );
}

function Browse({ g, scope }: { g: Give; scope: string }) {
  const focused = useIsFocused();
  const now = useNow();
  const { take, start } = useDetailLaunch(focused);
  const [sheet, setSheet] = useState<"filters" | "sort" | null>(null);
  // Browse remounts on a session, dealership or ranking change, and its photos go with it.
  const [pictures] = useState(() => new Pictures());
  const [heights] = useState(() => new RowHeights());
  const measure = (row: string) => ({ onLayout: (e: LayoutChangeEvent) => heights.set(row, e.nativeEvent.layout.height) });
  const [detail, setDetail] = useState<{
    id: string; target: Target; queue: string[]; step: number; ready?: boolean;
  } | null>(null);
  const ready = useCallback((id: string) => {
    setDetail(prev => prev?.id === id && !prev.ready ? { ...prev, ready: true } : prev);
  }, []);
  // Close what is open on blur, without losing the dealer's place in the list.
  if (!focused && detail) setDetail(null);
  if (!focused && sheet) setSheet(null);
  const pending = useRef<(() => boolean) | null>(null);
  const dismissMore = useRef<(() => boolean) | null>(null);
  const ids = useMemo(() => g.res.map((c) => c.id), [g.res]);
  const filtered = g.on > 0;
  const sections = useMemo(() => [{ key: "cars", data: filtered ? [SAVE, ...g.res] : g.res }], [g.res, filtered]);

  const list = useRef<SectionList<GiveCar>>(null);
  const place = useRef(0);
  // `head`: what scrolls away above the search. The list is never shorter than that and the screen together, so the
  // search stays where it is while its results load.
  const [size, setSize] = useState({ screen: 0, head: 0 });
  const shown = JSON.stringify([g.savedOnly ? "saved" : g.tab, g.manual ? g.sort : null, g.f]);
  const was = useRef(shown);
  const first = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (was.current === shown) return;
    was.current = shown;
    first.current = null;
    // Another list starts at its first car, with the search in view if it was.
    if (place.current <= size.head) return;
    place.current = size.head;
    list.current?.getScrollResponder()?.scrollTo({ y: size.head, animated: false });
  }, [shown, size.head]);

  // A refresh keeps the car being read while it is still in the list: the open one, else the first on screen.
  const { reading } = g;
  const openId = useRef<string | null>(null);
  const look = useCallback(() => {
    const row = heights.reading(sections[0].data, place.current);
    first.current = row === SAVE.id ? ids[0] ?? null : row;
    reading?.(openId.current ?? first.current);
  }, [heights, ids, reading, sections]);
  useLayoutEffect(() => {
    openId.current = detail?.id ?? null;
    // After a refresh the car is put back in its place, so it is still the one being read.
    if (first.current && ids.includes(first.current)) reading?.(openId.current ?? first.current);
    else look();
  }, [detail?.id, ids, look, reading]);

  const open: OpenCar = useCallback((c, target) => {
    if (openId.current) return;
    const signal = start(c.id);
    if (!signal) return;
    // Freeze only the pager order. Cover eligibility still comes from the live list.
    const show = () => setDetail({ id: c.id, target, queue: ids, step: 0 });
    if (target === "price" && c.opening_revision != null) scheduleDraft(show, signal);
    else React.startTransition(show);
  }, [ids, start]);
  const close = () => setDetail(null);
  const listed = detail ? g.listedCar(detail.id) : undefined;
  const at = detail?.queue.indexOf(detail.id) ?? -1;
  const nextId = detail && at >= 0 ? detail.queue[at + 1] : undefined;
  const next = detail?.ready && nextId && listed && !g.error ? g.listedCar(nextId) : undefined;
  const cards = g.savedOnly || g.tab === "waiting";
  const status = <ListStatus g={g} endless />;
  return (
    <SafeAreaView edges={["top"]} style={p.frame}>
      <KeepPlace ids={ids} list={shown} scroller={() => list.current?.getScrollResponder()?.getScrollableNode?.()}>
        <SectionList
          ref={list}
          testID="give-list"
          style={OWN_PLACE}
          sections={sections}
          keyExtractor={c => c.id}
          getItemLayout={heights.at}
          stickySectionHeadersEnabled
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          initialNumToRender={2}
          maxToRenderPerBatch={3}
          windowSize={screensAhead()}
          maintainVisibleContentPosition={{ minIndexForVisible: 1 }}
          scrollEventThrottle={32}
          onScroll={e => { place.current = e.nativeEvent.contentOffset.y; look(); }}
          onLayout={({ nativeEvent: { layout } }) => setSize(old => ({ ...old, screen: layout.height }))}
          onEndReachedThreshold={1}
          onEndReached={() => { if (g.more && !g.fetching && !g.pageError) void g.loadMore(); }}
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 6, minHeight: size.screen + size.head }}
          ListHeaderComponent={
            <View onLayout={({ nativeEvent: { layout } }) => { heights.set("head", layout.height); setSize(old => ({ ...old, head: layout.height })); }}>
              <Header g={g} apply={g.setAll} status={ids.length ? status : null} />
            </View>
          }
          renderSectionHeader={() => <View {...measure("tools")}>
            <ListTools g={g} filters={() => setSheet("filters")} sort={() => setSheet("sort")} />
          </View>}
          renderSectionFooter={() => <View {...measure("foot")}>{ids.length ? <MoreCars g={g} /> : <View style={{ paddingTop: 12, gap: 12 }}>
            {status}
            <NoCars g={g} apply={g.setAll} />
            <MoreCars g={g} />
          </View>}</View>}
          renderItem={({ item: c }) => c === SAVE ? <View {...measure(c.id)} style={{ paddingBottom: 12 }}><SaveSearch g={g} showChips={false} /></View> : (
            <View {...measure(c.id)} {...{ dataSet: { car: c.id } } as object} style={cards && { paddingBottom: 14 }}>
              {cards ? <CarCard car={c} g={g} now={now} pictures={pictures} open={open} opening={detail?.target === "details" && detail.id === c.id} />
                : <CoverPicture car={c} pictures={pictures}>{photo => (
                  <PhoneRow title={carTitle(c)} testID={`car-${c.id}`} photo={photo}
                    meta={[km(c.mileage), c.dealership_province, c.reference].filter(Boolean).join(" · ")} onPress={() => open(c, "details")}>
                    <Text style={p.link}>{tagOf(c, g)?.label}</Text>
                    <CoverDeadline showFeedLabel until={c.open_until} now={now} ended={!takesCovers(c)} />
                    {c.has_trust_report ? <Text style={[p.meta, { color: C.reportGold }]}>Trust Report</Text> : null}
                  </PhoneRow>
                )}</CoverPicture>}
            </View>
          )}
        />
      </KeepPlace>
      {focused && sheet === "filters" ? <AppFilters g={g} apply={g.setAll} close={() => setSheet(null)} /> : null}
      {focused && sheet === "sort" ? <SortSheet g={g} close={() => setSheet(null)} /> : null}
      {focused && detail ? (
        <DetailLayer close={() => { if (!dismissMore.current?.() && !pending.current?.()) close(); }}>
          <CoverCar
            key={`${detail.step}:${detail.id}`}
            opening={scope + "|" + detail.id}
            id={detail.id}
            queue={detail.queue}
            openReportsOnLoad={detail.target === "reports"}
            feed={{
              launch: take,
              pending,
              dismissMore,
              ready,
              listing: g.error || !listed ? undefined : { ...listed, thumbnail: inlineThumbnail(listed, pictures) },
              back: close,
              declined: !!listed?.declined_at || (!g.savedOnly && g.tab === "declined"),
              price: detail.target === "price",
              fromList: detail.step === 0,
              saved: g.savedCars,
              mark: listed ? <FavouriteMake car={listed} g={g} /> : null,
              reload: g.reload,
              go: id => setDetail({ id, target: "details", queue: detail.queue, step: detail.step + 1 }),
              takes: listed ? takesCovers(listed) : !g.leftLists(detail.id), // not loaded isn't closed: the car's own answer decides
            }}
          />
          {/* Promote this very opening on Next. A return to a previous car always gets a new opening. */}
          {next && next.id !== detail.id ? (
            <CoverCar key={`${detail.step + 1}:${next.id}`} id={next.id} opening={scope + "|" + next.id}
              queue={detail.queue} prepare={nextPreview(next, pictures)} />
          ) : null}
        </DetailLayer>
      ) : null}
    </SafeAreaView>
  );
}

export function GiveMobile({ g }: GiveScreenProps) {
  const scope = useScopeKey();
  const generation = useSyncExternalStore(subscribeAuthGeneration, authGeneration, authGeneration);
  return <Browse key={`${generation}|${scope}|${g.preferenceKey}`} g={g} scope={scope} />;
}

/** "Save this search" is the list's first row: above the search, it would push the box down as the dealer types. */
const SAVE: GiveCar = { id: "save-this-search" };

/** Chrome's own way of keeping the place also brings an old one back when search results arrive. `KeepPlace` does it. */
const OWN_PLACE = Platform.OS === "web" ? { overflowAnchor: "none" } as object : undefined;

const s = StyleSheet.create({
  tab: { flexShrink: 1, justifyContent: "center", minHeight: 44, borderBottomWidth: 3 },
  card: { borderRadius: 16, borderWidth: 1, borderColor: HOME.edge, overflow: "hidden" },
  photo: { aspectRatio: 1.6, backgroundColor: HOME.panel },
  deadline: { position: "absolute", top: 10, left: 10 },
  report: { position: "absolute", bottom: 3, left: 10, minHeight: 44, justifyContent: "center" }, // 44 to press, drawn 10 from the edge
  info: { paddingTop: 12, paddingHorizontal: 14, paddingBottom: 14 },
  pick: { marginVertical: -8, marginLeft: -3 }, // 44 to press, without a taller heading
  money: { flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between", gap: 12,
    borderTopWidth: 1, borderTopColor: HOME.divider, marginTop: 12, paddingTop: 10 },
  strong: { ...p.label, fontSize: 13, lineHeight: 21 },
  place: { ...p.primary, flex: 1, minWidth: 0, paddingHorizontal: 8 },
});
