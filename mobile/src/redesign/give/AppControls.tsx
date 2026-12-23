import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { carValues, valueLabel } from "@/src/features/vehicle/tuAnswer";
import { carName } from "@/src/utils/carName";
import { km, rand } from "../format";
import { valueTip } from "../keyTerms";
import { bookmarkPress } from "../phoneMotion";
import { NavIcon } from "../NavIcon";
import { Figures, phone as p } from "../Phone";
import { Sheet } from "../Sheet";
import { C, HOME } from "../tokens";
import { Btn } from "../ui";
import { yearOf, type GiveCar } from "./filters";
import type { Give } from "./useGiveCover";

export const PAGER_HEIGHT = 44;
export const DETAIL_PHOTO_HEIGHT = 190;

export function Pager({
  index,
  total,
  go,
  locked = false,
  refresh,
}: {
  index: number;
  total: number;
  go: (index: number) => void;
  locked?: boolean;
  refresh?: () => void;
}) {
  function button(delta: number) {
    const prev = delta < 0;
    const disabled = locked || index < 0 || index + delta < 0 || index + delta >= total;
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={prev ? "Previous car" : "Next car"}
        testID={prev ? "cover-prev" : "cover-next"}
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={() => go(index + delta)}
        style={{ minHeight: PAGER_HEIGHT, justifyContent: "center" }}
      >
        {({ pressed }) => (
          <View style={[s.move, { opacity: disabled ? 0.44 : pressed ? 0.7 : 1 }]}>
            {prev ? <NavIcon name="back" size={14} color={C.sky} /> : null}
            <Text style={p.meta}>{prev ? "Previous" : "Next"}</Text>
            {prev ? null : <NavIcon name="chevron" size={14} color={C.sky} />}
          </View>
        )}
      </Pressable>
    );
  }
  return (
    <View style={[p.row, { justifyContent: "space-between", gap: 4 }]} testID="car-pager">
      {button(-1)}
      <View style={[p.row, { flexShrink: 1, gap: 0 }]}>
        <Text
          accessibilityLiveRegion="polite"
          style={[p.small, { flexShrink: 1, textAlign: "center" }]}
        >{`Car ${index + 1} of ${total}`}</Text>
        {refresh ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Refresh now" testID="give-refresh"
            onPress={refresh} style={p.icon}>
            <NavIcon name="refresh" size={18} color={C.sky} />
          </Pressable>
        ) : null}
      </View>
      {button(1)}
    </View>
  );
}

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
      style={[p.icon, { backgroundColor: C.veil, borderRadius: 22 }]}
    >
      <NavIcon name={on ? "check" : "bookmark"} size={21} color={on ? C.green : C.white} />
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
        <View style={s.menu}>
          <Text style={[p.label, { letterSpacing: 2 }]}>•••</Text>
        </View>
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

// Two title lines and the mileage row. Longer names and larger type can still grow.
export const FEED_IDENTITY_HEIGHT = 2 * p.name.lineHeight + 3 + p.meta.lineHeight;

export function IdentityHeading({ car, actions, feed }: { car: GiveCar; actions?: React.ReactNode; feed?: boolean }) {
  const full = carName(yearOf(car), car.make_name, car.model_name, car.derivative_name);
  const main = carName(yearOf(car), car.make_name, car.model_name);
  const base = main && full.toLowerCase().startsWith(main.toLowerCase() + " ") ? main : full;
  const rest = full.slice(base.length).trim();
  return (
    <View style={[p.row, { alignItems: "flex-start" }]}>
      <View style={[p.grow, { gap: 3 }, feed && { minHeight: FEED_IDENTITY_HEIGHT }]}>
        <Text accessibilityRole="header" style={p.name}>
          {base || car.reference || "Vehicle"}
        </Text>
        {rest ? <Text style={p.small}>{rest}</Text> : null}
        <Text style={[p.meta, feed && { marginTop: "auto" }]}>
          {[km(car.mileage), car.dealership_province, car.body_type].filter(Boolean).join(" · ")}
        </Text>
      </View>
      {actions}
    </View>
  );
}

// Reserve the deadline's touch target even before the authorised detail is available.
export function DetailIdentity({ car, children }: { car: GiveCar; children?: React.ReactNode }) {
  return <>
    <View style={[p.row, { minHeight: p.icon.height }]}>
      <Text style={[p.meta, p.grow]}>{car.reference}</Text>
      {children}
    </View>
    <IdentityHeading car={car} />
  </>;
}

export function TradeFigures({ car, count = false }: { car: GiveCar; count?: boolean }) {
  const v = carValues(car);
  const items: [string, string][] = [
    [v.trade != null && !v.estimate ? "TransUnion trade" : valueLabel("trade", v.estimate), rand(v.trade)],
    [valueLabel("retail", v.estimate), rand(v.retail)],
  ];
  if (count) items.push(["Covers", String(car.open_cover_count ?? "—")]);
  // Three figures across a phone leave no room for an ⓘ (the labels broke mid-word): the feed card shows none, and the
  // car's Details explain Trade and Retail with the same two figures (#726).
  const tips = count ? undefined : { [items[0][0]]: valueTip("trade", v.estimate, v.answered), [items[1][0]]: valueTip("retail", v.estimate, v.answered) };
  return <Figures items={items} tips={tips} />;
}

const s = StyleSheet.create({
  move: {
    minWidth: 78,
    minHeight: 32,
    paddingHorizontal: 8,
    backgroundColor: HOME.panel,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: HOME.edge,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 3,
  },
  menu: {
    width: 34,
    height: 34,
    backgroundColor: HOME.base,
    borderRadius: 17,
    alignItems: "center",
    justifyContent: "center",
  },
});
