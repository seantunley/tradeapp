/**
 * The open car beside the desktop table (Car Feed #478, app.js giveBody's open row): photos, the facts, and the cover
 * form with the gauge, or what stands instead (your cover, a declined car, out of the feed). Giving asks first.
 */
import { carName } from "@/src/utils/carName";
import React, { useState } from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";

import { PHOTO_ORDER } from "@/src/types/vehicle";
import { resolvePhoto } from "@/src/utils/vehicle-detail";
import { rand } from "../format";
import { TYPE } from "../fonts";
import { NavIcon } from "../NavIcon";
import { Sheet } from "../Sheet";
import { C } from "../tokens";
import { Btn, Callout, Panel, Plate, Row, Rows, TextLink } from "../ui";
import { conditionLabel, serviceLabel } from "../vehicle/model";
import { CoverBox, CoverField } from "./CoverBox";
import { fuelOf, timeLeft, transOf, yearOf, type GiveCar } from "./filters";
import { useCarDetail } from "./useCarDetail";
import type { Tab } from "./useGiveCover";
import { OFF_FEED, offFeedMine } from "@/src/utils/coverFeed";
import { takesCovers } from "./view";

export const carTitle = (c: GiveCar | null) => (c ? carName(yearOf(c), c.make_name, c.model_name, c.derivative_name) : "");

function Photos({ sub, title }: { sub: any; title: string }) {
  const list = PHOTO_ORDER.map((p) => ({ uri: resolvePhoto(sub?.photos, p.key, p.fallback), label: p.label })).filter((p) => p.uri);
  const [i, setI] = useState(0);
  if (!list.length) return null;
  const cur = list[i % list.length];
  const nav = (d: number) => setI((i + d + list.length) % list.length);
  return (
    <View style={s.photo}>
      <Image source={{ uri: cur.uri! }} style={StyleSheet.absoluteFill} resizeMode="cover" accessibilityLabel={`${title}, ${cur.label}`} />
      {list.length > 1 ? (
        <>
          <Pressable onPress={() => nav(-1)} accessibilityRole="button" accessibilityLabel="Previous photo" style={[s.round, { left: 10 }]}><NavIcon name="back" size={16} color={C.white} /></Pressable>
          <Pressable onPress={() => nav(1)} accessibilityRole="button" accessibilityLabel="Next photo" style={[s.round, { right: 10 }]}><NavIcon name="chevron" size={16} color={C.white} /></Pressable>
        </>
      ) : null}
      <Text style={s.count}>{`${(i % list.length) + 1} of ${list.length} · ${cur.label}`}</Text>
    </View>
  );
}

export function OpenCar({ car, tab, session, onDetails, onProcessed, onClose }: {
  car: GiveCar; tab: Tab; session: string; onDetails: (c: GiveCar) => void; onProcessed: (id: string, message: string) => void; onClose: () => void;
}) {
  const d = useCarDetail(car.id, session);
  const [confirm, setConfirm] = useState(false);
  const title = carTitle(car);
  const sub = d.sub;
  const mine = d.mine;
  const declinedMine = mine?.status === "declined";
  const label = declinedMine ? "Give another price" : "Give cover";
  // The car still takes covers: the detail's can_place_cover, and the list's when a refresh changes it while this is open.
  const open = d.canPlace && takesCovers(car);
  const canGive = open && !!d.val && !d.busy;
  const give = () => {
    if (!canGive) return; // a confirmation left open after the car left the live feed sends nothing (the API refuses too)
    const m = `Cover given · ${title} · ${rand(d.val)}`;
    d.give().then((ok) => { setConfirm(false); if (ok) onProcessed(car.id, m); });
  };
  const decline = () => { const m = `Declined · ${title}`; d.decline().then((ok) => { if (ok) onProcessed(car.id, m); }); };
  const left = timeLeft(car);

  let action: React.ReactNode;
  if (d.error) {
    action = <Callout lead="Couldn't open this car" testID="open-error">{d.error}<Btn small label="Retry" onPress={d.retry} style={{ marginTop: 8, alignSelf: "flex-start" }} /></Callout>;
  } else if (!sub) {
    action = <Text style={[TYPE.textSm, { color: C.sand }]}>Loading the car…</Text>;
  } else if (!open) { // out of the live feed or concluded: the server's can_place_cover (#454)
    action = <Callout tone="dim" lead="No longer in the live feed" testID="open-off-feed">{mine ? `${offFeedMine(declinedMine)} Your cover: ${rand(mine.price_zar)}.` : OFF_FEED}</Callout>;
  } else if (tab === "declined" && !mine) {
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
    <Panel title={title} right={<Btn small icon="x" label="" accessibilityLabel="Close the car" onPress={onClose} style={{ paddingHorizontal: 8 }} />} testID="open-car">
      {sub ? <Photos sub={sub} title={title} /> : null}
      <Rows>
        {car.license_number ? <Row label="Registration" value={<Plate small text={car.license_number} />} /> : null}
        <Row label="Condition" value={conditionLabel(car) || "—"} />
        <Row label="Service history" value={serviceLabel(sub ?? car) || "—"} />
        <Row label="Gearbox · fuel" value={[transOf(car), fuelOf(car)].filter(Boolean).join(" · ") || "—"} />
        <Row label="Trade value" value={rand(sub?.tu_values_trade)} />
        <Row label="Retail value" value={rand(sub?.tu_values_retail)} />
        <Row label="Where" value={car.dealership_province || "—"} />
        {left ? <Row label="Leaves the live feed" value={left.replace(/ left$/, "")} /> : null}
      </Rows>
      <TextLink label="Details, reports and photos" onPress={() => onDetails(car)} testID="open-details" />
      {action}
      <Sheet open={confirm} onClose={() => setConfirm(false)} title={`Give cover of ${rand(d.val)}?`}
        actions={<>
          <Btn kind="primary" label="Confirm cover" onPress={give} disabled={!canGive} style={{ minWidth: 140 }} testID="confirm-cover" />
          <Btn label="Cancel" onPress={() => setConfirm(false)} style={{ minWidth: 140 }} />
        </>}>
        {open ? `${title}. The dealer sees your number and your name; other dealers never do. It stays open until the dealer records the outcome.`
          : <Callout tone="dim" lead="No longer in the live feed" testID="confirm-off-feed">{OFF_FEED}</Callout>}
      </Sheet>
    </Panel>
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
              {[["Trade value", d.sub.tu_values_trade], ["Retail value", d.sub.tu_values_retail]].map(([k, v]) => (
                <View key={k}><Text style={[TYPE.textSm, { color: C.sand }]}>{k}</Text><Text style={[TYPE.displaySm, { color: C.white }]}>{rand(v)}</Text></View>
              ))}
            </View>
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
  photo: { aspectRatio: 16 / 10, borderRadius: 10, overflow: "hidden", backgroundColor: C.slate, justifyContent: "flex-end" },
  round: { position: "absolute", top: "50%", marginTop: -18, width: 36, height: 36, borderRadius: 18, backgroundColor: C.overPhoto, alignItems: "center", justifyContent: "center" },
  count: { ...TYPE.textXs, margin: 10, alignSelf: "flex-start", color: C.white, backgroundColor: C.overPhoto, paddingVertical: 3, paddingHorizontal: 8, borderRadius: 999, overflow: "hidden" },
});
