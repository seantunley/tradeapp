/** Mileage for the car's age (#1101): five bands, green through yellow to red, with a marker where this car sits and the
 *  typical range for its age. Uses the Give cover bands (give/filters), so both pages agree; no extra reads. */
import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { body } from "../fonts";
import { C } from "../tokens";
import { km } from "../format";
import { BAND_LABELS, mileageScale } from "../give/filters";
import { D, ds } from "./desktopStyles";

export const MILEAGE_COLORS = [C.green, "#B8E07A", "#F5D76E", C.amber, C.red] as const;

const group = (n: number) => Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ");

export function MileageForAge({ sub, now }: { sub: any; now: number }) {
  const year = sub?.year_registered ?? sub?.year_of_production ?? sub?.year ?? null;
  const mileage = typeof sub?.mileage === "number" ? sub.mileage : null;
  const date = new Date(now);
  const scale = mileageScale({ year_registered: year, mileage } as any, date);
  const age = year != null ? Math.max(0.5, date.getFullYear() + date.getMonth() / 12 - Number(year)) : null;
  const color = scale ? MILEAGE_COLORS[scale.band] : D.muted;
  return <View style={s.wrap} testID="cover-mileage">
    <View style={s.head}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={s.eyebrow}>Mileage for its age</Text>
        <View style={s.valueRow}>
          <Text style={s.value} testID="cover-mileage-value">{mileage != null ? group(mileage) : "—"}</Text>
          {mileage != null ? <Text style={s.unit}>km</Text> : null}
        </View>
        {scale && age ? <Text style={ds.small}>{`on a ${year} model · ${group(mileage! / age)} km a year`}</Text> : null}
      </View>
      {scale ? <Text style={[s.band, { backgroundColor: color }]} testID="cover-mileage-band">{BAND_LABELS[scale.band]}</Text> : null}
    </View>
    {scale && age ? <>
      <View style={s.rail} aria-hidden>
        <View style={s.segments}>
          {MILEAGE_COLORS.map((c, i) => <View key={c} style={[s.segment, i === 0 && s.first, i === 4 && s.last,
            { backgroundColor: c, opacity: i === scale.band ? 1 : 0.35 }]} />)}
        </View>
        <View style={[s.marker, { left: `${Math.max(1, Math.min(99, scale.position * 100))}%` }]} />
      </View>
      <View style={s.legend}>
        {BAND_LABELS.map((l, i) => <Text key={l} style={[s.legendText, i === scale.band && { color, ...body(700) }]}>{l}</Text>)}
      </View>
      <Text style={[ds.small, { marginTop: 6 }]}>{`Typical for a ${age.toFixed(1)}-year-old car: ${km(15000 * age)} – ${km(20000 * age)}`}</Text>
    </> : <Text style={ds.small}>{mileage == null ? "Mileage unavailable" : "Model year unavailable"}</Text>}
  </View>;
}

const s = StyleSheet.create({
  wrap: { paddingVertical: 10, borderBottomWidth: 1, borderColor: D.border },
  head: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  eyebrow: { ...body(700), fontSize: 11, lineHeight: 14, letterSpacing: 0.9, textTransform: "uppercase", color: D.muted },
  valueRow: { flexDirection: "row", alignItems: "baseline", gap: 5 },
  value: { ...body(700), fontSize: 29, lineHeight: 35, color: D.text, fontVariant: ["tabular-nums"] },
  unit: { ...body(), fontSize: 15, color: D.muted },
  band: { ...body(700), fontSize: 12, lineHeight: 16, color: C.void, paddingHorizontal: 10, paddingVertical: 3, borderRadius: 999, overflow: "hidden" },
  rail: { marginTop: 12, justifyContent: "center" },
  segments: { flexDirection: "row", gap: 2 },
  segment: { flex: 1, height: 12 },
  first: { borderTopLeftRadius: 6, borderBottomLeftRadius: 6 },
  last: { borderTopRightRadius: 6, borderBottomRightRadius: 6 },
  marker: { position: "absolute", width: 22, height: 22, marginLeft: -11, borderRadius: 11, borderWidth: 3, borderColor: C.white, backgroundColor: D.panel },
  legend: { flexDirection: "row", gap: 2, marginTop: 6 },
  legendText: { ...body(), flex: 1, textAlign: "center", fontSize: 11, lineHeight: 14, color: D.muted },
});
