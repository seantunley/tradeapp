/** Shared desktop rows for Give cover and Get cover. Both tables retain DTable keyboard navigation. */
import React from "react";
import { Image, StyleSheet, Text, View } from "react-native";
import { carNameParts, modelLabel } from "@/src/utils/carName";
import { parseTime, sastDay, sastParts } from "@/src/utils/sast";
import { body, tabular } from "./fonts";
import { dayMonthTime, km } from "./format";
import { Hatch } from "./Hatch";
import { NavIcon } from "./NavIcon";
import { C, radius } from "./tokens";
import type { VehicleListIdentity } from "./VehicleListName";

type Vehicle = VehicleListIdentity & { mileage?: number | null; reference?: string | null };

export function CoverVehicle({ car, photo, compact, children }: {
  car: Vehicle; photo?: string | null; compact: boolean; children?: React.ReactNode;
}) {
  const year = car.year ?? car.year_registered ?? car.year_of_production;
  const { yearAndMake, modelAndDerivative } = carNameParts(undefined, car.make_name, car.model_name, car.derivative_name);
  const model = modelLabel(car.model_name, car.derivative_name, car.make_name);
  const split = model && (modelAndDerivative.toUpperCase() + " ").startsWith(model.toUpperCase() + " ");
  const title = [yearAndMake, split ? model : ""].filter(Boolean).join(" ");
  const detail = [year, split ? modelAndDerivative.slice(model.length).trim() : modelAndDerivative].filter(Boolean).join(" · ");
  const reference = [title ? car.reference : null, car.mileage != null ? km(car.mileage) : null].filter(Boolean).join(" · ");
  return (
    <View style={s.identity}>
      <View style={[s.photo, compact && s.small]} testID="vehicle-row-photo">
        {photo ? <Image source={{ uri: photo }} style={StyleSheet.absoluteFill} resizeMode="cover" aria-hidden /> : <Hatch />}
      </View>
      <View style={s.name} testID="vehicle-list-name">
        <Text style={s.title} numberOfLines={2}>{title || car.reference || "Vehicle"}</Text>
        {detail ? <Text style={s.secondary} numberOfLines={2}>{detail}</Text> : null}
        {reference ? <Text style={s.secondary}>{reference}</Text> : null}
        {children}
      </View>
    </View>
  );
}

export function localClock(value: unknown) {
  const date = parseTime(value);
  if (!date) return "";
  const { hours, minutes } = sastParts(date);
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")} SAST`;
}

/** "09:48 SAST" today, "9 Dec · 09:48 SAST" on any other day: a car stays listed for days. */
export const activityTime = (value: string, now: number) =>
  sastDay(value) === sastDay(now) ? localClock(value) : `${dayMonthTime(value)} SAST`;

export function CoverDeadline({ until, now, ended, clock }: { until?: string | null; now: number; ended?: boolean; clock?: boolean }) {
  const end = parseTime(until);
  if (!end || ended || end.getTime() <= now) return <Text style={s.secondary}>{ended || end ? "Feed ended" : "—"}</Text>;
  const minutes = Math.ceil((end.getTime() - now) / 60000);
  const hours = Math.floor(minutes / 60);
  const text = hours >= 24 ? `${Math.floor(hours / 24)}d ${hours % 24}h` : hours ? `${hours}h ${minutes % 60}m` : `${minutes}m`;
  const color = minutes < 60 ? C.amber : C.white;
  return (
    <View style={s.stack}>
      <View style={s.line}>
        <NavIcon name="clock" color={color} size={14} />
        <Text style={[s.strong, { color }]}>{text} left</Text>
      </View>
      {clock ? <Text style={s.secondary}>{localClock(end)}</Text> : null}
    </View>
  );
}

export function OpenLabel({ expanded }: { expanded?: boolean }) {
  return <View style={s.open}><Text style={s.strong}>{expanded ? "Close" : "Open"}</Text></View>;
}

export const coverList = StyleSheet.create({
  page: { paddingHorizontal: 16, paddingTop: 16, gap: 16 },
  stack: { gap: 4 },
  line: { flexDirection: "row", alignItems: "center", gap: 5 },
  strong: { ...body(600), fontSize: 13, lineHeight: 18, color: C.white },
  secondary: { ...body(400), fontSize: 12, lineHeight: 17, color: C.paper },
  amount: { ...body(600), ...tabular, fontSize: 15, lineHeight: 21, color: C.white, textAlign: "right" },
  identity: { flexDirection: "row", gap: 10, alignItems: "center", alignSelf: "stretch", minHeight: 72 },
  name: { flex: 1, minWidth: 0, gap: 2 },
  title: { ...body(700), fontSize: 14, lineHeight: 20, color: C.white },
  photo: { width: 100, height: 64, borderRadius: 6, overflow: "hidden", backgroundColor: C.slate },
  small: { width: 68, height: 48 },
  open: { alignSelf: "stretch", minHeight: 36, alignItems: "center", justifyContent: "center", borderRadius: radius.nav, backgroundColor: C.slate, borderWidth: 1, borderColor: C.fog },
});
const s = coverList;
