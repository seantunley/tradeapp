/** Pieces the phone's Give cover list and car page share (#1673). */
import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View, type ViewStyle } from "react-native";
import { carName } from "@/src/utils/carName";
import { body, heading } from "../fonts";
import { km } from "../format";
import { NavIcon, type IconName } from "../NavIcon";
import { phone as p } from "../Phone";
import { bookmarkPress } from "../phoneMotion";
import { Sheet } from "../Sheet";
import { C, HOME } from "../tokens";
import { Btn } from "../ui";
import { yearOf, type GiveCar } from "./filters";
import type { Give } from "./useGiveCover";

const GOLD = HOME.actions.tu.icon[1];

export function Pager({ index, total, go, locked = false }: {
  index: number; total: number; go: (index: number) => void; locked?: boolean;
}) {
  const button = (delta: -1 | 1) => (
    <Btn kind="graphite" small label={delta < 0 ? "Previous" : "Next"} accessibilityLabel={delta < 0 ? "Previous car" : "Next car"}
      testID={delta < 0 ? "cover-prev" : "cover-next"} disabled={locked || index < 0 || index + delta < 0 || index + delta >= total}
      onPress={() => go(index + delta)} />
  );
  return (
    <View style={p.row} testID="car-pager">
      {button(-1)}
      <Text accessibilityLiveRegion="polite" style={[p.small, p.grow, { textAlign: "center" }]}>{`Car ${index + 1} of ${total}`}</Text>
      {button(1)}
    </View>
  );
}

/** Save for later, on the photo's top corner. */
export function Bookmark({ id, saved }: { id: string; saved: Give["savedCars"] }) {
  const on = saved.has(id);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={on ? "Remove from saved" : "Save car"}
      accessibilityState={{ selected: on }}
      testID={`save-${id}`}
      onPress={e => {
        void saved.toggle(id);
        bookmarkPress(e?.currentTarget);
      }}
      style={[p.icon, { position: "absolute", top: 4, right: 4 }]}
    >
      <View style={s.round}>
        <NavIcon name="bookmark" size={20} color={on ? C.green : C.white} fill={on ? C.green : "none"} />
      </View>
    </Pressable>
  );
}

export function VehicleActions({ skip, title, locked }: { skip: () => void; title: string; locked?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Pressable
        style={p.icon}
        accessibilityRole="button"
        accessibilityLabel="Vehicle actions"
        testID="vehicle-actions"
        disabled={locked}
        onPress={() => setOpen(true)}
      >
        <Text style={[p.label, { fontSize: 11, letterSpacing: 2 }]}>•••</Text>
      </Pressable>
      <Sheet
        open={open}
        title="Vehicle actions"
        onClose={() => setOpen(false)}
        testID="vehicle-menu"
        actions={
          <Btn
            kind="graphite"
            label="Skip car"
            testID="skip-car"
            disabled={locked}
            onPress={() => {
              setOpen(false);
              skip();
            }}
          />
        }
      >
        <Text style={p.label}>{title}</Text>
        <Text style={[p.small, { marginTop: 8 }]}>
          Move on without changing this car or its cover. You can come back to it.
        </Text>
      </Sheet>
    </>
  );
}

/** Year, make and model as the heading, the derivative under it. */
export function vehicleName(car: GiveCar) {
  const full = carName(yearOf(car), car.make_name, car.model_name, car.derivative_name);
  const main = carName(yearOf(car), car.make_name, car.model_name);
  const name = main && full.toLowerCase().startsWith(main.toLowerCase() + " ") ? main : full;
  return { name: name || car.reference || "Vehicle", derivative: full.slice(name.length).trim() };
}

/** A label on a photo. */
export function PhotoPill({ icon, text, color = C.white, style }: { icon: IconName; text: string; color?: string; style?: ViewStyle }) {
  return (
    <View style={[s.photoPill, style]}>
      <NavIcon name={icon} size={15} color={color} />
      <Text style={[s.photoText, { color }]}>{text}</Text>
    </View>
  );
}

export const TrustPill = ({ style }: { style?: ViewStyle }) => <PhotoPill icon="vinReports" text="Trust Report" color={GOLD} style={style} />;

/** Mileage, province and body type; on the car page also how many covers it has. `children`: the list's own tag. */
export function CarPills({ car, covers, children }: { car: GiveCar; covers?: number | null; children?: React.ReactNode }) {
  return (
    <View style={s.pills}>
      {car.mileage != null ? <Pill text={km(car.mileage)} /> : null}
      {car.dealership_province ? <Pill icon="pin" text={car.dealership_province} /> : null}
      {car.body_type ? <Pill text={car.body_type} /> : null}
      {covers != null ? <Pill text={`${covers} cover${covers === 1 ? "" : "s"}`} /> : null}
      {children}
    </View>
  );
}

export function Pill({ text, icon, gold }: { text: string; icon?: IconName; gold?: boolean }) {
  const color = gold ? GOLD : HOME.muted;
  return (
    <View style={[s.pill, gold && { backgroundColor: HOME.actions.tu.surface[0] }]}>
      {icon ? <NavIcon name={icon} size={14} color={color} /> : null}
      <Text style={[p.meta, { color, flexShrink: 1 }]}>{text}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  round: { width: 36, height: 36, borderRadius: 18, backgroundColor: "rgba(10,10,10,0.8)", alignItems: "center", justifyContent: "center" },
  photoPill: { minHeight: 30, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 11, borderRadius: 15, backgroundColor: "rgba(10,10,10,0.8)" },
  photoText: { ...body(600), fontSize: 13, lineHeight: 19 },
  pills: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 9 },
  pill: { minHeight: 28, maxWidth: "100%", flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 10, borderRadius: 14, backgroundColor: HOME.base },
});

/** The amounts in the list's card and above the car page's bar. */
export const amount = (fontSize: number, lineHeight: number) => ({ ...heading(fontSize > 24 ? 700 : 600), fontSize, lineHeight, color: C.white });
