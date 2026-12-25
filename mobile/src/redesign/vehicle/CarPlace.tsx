/**
 * The car on screen in a market list (#1532), from the mockup the owner approved on 25 December 2026: a dashed row at the
 * place its mileage gives it, and a note above the listings that says the same. Neither shows a price for the car. The
 * dealership that owns the car reads "Your car"; a dealer giving cover on it reads "This car" (owner, same day).
 */
import React from "react";
import { Platform, StyleSheet, Text, View } from "react-native";
import { Image } from "expo-image";

import type { ListingsStyles } from "@/src/components/vehicle/LiveListingsResults";
import type { CarPlace } from "@/src/features/vehicle/carPlace";
import { body, heading } from "../fonts";
import { Ionicons } from "@expo/vector-icons";
import { C, useDesk } from "../tokens";
import { Btn } from "../ui";

/** The car as its page names it. `own`: it belongs to the reader's dealership. */
export type PlacedCar = { title: string; mileage: number | null; photo?: string | null; own: boolean };

const notAPrice = (own: boolean) => `This only shows the spot on the list. It isn’t a suggested selling price${own ? "" : " or cover"}.`;
const fit = (own: boolean) => `${own ? "Your" : "This"} car would fit in about here`;
const adverts = (n: number) => `${n} advert${n === 1 ? "" : "s"}`;

function sides({ adverts: n, below, above }: CarPlace): string {
  const level = n - below - above;
  if (above === n) return `all ${n} adverts are listed for more`;
  if (below === n) return `all ${n} adverts are listed for less`;
  if (level === n) return `all ${n} adverts have the same asking price, so there is no one place among them`;
  if (!level) return `${adverts(below)} listed for less, ${above} for more`;
  return `${below ? adverts(below) : "none"} listed for less, ${above || "none"} for more and ${level} level with this spot`;
}
const how = (p: CarPlace) =>
  p.rough === "few" ? `Only ${adverts(p.adverts)} to place it by, so take this as a rough guide.`
    : p.rough === "loose" ? "Prices on this list don’t follow mileage closely, so take this as a rough guide."
      : `Placed by its mileage among ${adverts(p.adverts)} for the same derivative and year, give or take ${p.give} place${p.give === 1 ? "" : "s"}.`;

/** Above the listings: where the car fits, or that there are too few adverts to say. `listed`: the adverts on the list. */
export function PlaceNote({ place, own, listed, onShow }: { place: CarPlace; own: boolean; listed: number; onShow?: () => void }) {
  const desk = useDesk();
  if (place.at == null) {
    const n = place.adverts, stated = listed > n ? " with a price and a mileage" : "";
    return (
      <View style={[s.note, s.none]} testID="car-place-none">
        <Text style={[s.lead, s.strong]}>{own ? "Your" : "This"} car isn’t placed on this list.</Text>
        <Text style={s.small}>
          {n ? `There ${n === 1 ? "is" : "are"} only ${adverts(n)} for the same derivative and year${stated}, too few to go by.`
            : "None of these adverts states both a price and a mileage to go by."}
        </Text>
      </View>
    );
  }
  return (
    <View style={[s.note, desk && s.noteDesk]} testID="car-place-note">
      <View style={desk && { flex: 1, minWidth: 0 }}>
        <Text style={s.lead}><Text style={s.strong}>Where {own ? "your" : "this"} car would fit in:</Text> {sides(place)}.</Text>
        <Text style={s.small}>{notAPrice(own)}</Text>
      </View>
      {onShow ? <Btn small block={!desk} icon="downArrow" label="Show on the list" onPress={onShow} testID="car-place-show" /> : null}
    </View>
  );
}

/** The car's own row, laid out as the adverts around it. */
export function PlaceRow({ place, car, specs, styles, wide, rowRef }: {
  place: CarPlace; car: PlacedCar; specs: string[]; styles: ListingsStyles; wide: boolean; rowRef?: React.Ref<View>;
}) {
  const said = sides(place);
  const photo = (
    <View style={[styles.photoWrap, s.photo]}>
      {car.photo ? <Image source={{ uri: car.photo }} style={styles.photo} contentFit="cover" transition={150} accessibilityLabel={car.title} />
        : <Ionicons name="car-outline" size={28} color={C.sky} />}
      <Text style={[styles.badge, { backgroundColor: C.sky }]}>{car.own ? "YOUR CAR" : "THIS CAR"}</Text>
    </View>
  );
  const words = (
    <View style={[styles.cardBody, wide && { flex: undefined }]}>
      <Text style={[s.fit, !wide && { fontSize: 18, lineHeight: 23 }]}>{fit(car.own)}</Text>
      <Text style={[styles.cardTitle, s.title]}>{car.title}</Text>
      <View style={styles.specRow}>{specs.map((t) => <Text key={t} style={styles.spec}>{t}</Text>)}</View>
    </View>
  );
  const why = (
    <View style={s.why}>
      <Text style={[s.small, { color: C.white }]}>{`${said[0].toUpperCase()}${said.slice(1)}. ${how(place)}`}</Text>
      <Text style={s.small}>{notAPrice(car.own)}</Text>
    </View>
  );
  return (
    <View ref={rowRef} style={[styles.card, s.row, !wide && { flexDirection: "column", gap: 0 }]} testID="car-place-row" role="group"
      accessibilityLabel={`${fit(car.own)}: ${car.title}`} {...(Platform.OS === "web" ? { tabIndex: -1 as const } : {})}>
      {wide ? <>{photo}<View style={{ flex: 1, minWidth: 0 }}>{words}{why}</View></>
        : <><View style={{ flexDirection: "row", gap: 12 }}>{photo}{words}</View>{why}</>}
    </View>
  );
}

const dashed = { borderWidth: 1.5, borderStyle: "dashed", borderColor: C.sky, backgroundColor: `${C.sky}14` } as const;
const s = StyleSheet.create({
  note: { ...dashed, borderRadius: 12, paddingVertical: 12, paddingHorizontal: 14, gap: 10 },
  noteDesk: { flexDirection: "row", alignItems: "center", gap: 14 },
  none: { borderColor: C.fog, backgroundColor: C.void, gap: 0 },
  lead: { ...body(400), fontSize: 14, lineHeight: 21, color: C.white },
  strong: body(700),
  small: { ...body(400), fontSize: 13, lineHeight: 19, color: C.sand },
  row: dashed,
  photo: { backgroundColor: `${C.sky}1C` },
  fit: { ...heading(600), fontSize: 19, lineHeight: 24, color: C.sky },
  title: { flex: undefined },
  why: { borderTopWidth: 1, borderTopColor: `${C.sky}44`, marginTop: 10, paddingTop: 10 },
});
