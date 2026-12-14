/**
 * A car opened in place under its row in the desktop table (Car Feed #478 / #615, app.js giveBody's `.xrow` and
 * exGallery, desktop.css `.ex`): the photo gallery, the facts with the link to the full car page, and the cover form
 * with the gauge, or what stands instead (your cover, a declined car, out of the feed). Giving asks first.
 */
import { carName } from "@/src/utils/carName";
import { useRouter } from "expo-router";
import React, { useState } from "react";
import { Image, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import CalendarDays from "lucide-react-native/icons/calendar-days";
import Fuel from "lucide-react-native/icons/fuel";
import Settings2 from "lucide-react-native/icons/settings-2";
import CarFront from "lucide-react-native/icons/car-front";
import Palette from "lucide-react-native/icons/palette";
import Gauge from "lucide-react-native/icons/gauge";
import Wrench from "lucide-react-native/icons/wrench";
import ClipboardCheck from "lucide-react-native/icons/clipboard-check";
import Maximize from "lucide-react-native/icons/maximize";

import { PHOTO_ORDER } from "@/src/types/vehicle";
import { resolvePhoto } from "@/src/utils/vehicle-detail";
import { carValues, valueLabel } from "@/src/features/vehicle/tuAnswer";
import { EstimateTag } from "../InfoTip";
import { DEALER_SIDEBAR_WIDTH } from "../DealerSidebar";
import { km, rand } from "../format";
import { body, TYPE } from "../fonts";
import { Hatch } from "../Hatch";
import { NavIcon } from "../NavIcon";
import { PhotoStage, photoAhead, type StageState } from "../PhotoStage";
import { Sheet } from "../Sheet";
import { C, LAYOUT } from "../tokens";
import { Btn, Callout, Plate } from "../ui";
import { serviceLabel } from "../vehicle/model";
import { CoverBox, CoverField, ReferenceValues } from "./CoverBox";
import { CoverConfirmation } from "./CoverConfirmation";
import { fuelOf, transOf, yearOf, type GiveCar } from "./filters";
import { useCarDetail, type CarDetail, type CoverDraft } from "./useCarDetail";
import type { Tab } from "./useGiveCover";
import { OFF_FEED, offFeedMine } from "@/src/utils/coverFeed";
import { reconTotal, takesCovers } from "./view";

export const carTitle = (c: GiveCar | null) => (c ? carName(yearOf(c), c.make_name, c.model_name, c.derivative_name) : "");

const vehiclePhotos = (photos: Parameters<typeof resolvePhoto>[0]) =>
  PHOTO_ORDER.flatMap(p => {
    const uri = resolvePhoto(photos, p.key, p.fallback);
    return uri ? [{ uri, label: p.label }] : [];
  });

/** Previous and Next, the current photo's name, and selectable thumbnails. */
export function Gallery({ sub, photos, title, height, aspectRatio = 2, fill, thumbs = true, flat, preview }: {
  sub?: any; photos?: ReturnType<typeof vehiclePhotos>; title: string; height?: number; aspectRatio?: number; fill?: boolean; thumbs?: boolean; flat?: boolean;
  preview?: { open: boolean; setOpen: (open: boolean) => void; arrowsOnPhoto?: boolean };
}) {
  const box = [s.photo, height == null ? { aspectRatio } : { height }, fill && s.grow, flat && { borderRadius: 0 }];
  const list = photos ?? vehiclePhotos(sub?.photos);
  const [i, setI] = useState(0);
  const [ahead, setAhead] = useState(0); // the arrow last pointed at or pressed
  // The photo and the enlarged window each load their own copy, so each says what it has on show (#943).
  const [hero, setHero] = useState<StageState>("ready");
  const [large, setLarge] = useState<StageState>("ready");
  const [frameRatio, setFrameRatio] = useState(0);
  const [ratios, setRatios] = useState<Record<string, number>>({});
  // The thumbnails load the same photos, so a photo's shape is known before it is chosen and it doesn't jump (#877).
  // getSize reads the loaded copy: in a browser the load event has already lost its image when it arrives here.
  const learn = (uri: string) => {
    if (preview?.arrowsOnPhoto && !ratios[uri]) Image.getSize(uri, (width, height) => setRatios(known => ({ ...known, [uri]: width / height })), () => {});
  };
  const arrowsOnPhoto = !preview || preview.arrowsOnPhoto;
  if (!list.length) return <View style={box}><Hatch /></View>;
  const at = i % list.length;
  const cur = list[at];
  // Keep the vehicle in frame on tall phone shots and narrower laptops.
  const fits = (uri: string) => frameRatio > 0 && Math.abs((ratios[uri] ?? 0) / frameRatio - 1) < 0.12;
  const nav = (d: number) => { setAhead(d); setI((at + d + list.length) % list.length); };
  const uris = list.map(p => p.uri);
  const stage = { photos: uris, photo: cur.uri, next: photoAhead(uris, at, ahead), label: `${title}, ${cur.label}` };
  const caption = (state: StageState) => (state === "loading" ? `Loading ${cur.label}…` : `${at + 1} of ${list.length} · ${cur.label}`);
  const arrow = (dir: -1 | 1, style?: React.ComponentProps<typeof Pressable>["style"]) => (
    <Pressable onHoverIn={() => setAhead(dir)} onPress={() => nav(dir)} accessibilityRole="button" accessibilityLabel={dir < 0 ? "Previous photo" : "Next photo"} style={style}>
      <NavIcon name={dir < 0 ? "back" : "chevron"} size={18} color={C.white} />
    </Pressable>
  );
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
        <Image source={{ uri: p.uri }} style={StyleSheet.absoluteFill} resizeMode={preview?.arrowsOnPhoto ? "cover" : "contain"} onLoad={() => learn(p.uri)} />
      </Pressable>
    );
  });
  return (
    <View style={[{ gap: preview ? 6 : 8 }, fill && s.grow]}>
      <View style={box} onLayout={preview?.arrowsOnPhoto ? ({ nativeEvent: { layout } }) => {
        if (layout.height) setFrameRatio(layout.width / layout.height);
      } : undefined}>
        <PhotoStage {...stage} resizeMode={uri => preview?.arrowsOnPhoto && !fits(uri) ? "contain" : "cover"} onLoad={learn} onState={setHero} />
        {arrowsOnPhoto && list.length > 1 ? (
          <>
            {arrow(-1, [s.round, preview && s.roundDark, { left: 10 }])}
            {arrow(1, [s.round, preview && s.roundDark, { right: 10 }])}
          </>
        ) : null}
        {preview?.arrowsOnPhoto ? <Text style={[s.count, s.detailCount]}>{hero === "loading" ? `Loading ${cur.label}…` : `${at + 1} / ${list.length}`}</Text> : null}
        {preview ? <Pressable style={s.zoom} onPress={() => preview.setOpen(true)} accessibilityRole="button" accessibilityLabel="Enlarge vehicle photos">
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
          <View style={s.largePhoto}>
            <PhotoStage {...stage} resizeMode="contain" onState={setLarge} />
          </View>
          <View style={s.lightboxNav}>
            {list.length > 1 ? arrow(-1, s.arrow) : null}
            <Text style={s.factLabel}>{caption(large)}</Text>
            {list.length > 1 ? arrow(1, s.arrow) : null}
          </View>
        </Sheet>
      ) : null}
    </View>
  );
}

const COVER_MIN = 280;

/** Keep the gallery, facts and cover form side by side while all three have room. */
export function layoutFor(width: number) {
  if (width >= 874) return { cols: 3, photo: 232 } as const;
  if (width >= 620) return { cols: 2, photo: 200 } as const;
  return { cols: 1, photo: 220 } as const;
}

/**
 * What a covering dealer can do on a car (Give cover's open row and the car page, #621): the cover form with the gauge,
 * or what stands instead (a failed load, your standing cover, a car you declined, out of the live feed). Giving asks
 * first. The rules are the server's (`can_place_cover`, #454); `takes` is the list's say when it refreshed meanwhile.
 */
export function CoverAction({ d, title, takes = true, declinedByYou, onGiven, onDeclined, inline, onSkip, editingDraft, app }: {
  d: CarDetail; title: string; takes?: boolean; declinedByYou?: boolean; inline?: boolean; onSkip?: () => void; editingDraft?: boolean; app?: boolean;
  /** A write this opening made succeeded (useCarDetail answers false once the opening is gone, review #618). */
  onGiven: (message: string) => void; onDeclined: (message: string) => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const [editing, setEditing] = useState(!!editingDraft);
  const sub = d.sub;
  const mine = d.mine;
  const cancelled = mine?.status === "cancelled";
  const declinedMine = mine?.status === "declined" || cancelled;
  const label = declinedMine ? "Give another price" : mine ? "Review cover" : inline ? "Place cover" : "Give cover";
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
  } else if (!sub) {
    action = <Text style={[TYPE.textSm, { color: C.sand }]}>Loading the car…</Text>;
  } else if (!open) { // out of the live feed or concluded: the server's can_place_cover (#454)
    action = <Callout tone="dim" lead="No longer in the live feed" testID="open-off-feed">{cancelled ? "Your cover was cancelled when the vehicle condition changed." : mine ? `${offFeedMine(declinedMine)} Your cover: ${rand(mine.price_zar)}.` : OFF_FEED}</Callout>;
  } else if (declinedByYou && !mine) {
    action = <Text style={[TYPE.textMd, { color: C.sand }]}>You declined this car.</Text>;
  } else if (mine && !declinedMine && !editing) {
    action = <Callout tone="ok" lead={`You covered ${rand(mine.price_zar)}`}>
      <Text style={[TYPE.textSm, { color: C.paper }]}>It stays open until the dealer records the outcome.</Text>
      {mine.status !== "closed" && mine.status !== "accepted" ? <Btn small kind="graphite" label="Revise or renew cover"
        onPress={() => setEditing(true)} testID="revise-cover" /> : null}
    </Callout>;
  } else {
    action = (
      <>
        {cancelled ? <Text style={[TYPE.textSm, { color: C.amber }]}>Your previous cover was cancelled. Review the updated vehicle condition before giving a new price.</Text>
          : declinedMine ? <Text style={[TYPE.textSm, { color: C.sand }]}>{`The dealer declined your cover of ${rand(mine.price_zar)}. You can give another price while the car is in the live feed.`}</Text> : null}
        <CoverBox app={app} d={d} label={label} onGive={() => setConfirm(true)} onDecline={mine && !declinedMine ? undefined : decline} inline={inline} onSkip={onSkip} />
      </>
    );
  }
  return (
    <>
      {action}
      {onSkip && sub && !d.error && (!open || (mine && !declinedMine && !editing)) ? <ReferenceValues sub={sub} /> : null}
      <CoverConfirmation shown={confirm} available={open} canGive={canGive} busy={d.busy} car={sub} title={title}
        amount={d.val} previous={cancelled ? undefined : mine?.price_zar} onClose={() => { if (!app || !d.pending()) setConfirm(false); }} onConfirm={give} />
    </>
  );
}

export function OpenCar({ car, tab, session, onProcessed, saved, draft }: {
  car: GiveCar; tab: Tab; session: string;
  /** Save for later (#687), when the page has it: the car's state and a toggle. */
  saved?: { has: (id: string) => boolean; toggle: (id: string) => unknown };
  draft?: CoverDraft;
  /** A cover was given or the car declined in this opening (`session`, which the caller checks is still the open one). */
  onProcessed: (id: string, message: string, session: string) => void;
}) {
  const router = useRouter();
  const { width: win } = useWindowDimensions();
  // Start with the available content width until the expanded row is measured.
  const [measured, setMeasured] = useState(0);
  const [photosOpen, setPhotosOpen] = useState(false);
  const layout = layoutFor(measured || Math.min(win, 1600) - DEALER_SIDEBAR_WIDTH - 2 * LAYOUT.gutterDesk - 16);
  const d = useCarDetail(car.id, session, true, draft);
  const title = carTitle(car);
  const sub = d.sub;
  const spec: GiveCar = { ...car, ...sub };
  const facts = [
    { icon: CalendarDays, label: "Year", value: yearOf(spec) },
    { icon: CarFront, label: "Plate", value: spec.license_number, plate: true },
    { icon: Settings2, label: "M&M code", value: spec.tu_values_mm_code ?? spec.mm_code },
    { icon: Fuel, label: "Fuel", value: fuelOf(spec) },
    { icon: Settings2, label: "Transmission", value: transOf(spec) },
    { icon: CarFront, label: "Body type", value: spec.body_type },
    { icon: Palette, label: "Colour", value: spec.colour },
    { icon: Gauge, label: "Mileage", value: km(spec.mileage) },
    { icon: ClipboardCheck, label: "Service history", value: serviceLabel(spec) },
    { icon: Wrench, label: "Recon estimate", value: sub ? rand(reconTotal(sub)) : null },
  ];

  const photos = vehiclePhotos(sub?.photos);
  if (!photos.length && car.thumbnail) photos.push({ uri: car.thumbnail, label: "Vehicle thumbnail" });
  const widePanel = layout.cols === 3 && s.fillPanel;
  const gallery = (
    <View style={[s.panel, widePanel, s.galleryPanel]}>
      <Gallery photos={photos} title={title} height={layout.photo} fill={layout.cols === 3}
        preview={{ open: photosOpen, setOpen: setPhotosOpen }} />
    </View>
  );
  const details = (
    <View style={[s.panel, widePanel]} testID="give-open-details">
      <Text accessibilityRole="header" style={[s.panelTitle, s.detailsTitle]}>Vehicle details</Text>
      <View style={s.grow}>
        {facts.map(({ icon: Icon, label, value, plate }) => (
          <View key={label} style={s.fact}>
            <Icon size={15} color={C.paper} aria-hidden />
            <Text style={s.factLabel}>{label}</Text>
            {plate && value ? <Plate small text={value} style={s.factPlate} /> : (
              <Text style={[s.factValue, (!value || value === "—") && s.emptyFact]}>{value || "—"}</Text>
            )}
          </View>
        ))}
      </View>
      <View style={s.links}>
        <Btn small kind="graphite" icon="submissions" label="Details" testID="open-details" style={[s.button, s.link]} textStyle={s.buttonText}
          onPress={() => router.push(`/cover/${car.id}` as never)} />
        <Btn small kind="graphite" icon="vinReports" label="Reports" testID="give-open-reports" style={[s.button, s.link]} textStyle={s.buttonText}
          onPress={() => router.push({ pathname: "/cover/[id]", params: { id: car.id, tab: "reports" } })} />
        <Btn small kind="graphite" icon="gallery" label={photos.length ? `Photos (${photos.length})` : "Photos"} testID="give-open-photos"
          style={[s.button, s.link]} textStyle={s.buttonText} disabled={!photos.length} onPress={() => setPhotosOpen(true)} />
      </View>
      {saved ? <Btn small kind="graphite" icon="bookmark" label={saved.has(car.id) ? "Saved for later · Remove" : "Save for later"} testID="open-save"
        style={s.button} textStyle={s.buttonText} onPress={() => void saved.toggle(car.id)} /> : null}
    </View>
  );
  const cover = (
    <View style={[s.panel, widePanel, s.coverPanel]}>
      <Text accessibilityRole="header" style={s.panelTitle}>Place your cover</Text>
      <CoverAction inline d={d} title={title} takes={takesCovers(car)} declinedByYou={tab === "declined"} editingDraft={draft?.amount !== undefined}
        onGiven={(m) => onProcessed(car.id, m, session)} onDeclined={(m) => onProcessed(car.id, m, session)} />
    </View>
  );

  return (
    <View testID="open-car" onLayout={(e) => setMeasured(Math.round(e.nativeEvent.layout.width))}>
      {layout.cols === 3 ? (
        <View style={[s.row, s.panelRow]}>
          <View style={{ flex: 1.18, minWidth: 310 }}>{gallery}</View>
          <View style={{ flex: 0.92, minWidth: 244 }}>{details}</View>
          <View style={{ flex: 1.02, minWidth: COVER_MIN }}>{cover}</View>
        </View>
      ) : layout.cols === 2 ? (
        <View style={s.row}>
          <View style={{ flex: 1, minWidth: 0, gap: 8 }}>{gallery}{details}</View>
          <View style={{ width: COVER_MIN }}>{cover}</View>
        </View>
      ) : (
        <View style={{ gap: 8 }}>{gallery}{details}{cover}</View>
      )}
    </View>
  );
}

/** The phone's Place cover sheet (app.js placeSheet): the TransUnion values, the cover field and Confirm cover. */
export function PlaceSheet({ car, session, onClose, onProcessed }: {
  car: GiveCar | null; session: string; onClose: () => void; onProcessed: (id: string, message: string) => void;
}) {
  const d = useCarDetail(car?.id ?? null, session);
  const title = carTitle(car);
  const again = d.mine?.status === "declined";
  const give = () => {
    if (!car) return;
    const m = `Cover given · ${title} · ${rand(d.val)}`;
    d.give().then((ok) => { if (ok) { onClose(); onProcessed(car.id, m); } });
  };
  return (
    <Sheet open={!!car} onClose={onClose} title={again ? "Give another price" : "Place cover"} testID="place-sheet" accent={C.green} icon="giveCover"
      actions={<>
        <Btn kind="success" block label="Confirm cover" onPress={give} disabled={!d.sub || !d.canPlace || !d.val || d.busy} testID="place-confirm" />
        <Btn block label="Cancel" onPress={onClose} />
      </>}>
      <View style={{ gap: 12 }}>
        <Text style={[TYPE.textMd, { color: C.sand }]}>{title}</Text>
        {d.error ? <Callout lead="Couldn't open this car">{d.error}</Callout> : !d.sub ? <Text style={[TYPE.textSm, { color: C.sand }]}>Loading the car…</Text> : !d.canPlace ? <Callout tone="dim" lead="No longer in the live feed">{OFF_FEED}</Callout> : (
          <>
            <View style={{ flexDirection: "row", gap: 24 }}>
              {((v) => [[valueLabel("trade", v.estimate), v.trade], [valueLabel("retail", v.estimate), v.retail]] as const)(carValues(d.sub)).map(([k, v]) => (
                <View key={k}><Text style={[TYPE.textSm, { color: C.sand }]}>{k}</Text><Text style={[TYPE.displaySm, { color: C.white }]}>{rand(v)}</Text></View>
              ))}
            </View>
            {carValues(d.sub).estimate ? <View testID="open-estimate" style={{ zIndex: 2 }}><EstimateTag answered={carValues(d.sub).answered} /></View> : null}
            {d.mine?.status === "cancelled" ? <Text style={[TYPE.textSm, { color: C.amber }]}>Your cover was cancelled. Check the updated condition before giving a new price.</Text>
              : again ? <Text style={[TYPE.textSm, { color: C.sand }]}>{`The dealer declined your cover of ${rand(d.mine.price_zar)}. You can give another price while the car is in the live feed.`}</Text> : null}
            <CoverField d={d} />
            <Text style={[TYPE.textSm, { color: C.sand }]}>The dealer sees your number and your name; other dealers never do. It stays open until the dealer records the outcome.</Text>
          </>
        )}
      </View>
    </Sheet>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  panelRow: { alignItems: "stretch" },
  fillPanel: { flex: 1 },
  panel: { borderWidth: 1, borderColor: C.mist, borderRadius: 9, backgroundColor: C.ink, padding: 9 },
  galleryPanel: { padding: 5 },
  grow: { flexGrow: 1 },
  coverPanel: { gap: 8 },
  panelTitle: { ...body(700), color: C.white, fontSize: 14, lineHeight: 19, paddingBottom: 5, borderBottomWidth: 1, borderColor: C.mist },
  detailsTitle: { fontSize: 16, lineHeight: 22 },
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
  detailCount: { top: "auto", bottom: 9, fontSize: 15, lineHeight: 20 },
  previewThumbOn: { borderColor: C.green, opacity: 1 },
  zoom: { position: "absolute", top: 8, right: 8, width: 30, height: 30, borderRadius: 7, backgroundColor: C.veil, alignItems: "center", justifyContent: "center" },
  arrow: { alignItems: "center", justifyContent: "center", width: 26, height: 34, flexShrink: 0 },
  largePhoto: { position: "relative", minHeight: 200, maxHeight: 500, aspectRatio: 1.7, backgroundColor: C.void },
  lightboxNav: { flexDirection: "row", justifyContent: "center", alignItems: "center", gap: 16, marginTop: 6 },
  fact: { flexDirection: "row", alignItems: "center", flexGrow: 1, gap: 8, minHeight: 25, paddingVertical: 3, borderBottomWidth: 1, borderBottomColor: C.mist },
  factLabel: { ...body(500), fontSize: 13, lineHeight: 18, color: C.paper },
  factValue: { ...body(600), flex: 1, fontSize: 14, lineHeight: 18, color: C.white, textAlign: "right" },
  factPlate: { alignSelf: "center", marginLeft: "auto", flexShrink: 1 },
  emptyFact: { color: C.dusk },
  links: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 8, marginBottom: 6 },
  link: { flexGrow: 1 },
  button: { minHeight: 36, paddingHorizontal: 6, gap: 6 },
  buttonText: { fontSize: 13, lineHeight: 18 },
});
