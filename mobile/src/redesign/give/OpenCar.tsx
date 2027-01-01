/**
 * What Give cover's car pages share (Car Feed #478): the car's name, its photo gallery, and the cover form with what
 * stands instead of it (your cover, a declined car, out of the feed). Giving asks first.
 */
import { carName } from "@/src/utils/carName";
import React, { useCallback, useMemo, useState } from "react";
import { Image, PanResponder, Platform, Pressable, StyleSheet, Text, type TextInput, type TextStyle, useWindowDimensions, View } from "react-native";
import Maximize from "lucide-react-native/icons/maximize";

import { PHOTO_ORDER } from "@/src/types/vehicle";
import { resolvePhoto } from "@/src/utils/vehicle-detail";
import { rand } from "../format";
import { body, TYPE } from "../fonts";
import { Hatch } from "../Hatch";
import { NavIcon } from "../NavIcon";
import { PhotoStage, photoAhead, type StageState } from "../PhotoStage";
import { Sheet } from "../Sheet";
import { C } from "../tokens";
import { Btn, Callout } from "../ui";
import { CoverBox, ReferenceValues } from "./CoverBox";
import { CoverConfirmation } from "./CoverConfirmation";
import { PhotoPill } from "./AppControls";
import { yearOf, type GiveCar } from "./filters";
import type { CarDetail } from "./useCarDetail";
import { OFF_FEED, offFeedMine } from "@/src/utils/coverFeed";

export const carTitle = (c: GiveCar | null) => (c ? carName(yearOf(c), c.make_name, c.model_name, c.derivative_name) : "");

export const vehiclePhotos = (photos: Parameters<typeof resolvePhoto>[0]) =>
  PHOTO_ORDER.flatMap(p => {
    const uri = resolvePhoto(photos, p.key, p.fallback);
    return uri ? [{ uri, label: p.label }] : [];
  });

// Mounted only for a pending visible selection. Changing the selection restarts the delay.
function SlowPhoto({ style }: { style: TextStyle[] }) {
  const [slow, setSlow] = useState(false);
  React.useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 700);
    return () => clearTimeout(timer);
  }, []);
  return slow ? <Text style={[s.count, style]}
    accessibilityLiveRegion="polite" testID="photo-pending">Loading…</Text> : null;
}

/** A browser leaves sideways touches to the swipe, and keeps scrolling and pinching for itself. */
const SWIPE = Platform.OS === "web" ? { touchAction: "pan-y pinch-zoom" } as object : undefined;

// A mouse that dragged the photo also clicks it when it is let go. That click is part of the swipe.
let swipedAt = 0;

function photoResponder(onStep: (direction: -1 | 1) => void) {
  let x = 0, y = 0;
  return PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_, g) => {
      if (g.numberActiveTouches !== 1 || Math.abs(g.dx) <= Math.max(8, 2 * Math.abs(g.dy))) return false;
      // The grant resets the gesture deltas. Keep the first movement for short flicks.
      x = g.dx;
      y = g.dy;
      return true;
    },
    onPanResponderRelease: (_, g) => {
      swipedAt = Date.now();
      const dx = x + g.dx;
      if (Math.abs(dx) >= Math.max(38, 2 * Math.abs(y + g.dy))) onStep(dx < 0 ? 1 : -1);
    },
  });
}

function SwipePhoto({ onStep, children }: {
  onStep: (direction: -1 | 1) => void; children: React.ReactNode;
}) {
  const { height } = useWindowDimensions();
  const swipe = React.useMemo(() => photoResponder(onStep), [onStep]);
  return <View testID="photo-swipe" {...swipe.panHandlers}
    style={[s.enlarged, { height: Math.max(140, Math.min(height * 0.62, height * 0.88 - 220)) }]}>
    {children}
  </View>;
}

/** Previous and Next, the current photo's name, and selectable thumbnails. */
export function Gallery({ sub, photos, selection, title, height, aspectRatio = 2, fill, thumbs = true, flat, swipe, preview, thumbnail, warmNext }: {
  /** The phone car page's photo (#1673): swipe for the next one, tap to enlarge. It fills its frame. */
  swipe?: boolean;
  thumbnail?: string | null; warmNext?: boolean;
  /** A phone photo grid and the enlarged gallery share a selected slot. */
  selection?: [number, (index: number) => void];
  sub?: any; photos?: ReturnType<typeof vehiclePhotos>; title: string; height?: number; aspectRatio?: number; fill?: boolean; thumbs?: boolean; flat?: boolean;
  preview?: { open: boolean; setOpen: (open: boolean) => void; arrowsOnPhoto?: boolean };
}) {
  const box = [s.photo, height == null ? { aspectRatio } : { height }, fill && s.grow, flat && { borderRadius: 0 }, swipe && SWIPE];
  const list = photos ?? vehiclePhotos(sub?.photos);
  const localSelection = useState(0);
  const [i, setI] = selection ?? localSelection;
  const [ahead, setAhead] = useState(0);
  const [stepped, setStepped] = useState(false);
  // The photo and the enlarged window each load their own copy, so each says what it has on show (#943).
  const [hero, setHero] = useState<StageState>("ready");
  const [large, setLarge] = useState<StageState>("ready");
  const [priorLarge, setPriorLarge] = useState<string>();
  const [frameRatio, setFrameRatio] = useState(0);
  const [ratios, setRatios] = useState<Record<string, number>>({});
  // Use decoded dimensions when the platform supplies them. On a phone keep contain if unavailable.
  const learn = (uri: string, width?: number, height?: number) => {
    if (!preview?.arrowsOnPhoto || ratios[uri]) return;
    const remember = (w: number, h: number) => {
      if (w > 0 && h > 0) setRatios(known => known[uri] ? known : { ...known, [uri]: w / h });
    };
    if (width && height) remember(width, height);
    else if (!warmNext) Image.getSize(uri, remember, () => {});
  };
  // Signed URLs can rotate while a gallery stays mounted.
  if (Object.keys(ratios).some(uri => !list.some(p => p.uri === uri))) {
    setRatios(Object.fromEntries(Object.entries(ratios).filter(([uri]) => list.some(p => p.uri === uri))));
  }
  const arrowsOnPhoto = !swipe && (!preview || preview.arrowsOnPhoto);
  const at = i % list.length;
  const count = list.length;
  const nav = useCallback((d: number) => { setStepped(true); setAhead(d); setI((at + d + count) % count); }, [at, count, setI]);
  const swiping = useMemo(() => photoResponder(nav), [nav]); // the same one while a photo loads, or a swipe would be lost
  if (!list.length) return <View style={box}><Hatch /></View>;
  const cur = list[at];
  // Keep the vehicle in frame on tall phone shots and narrower laptops.
  const fits = (uri: string) => swipe ? (ratios[uri] ?? frameRatio) >= 1.2
    : frameRatio > 0 && Math.abs((ratios[uri] ?? 0) / frameRatio - 1) < 0.12;
  const uris = list.map(p => p.uri);
  const stage = {
    photos: uris, photo: cur.uri, label: `${title}, ${cur.label}`,
    ...photoAhead(uris, at, ahead, stepped, !!warmNext && at === 0, !!warmNext),
    pendingCue: warmNext ? <SlowPhoto key={cur.uri} style={preview?.open ? [s.detailCount, s.slowPhoto, s.slowLarge] : swipe ? [] : [s.detailCount, s.slowPhoto]} /> : null,
  };
  const largeIndex = priorLarge ? uris.indexOf(priorLarge) : -1;
  const caption = (state: StageState) => (state === "loading" ? `Loading ${cur.label}…` : `${at + 1} of ${list.length} · ${cur.label}`);
  const arrow = (dir: -1 | 1, style?: React.ComponentProps<typeof Pressable>["style"]) => (
    <Pressable onPressIn={() => setAhead(dir)} onHoverIn={() => setAhead(dir)} onPress={() => nav(dir)} accessibilityRole="button" accessibilityLabel={dir < 0 ? "Previous photo" : "Next photo"} style={style}>
      <NavIcon name={dir < 0 ? "back" : "chevron"} size={18} color={C.white} />
    </Pressable>
  );
  const enlarged = preview ? (
    <PhotoStage {...stage} visible={preview.open} resizeMode="contain" onState={setLarge}
      poster={preview.open && warmNext && (!selection || at === 0) ? thumbnail : undefined}
      onPrevious={warmNext ? setPriorLarge : undefined} />
  ) : null;
  const start = Math.max(0, Math.min(list.length - 5, at - 2));
  const thumbnails = (from: number, to: number) => list.slice(from, to).map((p, k) => {
    const index = k + from;
    return (
      <Pressable key={p.label} onPress={() => list.length === 1 && preview ? preview.setOpen(true) : setI(index)}
        accessibilityRole="button" accessibilityLabel={`Photo ${index + 1}: ${p.label}`}
        aria-current={index === at} style={({ hovered }: any) => [
          s.thumb, preview && s.previewThumb, preview?.arrowsOnPhoto && s.detailThumb,
          index === at && (preview ? s.previewThumbOn : s.thumbOn), hovered && { opacity: 1 },
        ]}>
        {Platform.OS === "web" && typeof document !== "undefined" ? (
          <img src={p.uri} alt="" draggable={false} fetchPriority="low"
            style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none",
              objectFit: preview?.arrowsOnPhoto ? "cover" : "contain" }}
            onLoad={event => learn(p.uri, event.currentTarget.naturalWidth, event.currentTarget.naturalHeight)} />
        ) : (
          <Image source={{ uri: p.uri }} style={StyleSheet.absoluteFill} resizeMode={preview?.arrowsOnPhoto ? "cover" : "contain"}
            onLoad={event => learn(p.uri, event?.nativeEvent?.source?.width, event?.nativeEvent?.source?.height)} />
        )}
      </Pressable>
    );
  });
  return (
    <View style={[{ gap: preview ? 6 : 8 }, fill && s.grow]}>
      <View style={box} {...(swipe && list.length > 1 ? swiping.panHandlers : null)} onLayout={preview?.arrowsOnPhoto ? ({ nativeEvent: { layout } }) => {
        if (layout.height) setFrameRatio(layout.width / layout.height);
      } : undefined}>
        <PhotoStage {...stage} poster={thumbnail} posterMode={swipe ? "cover" : undefined} visible={!preview?.open} resizeMode={uri => preview?.arrowsOnPhoto && !fits(uri) ? "contain" : "cover"} onLoad={learn} onState={setHero}
          renderCounter={swipe ? previous => (
            <PhotoPill icon="gallery" text={`${(previous ? uris.indexOf(previous) : at) + 1} / ${list.length}`} style={s.swipeCount} />
          ) : preview?.arrowsOnPhoto ? previous => (
            <Text style={[s.count, s.detailCount]} accessibilityState={{ busy: !!previous }}>
              {previous && !warmNext ? `Loading ${cur.label}…` : `${(previous ? uris.indexOf(previous) : at) + 1} / ${list.length}`}
            </Text>
          ) : undefined} />
        {arrowsOnPhoto && list.length > 1 ? (
          <>
            {arrow(-1, [s.round, preview && s.roundDark, { left: 10 }])}
            {arrow(1, [s.round, preview && s.roundDark, { right: 10 }])}
          </>
        ) : null}
        {/* A photo that didn't load has its own button. */}
        {swipe ? hero === "failed" ? null : <Pressable style={StyleSheet.absoluteFill} onPress={() => { if (Date.now() - swipedAt > 100) preview?.setOpen(true); }}
          accessibilityRole="button" accessibilityLabel="Enlarge vehicle photos" /> : preview ? <Pressable style={s.zoom} onPress={() => preview.setOpen(true)} accessibilityRole="button" accessibilityLabel="Enlarge vehicle photos">
          <Maximize size={16} color={C.white} aria-hidden />
        </Pressable> : <Text style={s.count}>{caption(hero)}</Text>}
      </View>
      {thumbs ? (
        <View style={[preview ? s.filmstrip : s.thumbs, preview?.arrowsOnPhoto && s.detailFilmstrip]}>
          {!arrowsOnPhoto && list.length > 1 ? arrow(-1, s.arrow) : null}
          {thumbnails(preview ? start : 0, preview ? start + 5 : list.length)}
          {!arrowsOnPhoto && list.length > 1 ? arrow(1, s.arrow) : null}
        </View>
      ) : null}
      {preview ? (
        <Sheet open={preview.open} onClose={() => preview.setOpen(false)} title={title} width={960} testID="give-photos-sheet">
          {selection ? <SwipePhoto onStep={nav}>{enlarged}</SwipePhoto> : <View style={s.largePhoto}>{enlarged}</View>}
          <View style={s.lightboxNav}>
            {list.length > 1 ? arrow(-1, selection ? s.step : s.arrow) : null}
            <Text style={[s.factLabel, selection && s.caption]} accessibilityLiveRegion="polite" accessibilityState={{ busy: large === "loading" }}>
              {warmNext && largeIndex >= 0 ? `${largeIndex + 1} of ${list.length} · ${list[largeIndex].label}` : caption(large)}
            </Text>
            {list.length > 1 ? arrow(1, selection ? s.step : s.arrow) : null}
          </View>
        </Sheet>
      ) : null}
    </View>
  );
}

/**
 * What a covering dealer can do on a car (#621): the cover form with the gauge,
 * or what stands instead (a failed load, your standing cover, a car you declined, out of the live feed). Giving asks
 * first. The rules are the server's (`can_place_cover`, #454); `takes` is the list's say when it refreshed meanwhile.
 */
export function CoverAction({ d, title, takes = true, onGiven, onDeclined, onSkip, app, amountRef }: {
  amountRef?: React.Ref<TextInput>;
  d: CarDetail; title: string; takes?: boolean; onSkip?: () => void; app?: boolean;
  /** A write this opening made succeeded (useCarDetail answers false once the opening is gone, review #618). */
  onGiven: (message: string) => void; onDeclined: (message: string) => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const [editing, setEditing] = useState(false);
  const sub = d.sub;
  const mine = d.mine;
  const cancelled = mine?.status === "cancelled";
  const declinedMine = mine?.status === "declined" || cancelled;
  const label = declinedMine ? "Give another price" : mine ? "Review cover" : "Give cover";
  const open = d.canPlace && takes;
  const canGive = open && !!d.val && !d.busy;
  const give = () => {
    if (!canGive) return; // a confirmation left open after the car left the live feed sends nothing (the API refuses too)
    const m = `${mine && !cancelled ? d.val === mine.price_zar ? "Cover renewed" : "Cover revised" : "Cover given"} · ${title} · ${rand(d.val)}`;
    d.give().then((ok) => { setConfirm(false); if (ok) { setEditing(false); onGiven(m); } });
  };
  const decline = () => { const m = `Declined · ${title}`; d.decline().then((ok) => { if (ok) onDeclined(m); }); };

  let action: React.ReactNode;
  if (d.error) {
    action = <Callout lead="Couldn't open this car" testID="open-error">{d.error}<Btn small label="Retry" onPress={d.retry} style={{ marginTop: 8, alignSelf: "flex-start" }} /></Callout>;
  } else if (!sub && !(app && d.opening)) {
    action = <Text style={[TYPE.textSm, { color: C.sand }]}>Loading the car…</Text>;
  } else if (!open && !(app && d.opening)) { // out of the live feed or concluded: the server's can_place_cover (#454)
    action = <Callout tone="dim" lead="No longer open for covers" testID="open-off-feed">{cancelled ? "Your cover was cancelled when the vehicle changed." : mine ? `${offFeedMine(declinedMine)} Your cover: ${rand(mine.price_zar)}.` : OFF_FEED}</Callout>;
  } else if (mine && !declinedMine && !editing) {
    action = <Callout tone="ok" lead={`You covered ${rand(mine.price_zar)}`}>
      <Text style={[TYPE.textSm, { color: C.paper }]}>It stays open until the dealer records the outcome.</Text>
      {mine.status !== "closed" && mine.status !== "accepted" ? <Btn small kind="graphite" label="Revise or renew cover"
        style={app ? { minHeight: 44 } : onSkip ? { marginTop: 8, alignSelf: "flex-start" } : undefined} onPress={() => setEditing(true)} testID="revise-cover" /> : null}
    </Callout>;
  } else {
    action = (
      <>
        {cancelled ? <Text style={[TYPE.textSm, { color: C.amber }]}>Your previous cover was cancelled. Review the updated vehicle condition before giving a new price.</Text>
          : declinedMine ? <Text style={[TYPE.textSm, { color: C.sand }]}>{`The dealer declined your cover of ${rand(mine.price_zar)}. You can give another price while the car is open for covers.`}</Text> : null}
        <CoverBox app={app} amountRef={amountRef} d={d} label={label} onGive={() => setConfirm(true)} onDecline={mine && !declinedMine ? undefined : decline} onSkip={onSkip} />
      </>
    );
  }
  return (
    <>
      {onSkip && sub && !d.error ? <ReferenceValues sub={sub} /> : null}
      {action}
      {!d.loading ? <CoverConfirmation shown={confirm} available={open} canGive={canGive} busy={d.busy} car={sub} title={title}
        amount={d.val} previous={cancelled ? undefined : mine?.price_zar} onClose={() => { if (!app || !d.pending()) setConfirm(false); }} onConfirm={give} /> : null}
    </>
  );
}

const s = StyleSheet.create({
  grow: { flexGrow: 1 },
  photo: { borderRadius: 12, overflow: "hidden", backgroundColor: C.slate },
  round: { position: "absolute", top: "50%", transform: [{ translateY: -20 }], width: 40, height: 40, borderRadius: 20,
    borderWidth: 1.5, borderColor: "rgba(255,255,255,0.4)", alignItems: "center", justifyContent: "center" },
  roundDark: { backgroundColor: C.overPhoto },
  count: { ...TYPE.textXs, position: "absolute", top: 10, left: 10, color: C.white, backgroundColor: "rgba(10,10,10,0.65)", paddingVertical: 4, paddingHorizontal: 10, borderRadius: 999, overflow: "hidden" },
  thumb: { width: 76, aspectRatio: 16 / 9, borderRadius: 6, overflow: "hidden", backgroundColor: C.slate, opacity: 0.75, borderWidth: 1, borderColor: "transparent" },
  thumbOn: { opacity: 1, borderColor: C.white },
  thumbs: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  filmstrip: { flexDirection: "row", alignItems: "center", gap: 4 },
  detailFilmstrip: { justifyContent: "center", gap: 7, paddingHorizontal: 4, paddingBottom: 7 },
  previewThumb: { flexShrink: 1, minWidth: 0 },
  detailThumb: { flex: 1, minWidth: 0, maxWidth: "20%", height: "auto", aspectRatio: 1.36, opacity: 1 },
  slowLarge: { top: 10, bottom: "auto" },
  slowPhoto: { left: "auto", right: 10 },
  detailCount: { top: "auto", bottom: 9, fontSize: 15, lineHeight: 20 },
  swipeCount: { position: "absolute", right: 12, bottom: 12, minHeight: 28 },
  previewThumbOn: { borderColor: C.green, opacity: 1 },
  zoom: { position: "absolute", top: 8, right: 8, width: 30, height: 30, borderRadius: 7, backgroundColor: C.veil, alignItems: "center", justifyContent: "center" },
  arrow: { alignItems: "center", justifyContent: "center", width: 26, height: 34, flexShrink: 0 },
  enlarged: { backgroundColor: C.void, borderRadius: 10, overflow: "hidden",
    ...(Platform.OS === "web" && { touchAction: "pan-y" as const }) },
  step: { width: 48, height: 48, alignItems: "center", justifyContent: "center", borderRadius: 24, backgroundColor: C.slate },
  caption: { textAlign: "center", flexShrink: 1 },
  largePhoto: { position: "relative", minHeight: 200, maxHeight: 500, aspectRatio: 1.7, backgroundColor: C.void },
  lightboxNav: { flexDirection: "row", justifyContent: "center", alignItems: "center", gap: 16, marginTop: 6 },
  factLabel: { ...body(500), fontSize: 13, lineHeight: 18, color: C.paper },
});
