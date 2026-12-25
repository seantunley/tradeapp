/** Mileage for the car's age (#1101): five bands, green through yellow to red, with a marker where this car sits and the
 *  typical range for its age. Uses the Give cover bands (give/filters), so both pages agree; no extra reads. `brief`, for the
 *  Give cover page, leaves out the km a year and the typical range (#1530). */
import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { body } from "../fonts";
import { C } from "../tokens";
import { km } from "../format";
import { BAND_LABELS, mileageScale } from "../give/filters";
import { D, ds } from "./desktopStyles";

export const MILEAGE_COLORS = [C.green, D.lime, "#F5D76E", C.amber, C.red] as const;

const group = (n: number) => Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ");

export function MileageForAge({ sub, now, brief }: { sub: any; now: number; brief?: boolean }) {
  const year = sub?.year_registered ?? sub?.year_of_production ?? sub?.year ?? null;
  const mileage = typeof sub?.mileage === "number" ? sub.mileage : null;
  const date = new Date(now);
  const scale = mileageScale({ ...sub, year_registered: year, mileage }, date);
  const age = year != null ? Math.max(0.5, date.getFullYear() + date.getMonth() / 12 - Number(year)) : null;
  const color = scale ? MILEAGE_COLORS[scale.band] : D.muted;
  return <View style={s.wrap} testID="cover-mileage">
    <View style={s.head}>
      <Text style={ds.label}>{brief ? "Mileage" : "Mileage for its age"}</Text>
      <Text style={s.value} testID="cover-mileage-value">{mileage != null ? `${group(mileage)} km` : "—"}</Text>
      {scale && age && !brief ? <Text style={ds.small}>{`on a ${year} model · ${group(mileage! / age)} km a year`}</Text> : null}
      {scale ? <Text style={[s.band, { backgroundColor: color }]} testID="cover-mileage-band">
        {BAND_LABELS[scale.band] + (brief ? " for its age" : "")}
      </Text> : null}
    </View>
    {scale && age ? <>
      <View style={s.rail} aria-hidden>
        <View style={s.segments}>
          {MILEAGE_COLORS.map((c, i) => <View key={c} style={[s.segment, { backgroundColor: c, opacity: i === scale.band ? 1 : 0.34 }]} />)}
        </View>
        <View style={[s.marker, { left: `${Math.max(1, Math.min(99, scale.position * 100))}%` }]} />
      </View>
      <View style={s.legend}>
        {BAND_LABELS.map((l, i) => <Text key={l} style={[s.legendText, i === scale.band && { color, ...body(700) }]}>{l}</Text>)}
      </View>
      {brief ? null : <Text style={[ds.small, { marginTop: 6 }]}>{`Typical for a ${age.toFixed(1)}-year-old car: ${km(15000 * age)} – ${km(20000 * age)}`}</Text>}
    </> : <Text style={ds.small}>{mileage == null ? "Mileage unavailable" : "Model year unavailable"}</Text>}
  </View>;
}

const s = StyleSheet.create({
  wrap: { paddingTop: 11, borderTopWidth: 1, borderColor: D.border },
  head: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  value: { ...body(700), fontSize: 17, lineHeight: 23, color: D.text },
  band: { ...body(700), marginLeft: "auto", fontSize: 12, lineHeight: 16, color: "#1C2A08", paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, overflow: "hidden" },
  rail: { marginTop: 10, justifyContent: "center" },
  segments: { flexDirection: "row", gap: 2, borderRadius: 5, overflow: "hidden" },
  segment: { flex: 1, height: 9 },
  marker: { position: "absolute", width: 18, height: 18, marginLeft: -9, borderRadius: 9, borderWidth: 3, borderColor: C.white, backgroundColor: D.panel },
  legend: { flexDirection: "row", gap: 2, marginTop: 6 },
  legendText: { ...body(), flex: 1, textAlign: "center", fontSize: 11.5, lineHeight: 16, color: D.muted },
});
