/** Dealer phone feed shared by browser tabs, the installed PWA and native apps. */
import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useIsFocused } from "expo-router";
import { FlatList, Image, Modal, PanResponder, Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { ToastHost } from "@/src/components/feedback/ToastHost";
import { manualMonitoring } from "@/src/features/operations/economy";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";
import { km } from "../format";
import { Hatch } from "../Hatch";
import { InfoTip } from "../InfoTip";
import { FEED_TIP } from "../keyTerms";
import { NavIcon } from "../NavIcon";
import type { PhotoNetwork } from "../photoPlan";
import { phone as p, PhoneRow } from "../Phone";
import { Sheet } from "../Sheet";
import { C, HOME } from "../tokens";
import { Btn, Empty } from "../ui";
import { useNow } from "../useNow";
import { useScopeKey } from "../useScopeKey";
import { CoverDeadline } from "../CoverList";
import { Bookmark, FEED_IDENTITY_HEIGHT, IdentityHeading, Pager, PAGER_HEIGHT, TradeFigures, VehicleActions } from "./AppControls";
import { AppFilters, AppliedFilters } from "./AppFilters";
import { CoverCar } from "./CoverCar";
import { useDetailLaunch } from "./useCarDetail";
import { scheduleDraft } from "./scheduleDraft";
import { NO_FILTERS, timeLeft, type GiveCar } from "./filters";
import { CoverPicture } from "./CoverPicture";
import { ListStatus } from "./ListStatus";
import { carTitle } from "./OpenCar";
import { SaveSearch } from "./SavedSearches";
import { TABS, type GiveScreenProps } from "./shared";
import type { Give } from "./useGiveCover";
import { rowTag, takesCovers } from "./view";
import { MakePreference, PickReason } from "./Recommendation";

type Target = "details" | "price" | "reports";
type OpenCar = (c: GiveCar, target: Target) => void;

// Let browsers keep vertical scrolling and pinch zoom while the card handles sideways movement.
const CARD_GAP = 6;
const FEED_BOTTOM = 8;
const QUICK_STEP_MS = 400;
const TOOLS_HEIGHT = 44;
const FIGURES_HEIGHT = 100; // Two label lines, amount and card padding.
const INFO_HEIGHT = TOOLS_HEIGHT + FEED_IDENTITY_HEIGHT + FIGURES_HEIGHT + p.btn.minHeight + 3 * CARD_GAP;
const swipeSurface = { gap: CARD_GAP, ...Platform.select({ web: { touchAction: "pan-y pinch-zoom" as never } }) };

// The card claims only deliberate, single-finger sideways drags. Pills, vertical
// scrolling, modal controls and photo browsing in the detail have their own space.
export function swipeDirection(dx: number, dy: number, touches: number, threshold = 48) {
  if (touches > 1 || Math.abs(dx) < threshold || Math.abs(dx) < 1.6 * Math.abs(dy)) return 0;
  return dx < 0 ? 1 : -1;
}

// Only reuse the feed's inline display copy. Never request an external photo or a grant in advance.
function inlineThumbnail(car: GiveCar) {
  const uri = car.thumbnail;
  return typeof uri === "string" && uri.length <= 512 * 1024 && /^data:image\/(jpeg|webp|png);base64,/.test(uri)
    ? uri : undefined;
}

function nextPreview(car: GiveCar, recent?: string): GiveCar {
  const { id, reference, make_name, model_name, derivative_name, year_registered, year_of_production,
    mileage, dealership_province, body_type } = car;
  return { id, reference, make_name, model_name, derivative_name, year_registered, year_of_production,
    mileage, dealership_province, body_type,
    thumbnail: inlineThumbnail({ id, thumbnail: car.thumbnail ?? recent }) };
}

// The overlay only changes which images to keep warm. Leave the controls
// and the current picture mounted when the dealer opens their draft.
const WarmNeighbours = React.createContext(false);
const OpeningDetails = React.createContext<string | undefined>(undefined);

function DetailsButton({ car, open }: { car: GiveCar; open: OpenCar }) {
  const opening = React.useContext(OpeningDetails) === car.id;
  return (
    <Btn kind="graphite" small icon="info" label={opening ? "Opening…" : "Details"}
      onPress={() => open(car, "details")} style={[p.btn, p.grow]} testID={`details-${car.id}`} />
  );
}

function WaitingPhotos({ g, index, lookAhead, previews, recent }: Pick<WaitingProps, "g" | "index" | "lookAhead" | "previews" | "recent">) {
  const warm = React.useContext(WarmNeighbours);
  const network = Platform.OS === "web" && typeof navigator !== "undefined"
    ? (navigator as Navigator & { connection?: PhotoNetwork }).connection : undefined;
  const constrained = network?.saveData || network?.effectiveType === "slow-2g" || network?.effectiveType === "2g";
  const fast = !constrained && (!network?.effectiveType || network.effectiveType === "4g") && (network?.downlink ?? 3) >= 3;
  const offsets = warm ? [0, 1, -1] : [0];
  if (warm && lookAhead && fast) offsets.push(2 * lookAhead);
  return <>
    {/* Keep the same image mounted across reversals. Stay inside loaded pages. */}
    {offsets.map(offset => {
      const item = g.res[index + offset];
      if (!item || (offset && constrained && !item.thumbnail && !recent?.has(item))) return null;
      return <CoverPicture key={item.id} car={item} previews={previews} recent={recent} current={!offset}>{uri => {
        if (!offset) return uri ? <Image source={{ uri }} fadeDuration={0}
          style={StyleSheet.absoluteFill} resizeMode="cover" testID="feed-photo" /> : <Hatch />;
        const nextPhoto = inlineThumbnail({ ...item, thumbnail: uri });
        return nextPhoto ? <Image source={{ uri: nextPhoto }} fadeDuration={0} aria-hidden
          style={[StyleSheet.absoluteFill, { opacity: 0 }]} resizeMode="cover"
          testID={offset === 1 ? "next-feed-photo" : offset === -1 ? "previous-feed-photo" : "later-feed-photo"} /> : null;
      }}</CoverPicture>;
    })}
  </>;
}

type WaitingProps = {
  car: GiveCar;
  availableHeight: number;
  noticeHeight: number;
  previews: WeakMap<object, string>;
  recent?: Map<object, string>;
  lookAhead: number;
  g: Give;
  index: number;
  go: (i: number) => void;
  open: OpenCar;
};

const Waiting = React.memo(function Waiting({
  car,
  availableHeight,
  noticeHeight,
  previews,
  recent,
  lookAhead,
  g,
  index,
  go,
  open,
}: WaitingProps) {
  const now = useNow();
  // Only the viewport and list-level notices affect the frame, never the
  // current car. Allow a little more room for Load more on shorter phones.
  const photoLimit = availableHeight
    ? Math.max(noticeHeight ? 144 : 180, Math.floor(availableHeight - noticeHeight - PAGER_HEIGHT - CARD_GAP - INFO_HEIGHT - FEED_BOTTOM))
    : 365;
  const last = g.res.length - 1;
  const swipe = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponderCapture: (_, s) => !!swipeDirection(s.dx, s.dy, s.numberActiveTouches, 14),
        onPanResponderRelease: (_, s) => {
          const delta = swipeDirection(s.dx, s.dy, s.numberActiveTouches);
          if (delta) go(index + delta);
        },
      }),
    [index, go],
  );
  const tag = rowTag(car, g.tab);
  const left = timeLeft(car, now);
  const again = car.my_cover?.status === "declined" || car.my_cover?.status === "cancelled";
  return (
    <View testID="give-feed">
      <Pager index={index} total={g.total} go={go} refresh={manualMonitoring() && !g.error ? g.reload : undefined} />
      <View testID={`card-${car.id}`} style={swipeSurface} {...swipe.panHandlers}>
        <View testID="waiting-photo" style={[s.hero, { maxHeight: Math.min(365, photoLimit) }]}>
          <Pressable
            style={StyleSheet.absoluteFill}
            accessibilityRole="button"
            accessibilityLabel={"View " + carTitle(car)}
            onPress={() => open(car, "details")}
          >
            <WaitingPhotos g={g} index={index} lookAhead={lookAhead} previews={previews} recent={recent} />
          </Pressable>
          <View pointerEvents="box-none" style={[p.row, s.deadline]}>
            <View pointerEvents="none" style={[p.row, { gap: 6 }]}>
              <NavIcon name="clock" size={15} color={C.white} />
              <Text style={[p.small, { color: C.white }]}>
                {left.endsWith(" left") ? "Covers close in " + left.slice(0, -5) : left}
              </Text>
            </View>
            {left.endsWith(" left") ? <View style={s.deadlineTip}><InfoTip {...FEED_TIP} /></View> : null}
          </View>
          {car.reference || tag ? <View pointerEvents="none" style={s.photoLabels}>
            {car.reference ? <Text style={[p.meta, s.photoLabel]}>{car.reference}</Text> : null}
            {tag ? <Text style={[p.small, s.photoLabel]}>{tag.label}</Text> : null}
          </View> : null}
          <Bookmark key={car.id} id={car.id} saved={g.savedCars} />
        </View>
        <View testID="waiting-info" style={{ gap: CARD_GAP }}>
          <View key={"report-" + car.id} testID="waiting-tools" style={[p.row, { minHeight: TOOLS_HEIGHT }]}>
            <View style={p.grow}><MakePreference car={car} g={g} phone /></View>
            {car.has_trust_report === true ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => open(car, "reports")}
                style={[p.row, { minHeight: 44 }]}
                testID="feed-report"
              >
                <NavIcon name="vinReports" size={16} color={C.reportGold} />
                <Text style={[p.small, { color: C.reportGold }]}>Trust Report</Text>
              </Pressable>
            ) : null}
          </View>
          <IdentityHeading
            feed
            car={car}
            actions={
              last > 0 ? (
                <VehicleActions key={car.id} title={carTitle(car)} skip={() => go(index === last && !(g.remote && g.more) ? 0 : index + 1)} />
              ) : undefined
            }
          />
          <View style={{ minHeight: FIGURES_HEIGHT }}><TradeFigures car={car} count /></View>
          <View key={"buttons-" + car.id} style={p.row}>
            <DetailsButton car={car} open={open} />
            {takesCovers(car) ? (
              <Btn
                kind="primary"
                small
                icon="giveCover"
                label={again ? "Give another price" : "Place cover"}
                style={[p.btn, p.primary, { flex: 1.35 }]}
                textStyle={{ flexShrink: 1 }}
                onPress={() => open(car, "price")}
                testID={`place-${car.id}`}
              />
            ) : null}
          </View>
          <PickReason car={car} g={g} />
        </View>
      </View>
    </View>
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

function Browse({ g, scope }: { g: Give; scope: string }) {
  const { width } = useWindowDimensions();
  const compact = width < 384;
  const [availableHeight, setAvailableHeight] = useState(0);
  const [noticeHeight, setNoticeHeight] = useState(0);
  const [filters, setFilters] = useState(false);
  const focused = useIsFocused();
  const { take, start } = useDetailLaunch(focused);
  const [selected, pick] = useState<{
    id: string; index: number; step?: number; movedAt?: number; lookAhead?: number;
  } | null>(null);
  // Browse remounts on session, dealership or ranking changes. A refreshed row
  // with the same ID must still earn a new picture.
  const [previews] = useState(() => new WeakMap<object, string>());
  const [detail, setDetail] = useState<{
    id: string; target: Target; queue: string[]; step: number; ready?: boolean;
    preview?: { row: GiveCar; uri: string };
  } | null>(null);
  const ready = useCallback((id: string) => {
    setDetail(prev => prev?.id === id && !prev.ready ? { ...prev, ready: true } : prev);
  }, []);
  // Discard open overlays on blur without resetting the dealer's place in Waiting.
  if (!focused && detail) setDetail(null);
  if (!focused && filters) setFilters(false);
  const scroll = useRef<ScrollView>(null);
  const pending = useRef<(() => boolean) | null>(null);
  const dismissMore = useRef<(() => boolean) | null>(null);
  const now = useNow();
  const waiting = !g.savedOnly && g.tab === "waiting";
  // Opening a detail unmounts its neighbours. Keep their existing bounded
  // thumbnail window available to Next, by exact row identity only. Browse
  // remounts on session, dealership or ranking changes.
  const recent = useMemo(() => waiting && g.waitingCars && !g.error ? new Map<object, string>() : undefined,
    [waiting, g.waitingCars, g.error]);
  const ids = useMemo(() => g.res.map((c) => c.id), [g.res]);
  const found = selected ? (ids[selected.index] === selected.id ? selected.index : ids.indexOf(selected.id)) : -1;
  // Follow a moved listing by ID. If it leaves Waiting, keep its position or the new last card.
  const index = found >= 0 ? found : Math.max(0, Math.min(selected?.index ?? 0, ids.length - 1));
  const current = g.res[index];
  // A refresh can insert a new first car while a dealer is still reading this one.
  if (waiting && current && (current.id !== selected?.id || index !== selected?.index)) pick({ id: current.id, index });
  const { remote, more, loadMore, reading } = g;
  const read = detail?.id ?? (waiting ? current?.id : undefined) ?? null;
  useEffect(() => { reading?.(read); }, [reading, read]);
  const go = useCallback(
    (i: number) => {
      if (i === ids.length && remote && more) {
        // A changed tab, filter, visit or dealership cancels the read before it returns a next car.
        void loadMore().then(car => {
          if (car) {
            pick({ id: car.id, index: i });
            scroll.current?.scrollTo({ y: 0, animated: false });
          }
        });
        return;
      }
      if (!ids[i]) return;
      // Only spend a second speculative thumbnail on sustained fast swipes.
      const movedAt = Date.now();
      pick(prev => {
        const step = i - (prev?.index ?? 0);
        const quick = Math.abs(step) === 1 && prev?.step === step && movedAt - (prev.movedAt ?? 0) < QUICK_STEP_MS;
        return { id: ids[i], index: i, step, movedAt, lookAhead: quick ? step : 0 };
      });
      scroll.current?.scrollTo({ y: 0, animated: false });
    },
    [ids, remote, more, loadMore],
  );
  const dialogOpen = useRef(false);
  React.useLayoutEffect(() => { dialogOpen.current = !!detail; }, [detail]);
  const open: OpenCar = useCallback((c: GiveCar, target: Target) => {
    if (dialogOpen.current) return;
    const signal = start(c.id);
    if (!signal) return;
    // Freeze only the pager order. Cover eligibility still comes from the live feed.
    const uri = inlineThumbnail({ id: c.id, thumbnail: previews.get(c) });
    const show = () => {
      if (selected?.id !== c.id) pick({ id: c.id, index: ids.indexOf(c.id) });
      setDetail({ id: c.id, target, queue: ids, step: 0, preview: uri ? { row: c, uri } : undefined });
    };
    if (target === "price" && c.opening_revision != null) scheduleDraft(show, signal);
    else React.startTransition(show);
  }, [ids, previews, selected?.id, start]);
  const close = () => setDetail(null);
  const listed = detail ? g.listedCar(detail.id) : undefined;
  const at = detail?.queue.indexOf(detail.id) ?? -1;
  const nextId = detail && at >= 0 ? detail.queue[at + 1] : undefined;
  const next = detail?.ready && nextId && listed && !g.error ? g.listedCar(nextId) : undefined;
  const notice = <ListStatus g={g} headerRefresh={waiting && !!current} />;
  const apply = useCallback((next: Give["f"]) => {
    g.setAll(next);
    pick(null);
    scroll.current?.scrollTo({ y: 0, animated: false });
  }, [g]);
  const empty =
    g.loading || (!g.hasData && g.error) ? null : (
      <Empty
        text={
          g.more ? "No matches in the cars loaded so far." : g.on
            ? "No cars match."
            : g.savedOnly
              ? "Save a car to find it here."
              : waiting
                ? "You’re through the queue."
                : g.tab === "given"
                  ? "No covers standing."
                  : "No declined cars."
        }
      >
        {g.on ? (
          <Btn small label="Clear filters" onPress={() => apply(NO_FILTERS)} />
        ) : waiting ? (
          <Btn label="See covers you’ve given" onPress={() => g.setTab("given")} />
        ) : null}
      </Empty>
    );
  // Opening the sheet changes no filters or tab counts.
  const controls = useMemo(() => {
    const tabs = [...TABS, ["saved", "Saved"] as const];
    return <>
      <View style={[p.row, { paddingTop: 6, paddingBottom: 4 }, compact && { gap: 6 }]}>
        <Text accessibilityRole="header" style={[p.title, p.grow, width < 350 && { fontSize: 24 }]}>
          Give cover
        </Text>
        {waiting && g.picks !== undefined ? <Btn kind="graphite" small label="My picks" onPress={() => g.edit(true)} style={{ minHeight: 44, paddingHorizontal: compact ? 8 : 16 }} /> : null}
        <Btn
          kind="graphite"
          small
          icon="filter"
          label={g.on ? `Filters · ${g.on}` : "Filters"}
          onPress={() => setFilters(true)}
          style={[p.btn, { minHeight: 44, paddingHorizontal: compact ? 8 : 14 }]}
          testID="open-filters"
        />
      </View>
      <View
        accessibilityRole="tablist"
        accessibilityLabel="Give cover lists"
        style={[p.row, p.edge, { gap: 3, justifyContent: "space-between" }]}
      >
        {tabs.map(([key, label]) => {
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
                pick(null);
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
      <AppliedFilters g={g} apply={apply} />
      {g.flashText ? (
        <Pressable accessibilityRole="button" accessibilityLabel="Dismiss message" onPress={g.unflash}>
          <Text style={p.small}>{g.flashText}</Text>
        </Pressable>
      ) : null}
    </>;
  }, [apply, compact, g, waiting, width]);
  return (
    <SafeAreaView edges={["top"]} style={[p.frame, { paddingHorizontal: 16 }]}>
      {controls}
      {waiting ? (
        <ScrollView
          testID="waiting-scroll"
          ref={scroll}
          showsVerticalScrollIndicator={false}
          alwaysBounceVertical={false}
          onLayout={e => setAvailableHeight(e.nativeEvent.layout.height)}
          contentContainerStyle={{ paddingBottom: FEED_BOTTOM }}
        >
          <View testID="waiting-notice" onLayout={e => setNoticeHeight(e.nativeEvent.layout.height)}>
            {notice}
          </View>
          <WarmNeighbours.Provider value={focused && !detail && !filters && !g.error}>
            <OpeningDetails.Provider value={detail?.target === "details" ? detail.id : undefined}>
              {current ? <Waiting car={current} availableHeight={availableHeight} noticeHeight={noticeHeight} previews={previews} recent={recent} g={g} index={index} go={go} open={open}
                lookAhead={selected?.lookAhead ?? 0} /> : empty}
            </OpeningDetails.Provider>
          </WarmNeighbours.Provider>
          {!g.remote && g.more && current && index === ids.length - 1 ?
            <Btn label="Load more cars" disabled={g.fetching} onPress={g.loadMore} /> : null}
          {g.on || g.saved.rows.length ? (
            <View style={{ marginTop: 12, gap: 10 }}>
              <SaveSearch g={g} showChips={false} />
            </View>
          ) : null}
        </ScrollView>
      ) : (
        <FlatList
          key={g.savedOnly ? "saved" : g.tab}
          data={g.res}
          keyExtractor={(c) => c.id}
          ListHeaderComponent={notice}
          ListEmptyComponent={empty}
          renderItem={({ item: c }) => (
            <CoverPicture car={c} previews={previews}>{photo => <PhoneRow
              title={carTitle(c)}
              testID={`car-${c.id}`}
              photo={photo}
              meta={[km(c.mileage), c.dealership_province, c.reference].filter(Boolean).join(" · ")}
              onPress={() => open(c, "details")}
            >
              <Text style={p.link}>
                {rowTag(c, c.declined_at ? "declined" : g.savedOnly ? "waiting" : g.tab)?.label ?? "Saved"}
              </Text>
              <CoverDeadline showFeedLabel until={c.open_until} now={now} ended={!takesCovers(c)} />
              {c.has_trust_report ? <Text style={[p.meta, { color: C.reportGold }]}>Trust Report</Text> : null}
            </PhoneRow>}</CoverPicture>
          )}
        />
      )}
      {focused && filters ? <AppFilters g={g} apply={apply} close={() => setFilters(false)} /> : null}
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
              listing: g.error || !listed ? undefined : { ...listed,
                thumbnail: detail.preview?.row === listed ? detail.preview.uri : inlineThumbnail(listed) },
              back: close,
              declined: !!listed?.declined_at || (!g.savedOnly && g.tab === "declined"),
              price: detail.target === "price",
              fromList: detail.step === 0,
              saved: g.savedCars,
              reload: g.reload,
              go: (id) => {
                const position = ids.indexOf(id);
                if (position >= 0) pick({ id, index: position });
                const row = !g.error ? g.listedCar(id) : undefined;
                const uri = row && inlineThumbnail({ id, thumbnail: previews.get(row) ?? recent?.get(row) });
                setDetail({ id, target: "details", queue: detail.queue, step: detail.step + 1,
                  preview: row && uri ? { row, uri } : undefined });
              },
              takes: listed ? takesCovers(listed) : !g.leftLists(detail.id), // not loaded isn't closed: the car's own answer decides
            }}
          />
          {/* Promote this very opening on Next. A return to a previous car always gets a new opening. */}
          {next && next.id !== detail.id ? (
            <CoverCar key={`${detail.step + 1}:${next.id}`} id={next.id} opening={scope + "|" + next.id}
              queue={detail.queue} prepare={nextPreview(next, recent?.get(next))} />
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

const s = StyleSheet.create({
  tab: { flexShrink: 1, justifyContent: "center", minHeight: 46, borderBottomWidth: 3 },
  hero: {
    width: "100%",
    aspectRatio: 1.33,
    borderRadius: 19,
    overflow: "hidden",
    backgroundColor: HOME.panel,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    padding: 12,
  },
  photoLabels: { position: "absolute", bottom: 10, left: 10, right: 10, alignItems: "flex-start", gap: 4 },
  photoLabel: { color: C.white, backgroundColor: C.veil, borderRadius: 8, overflow: "hidden", paddingVertical: 3, paddingHorizontal: 8 },
  deadline: { backgroundColor: C.veil, borderRadius: 18, paddingVertical: 7, paddingHorizontal: 10, gap: 6 },
  deadlineTip: { marginVertical: -6, marginRight: -4 },
});
