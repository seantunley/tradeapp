import { MeasuredImage } from "@/src/components/MeasuredImage";
import { measureNavigation } from "@/src/utils/navigationPerformance";
/**
 * A car opened in place under its row in the desktop table (Car Feed #478 / #615, app.js giveBody's `.xrow` and
 * exGallery, desktop.css `.ex`): the photo gallery, the facts with the link to the full car page, and the cover form
 * with the gauge, or what stands instead (your cover, a declined car, out of the feed). Giving asks first.
 */
import { carName } from "@/src/utils/carName";
import { useRouter } from "expo-router";
import React, { useState } from "react";
import { Image, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";

import { extrasText, panelsText } from "@/src/features/submit/options";
import { PHOTO_ORDER } from "@/src/types/vehicle";
import { resolvePhoto } from "@/src/utils/vehicle-detail";
import { carValues, valueLabel } from "@/src/features/vehicle/tuAnswer";
import { EstimateTag } from "../InfoTip";
import { rand } from "../format";
import { body, TYPE } from "../fonts";
import { Hatch } from "../Hatch";
import { NavIcon } from "../NavIcon";
import { Sheet } from "../Sheet";
import { C } from "../tokens";
import { Btn, Callout, TextLink } from "../ui";
import { conditionLabel, serviceLabel } from "../vehicle/model";
import { CoverBox, CoverField } from "./CoverBox";
import { fuelOf, transOf, yearOf, type GiveCar } from "./filters";
import { useCarDetail, type CarDetail } from "./useCarDetail";
import type { Tab } from "./useGiveCover";
import { OFF_FEED, offFeedMine } from "@/src/utils/coverFeed";
import { reconTotal, takesCovers } from "./view";

export const carTitle = (c: GiveCar | null) => (c ? carName(yearOf(c), c.make_name, c.model_name, c.derivative_name) : "");

/** exGallery: the photo with Previous and Next, "1 of 3 · Front Quarter", and a thumbnail for each photo. */
export function Gallery({ sub, title, height, thumbs = true, flat }: { sub: any; title: string; height: number; thumbs?: boolean; flat?: boolean }) {
  const box = [s.photo, { height }, flat && { borderRadius: 0 }];
  const list = PHOTO_ORDER.map((p) => ({ uri: resolvePhoto(sub?.photos, p.key, p.fallback), label: p.label })).filter((p) => p.uri);
  const [i, setI] = useState(0);
  if (!list.length) return <View style={box}><Hatch /></View>;
  const at = i % list.length;
  const cur = list[at];
  const nav = (d: number) => setI((at + d + list.length) % list.length);
  return (
    <View style={{ gap: 8 }}>
      <View style={box}>
        <MeasuredImage target="cover_detail" source={{ uri: cur.uri }} style={StyleSheet.absoluteFill} resizeMode="cover" accessibilityLabel={`${title}, ${cur.label}`} />
        {list.length > 1 ? (
          <>
            <Pressable onPress={() => nav(-1)} accessibilityRole="button" accessibilityLabel="Previous photo" style={[s.round, { left: 10, top: (height - 40) / 2 }]}><NavIcon name="back" size={18} color={C.white} /></Pressable>
            <Pressable onPress={() => nav(1)} accessibilityRole="button" accessibilityLabel="Next photo" style={[s.round, { right: 10, top: (height - 40) / 2 }]}><NavIcon name="chevron" size={18} color={C.white} /></Pressable>
          </>
        ) : null}
        <Text style={s.count}>{`${at + 1} of ${list.length} · ${cur.label}`}</Text>
      </View>
      {thumbs ? <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {list.map((p, k) => (
          <Pressable key={p.label} onPress={() => setI(k)} accessibilityRole="button" accessibilityLabel={`Photo ${k + 1}: ${p.label}`}
            aria-current={k === at} style={({ hovered }: any) => [s.thumb, k === at ? s.thumbOn : hovered ? { opacity: 0.85 } : null]}>
            <Image source={{ uri: p.uri }} style={StyleSheet.absoluteFill} resizeMode="cover" />
          </Pressable>
        ))}
      </View> : null}
    </View>
  );
}

/** Narrowest the cover form takes: the 200px gauge, 20 apart, and the field with its four buttons. */
const COVER_MIN = 440;
/**
 * desktop.css `.ex` at the width the row has (review #618): three columns (photos, facts, cover) when the facts keep
 * at least 220px beside a 420px gallery and the 520px form, two (photos over facts, then the form) down to 760, and
 * stacked below. Give cover and Decline stay whole at every width; nothing is clipped by the table.
 */
export function layoutFor(width: number) {
  if (width >= 420 + 220 + 520 + 56) return { cols: 3, photo: 280 } as const;
  if (width >= 300 + 28 + COVER_MIN) return { cols: 2, photo: 240 } as const;
  return { cols: 1, photo: 240 } as const;
}

/**
 * What a covering dealer can do on a car (Give cover's open row and the car page, #621): the cover form with the gauge,
 * or what stands instead (a failed load, your standing cover, a car you declined, out of the live feed). Giving asks
 * first. The rules are the server's (`can_place_cover`, #454); `takes` is the list's say when it refreshed meanwhile.
 */
export function CoverAction({ d, title, takes = true, declinedByYou, onGiven, onDeclined }: {
  d: CarDetail; title: string; takes?: boolean; declinedByYou?: boolean;
  /** A write this opening made succeeded (useCarDetail answers false once the opening is gone, review #618). */
  onGiven: (message: string) => void; onDeclined: (message: string) => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const sub = d.sub;
  const mine = d.mine;
  const declinedMine = mine?.status === "declined";
  const label = declinedMine ? "Give another price" : "Give cover";
  const open = d.canPlace && takes;
  const canGive = open && !!d.val && !d.busy;
  const give = () => {
    if (!canGive) return; // a confirmation left open after the car left the live feed sends nothing (the API refuses too)
    const m = `Cover given · ${title} · ${rand(d.val)}`;
    d.give().then((ok) => { setConfirm(false); if (ok) onGiven(m); });
  };
  const decline = () => { const m = `Declined · ${title}`; d.decline().then((ok) => { if (ok) onDeclined(m); }); };

  let action: React.ReactNode;
  if (d.error) {
    action = <Callout lead="Couldn't open this car" testID="open-error">{d.error}<Btn small label="Retry" onPress={d.retry} style={{ marginTop: 8, alignSelf: "flex-start" }} /></Callout>;
  } else if (!sub) {
    action = <Text style={[TYPE.textSm, { color: C.sand }]}>Loading the car…</Text>;
  } else if (!open) { // out of the live feed or concluded: the server's can_place_cover (#454)
    action = <Callout tone="dim" lead="No longer in the live feed" testID="open-off-feed">{mine ? `${offFeedMine(declinedMine)} Your cover: ${rand(mine.price_zar)}.` : OFF_FEED}</Callout>;
  } else if (declinedByYou && !mine) {
    action = <Text style={[TYPE.textMd, { color: C.sand }]}>You declined this car.</Text>;
  } else if (mine && !declinedMine) {
    action = <Callout tone="ok" lead={`You covered ${rand(mine.price_zar)}`}>It stays open until the dealer records the outcome.</Callout>;
  } else {
    action = (
      <>
        {declinedMine ? <Text style={[TYPE.textSm, { color: C.sand }]}>{`The dealer declined your cover of ${rand(mine.price_zar)}. You can give another price while the car is in the live feed.`}</Text> : null}
        <CoverBox d={d} label={label} onGive={() => setConfirm(true)} onDecline={decline} />
      </>
    );
  }
  return (
    <>
      {action}
      <Sheet open={confirm} onClose={() => setConfirm(false)} title={`Give cover of ${rand(d.val)}?`}
        actions={<>
          <Btn kind="primary" label="Confirm cover" onPress={give} disabled={!canGive} style={{ minWidth: 140 }} testID="confirm-cover" />
          <Btn label="Cancel" onPress={() => setConfirm(false)} style={{ minWidth: 140 }} />
        </>}>
        {open ? `${title}. The dealer sees your number and your name; other dealers never do. It stays open until the dealer records the outcome.`
          : <Callout tone="dim" lead="No longer in the live feed" testID="confirm-off-feed">{OFF_FEED}</Callout>}
      </Sheet>
    </>
  );
}

export function OpenCar({ car, tab, session, onProcessed, saved }: {
  car: GiveCar; tab: Tab; session: string;
  /** Save for later (#687), when the page has it: the car's state and a toggle. */
  saved?: { has: (id: string) => boolean; toggle: (id: string) => unknown };
  /** A cover was given or the car declined in this opening (`session`, which the caller checks is still the open one). */
  onProcessed: (id: string, message: string, session: string) => void;
}) {
  const router = useRouter();
  const { width: win } = useWindowDimensions();
  // The width the open row has: measured, and until then the window less the page gutters and the table padding.
  const [measured, setMeasured] = useState(0);
  const layout = layoutFor(measured || Math.min(win, 1600) - 124);
  const d = useCarDetail(car.id, session);
  const title = carTitle(car);
  const sub = d.sub;
  // Preview only enriches read-only facts; CoverAction and gallery still require full detail.
  const factsSub = sub ?? d.preview;
  const action = <CoverAction d={d} title={title} takes={takesCovers(car)} declinedByYou={tab === "declined"}
    onGiven={(m) => onProcessed(car.id, m, session)} onDeclined={(m) => onProcessed(car.id, m, session)} />;
  const facts: [string, string][] = [
    ["Condition", conditionLabel(car) || "—"],
    ["Service history", serviceLabel(factsSub ?? car) || "—"],
    ["Gearbox · fuel", [transOf(car), fuelOf(car)].filter(Boolean).join(" · ") || "—"],
    ["Extras fitted", extrasText(factsSub) || "—"], // #631
    ["Body panels", panelsText(factsSub) || "—"],
    ["Recon estimate", factsSub ? rand(reconTotal(factsSub)) : "—"],
    ["Where", car.dealership_province || "—"],
  ];

  const gallery = sub ? <Gallery sub={sub} title={title} height={layout.photo} /> : <View style={[s.photo, { height: layout.photo }]}><Hatch /></View>;
  const details = (
    <View>
      {facts.map(([k, v]) => (
        <View key={k} style={s.fact}>
          <Text style={[TYPE.textSm, { color: C.sand, flexShrink: 0 }]}>{k}</Text>
          <Text style={[body(600), { flexShrink: 1, fontSize: 14, lineHeight: 21, color: C.white, textAlign: "right" }]}>{v}</Text>
        </View>
      ))}
      <View style={{ paddingVertical: 8, flexDirection: "row", flexWrap: "wrap", gap: 16 }}>
        <TextLink size={14} label="Details, reports and photos" testID="open-details"
          onPress={() => measureNavigation(`/cover/${car.id}`, () => router.push(`/cover/${car.id}` as never))} />
        {saved ? <TextLink size={14} label={saved.has(car.id) ? "Saved for later · Remove" : "Save for later"} testID="open-save"
          onPress={() => void saved.toggle(car.id)} /> : null}
      </View>
    </View>
  );
  const cover = <View style={{ gap: 12 }}>{action}</View>;

  return (
    <View testID="open-car" onLayout={(e) => setMeasured(Math.round(e.nativeEvent.layout.width))}>
      {layout.cols === 3 ? (
        <View style={s.row}>
          <View style={{ flexBasis: 420, flexShrink: 1, minWidth: 300 }}>{gallery}</View>
          <View style={{ flex: 1, minWidth: 220 }}>{details}</View>
          <View style={{ flexBasis: 520, flexShrink: 1, minWidth: COVER_MIN }}>{cover}</View>
        </View>
      ) : layout.cols === 2 ? (
        <View style={s.row}>
          <View style={{ flex: 1, minWidth: 0, gap: 16 }}>{gallery}{details}</View>
          <View style={{ width: COVER_MIN }}>{cover}</View>
        </View>
      ) : (
        <View style={{ gap: 18 }}>{gallery}{details}{cover}</View>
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
    <Sheet open={!!car} onClose={onClose} title={again ? "Give another price" : "Place cover"} testID="place-sheet"
      actions={<>
        <Btn kind="primary" block label="Confirm cover" onPress={give} disabled={!d.sub || !d.canPlace || !d.val || d.busy} testID="place-confirm" />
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
            {again ? <Text style={[TYPE.textSm, { color: C.sand }]}>{`The dealer declined your cover of ${rand(d.mine.price_zar)}. You can give another price while the car is in the live feed.`}</Text> : null}
            <CoverField d={d} />
            <Text style={[TYPE.textSm, { color: C.sand }]}>The dealer sees your number and your name; other dealers never do. It stays open until the dealer records the outcome.</Text>
          </>
        )}
      </View>
    </Sheet>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "flex-start", gap: 28 },
  photo: { borderRadius: 12, overflow: "hidden", backgroundColor: C.slate },
  round: { position: "absolute", width: 40, height: 40, borderRadius: 20, borderWidth: 1.5, borderColor: "rgba(255,255,255,0.4)", alignItems: "center", justifyContent: "center" },
  count: { ...TYPE.textXs, position: "absolute", top: 10, left: 10, color: C.white, backgroundColor: "rgba(10,10,10,0.65)", paddingVertical: 4, paddingHorizontal: 10, borderRadius: 999, overflow: "hidden" },
  thumb: { width: 72, height: 46, borderRadius: 6, overflow: "hidden", backgroundColor: C.slate, opacity: 0.55, borderWidth: 2, borderColor: "transparent" },
  thumbOn: { opacity: 1, borderColor: C.white },
  fact: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 14, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: C.mist },
});
