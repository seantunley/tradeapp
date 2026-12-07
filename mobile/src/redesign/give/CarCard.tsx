/** A car waiting for cover: the desktop grid card (#6a) and the phone row (#6b). */
import React from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";

import { rand } from "../format";
import { body, heading } from "../fonts";
import { Hatch } from "../Hatch";
import { useTokens } from "../tokens";
import { conditionLabel } from "../vehicle/model";
import { BAND_LABELS, bandOf, fuelOf, kmText, timeLeft, transOf, yearOf, type GiveCar } from "./filters";

const title = (c: GiveCar) => [yearOf(c), c.make_name, c.model_name].filter(Boolean).join(" ");

function Photo({ c, children, label }: { c: GiveCar; children?: React.ReactNode; label?: boolean }) {
  const t = useTokens();
  return (
    <>
      {c.thumbnail ? <Image source={{ uri: c.thumbnail }} style={StyleSheet.absoluteFill} resizeMode="cover" /> : <Hatch />}
      {!c.thumbnail && label ? (
        <Text style={[body(600), s.photoLabel, { color: t.mode === "dark" ? "rgba(244,244,242,0.55)" : "rgba(12,12,12,0.55)" }]}>
          {`Photo · ${c.colour || ""}`}
        </Text>
      ) : null}
      {children}
    </>
  );
}

export function CarCard({ c, isNew, now, onPress }: { c: GiveCar; isNew: boolean; now: number; onPress: () => void }) {
  const t = useTokens();
  const band = bandOf(c);
  const cond = conditionLabel(c);
  const pill = { borderColor: t.divider };
  return (
    <Pressable onPress={onPress} testID={`car-${c.id}`}
      style={({ hovered }: any) => [s.card, { borderColor: hovered ? t.text : t.divider }]}>
      <View style={s.photo}>
        <Photo c={c} label>
          {isNew ? <View style={[s.badge, { left: 10, backgroundColor: t.accent }]}><Text style={[body(700), s.newText, { color: t.onAccent }]}>New</Text></View> : null}
          <View style={[s.badge, { right: 10, backgroundColor: t.bg, borderWidth: 1, borderColor: t.divider }]}>
            <Text style={[body(600), { fontSize: 11, color: t.text }]}>{timeLeft(c, now)}</Text>
          </View>
          {c.my_cover ? (
            <View style={[s.badge, { top: undefined, bottom: 10, left: 10, backgroundColor: t.text }]}>
              <Text style={[body(600), { fontSize: 11, color: t.bg }]}>
                {c.my_cover.status === "declined" // the owner declined it: another price while it takes covers (#442, #454)
                  ? `Declined ${rand(c.my_cover.price_zar)}${c.can_place_cover === false ? "" : " · give another price"}`
                  : `Your cover ${rand(c.my_cover.price_zar)}`}
              </Text>
            </View>
          ) : null}
        </Photo>
      </View>
      <View style={s.info}>
        <View>
          <Text style={[heading(600), { fontSize: 18, lineHeight: 19.8, color: t.text }]}>{title(c)}</Text>
          <Text numberOfLines={1} style={[body(400), s.l13, { color: t.mode === "dark" ? "rgba(244,244,242,0.62)" : "rgba(12,12,12,0.62)" }]}>{c.derivative_name}</Text>
        </View>
        <View style={s.kmRow}>
          <Text style={[heading(600), { fontSize: 15, color: t.text, fontVariant: ["tabular-nums"] }]}>{kmText(c)}</Text>
          <View style={[s.pill, pill, { flexDirection: "row", alignItems: "center", gap: 5 }]}>
            <View style={[s.dot, { backgroundColor: t.mileage[band] }]} />
            <Text style={[body(400), s.l12, { color: t.text }]}>{BAND_LABELS[band]}</Text>
          </View>
          {cond ? (
            <View style={[s.pill, { marginLeft: "auto", paddingHorizontal: 9, borderColor: t.accent, backgroundColor: t.selected }]}>
              <Text style={[body(600), s.l12, { color: t.text }]}>{cond}</Text>
            </View>
          ) : null}
        </View>
        <View style={s.pills}>
          {[transOf(c), fuelOf(c)].filter(Boolean).map((x) => (
            <View key={x} style={[s.pill, pill]}><Text style={[body(400), s.l12, { color: t.text }]}>{x}</Text></View>
          ))}
          {c.dealership_province ? (
            <Text style={[body(400), s.l12, { paddingHorizontal: 8, paddingVertical: 2, color: t.mode === "dark" ? "rgba(244,244,242,0.62)" : "rgba(12,12,12,0.62)" }]}>{c.dealership_province}</Text>
          ) : null}
        </View>
      </View>
    </Pressable>
  );
}

export function CarRow({ c, isNew, onPress }: { c: GiveCar; isNew: boolean; onPress: () => void }) {
  const t = useTokens();
  const band = bandOf(c);
  const muted = t.mode === "dark" ? "rgba(244,244,242,0.62)" : "rgba(12,12,12,0.62)";
  return (
    <Pressable onPress={onPress} testID={`car-${c.id}`} style={[s.row, { borderColor: t.divider }]}>
      <View style={s.rowPhoto}>
        <Photo c={c}>
          {isNew ? <View style={[s.badge, { top: 6, left: 6, paddingHorizontal: 7, paddingVertical: 2, backgroundColor: t.accent }]}>
            <Text style={[body(700), { fontSize: 10, textTransform: "uppercase", color: t.onAccent }]}>New</Text></View> : null}
        </Photo>
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
        <Text style={[heading(600), { fontSize: 16, lineHeight: 17.6, color: t.text }]}>{title(c)}</Text>
        <Text numberOfLines={1} style={[body(400), s.l12, { color: muted }]}>{c.derivative_name}</Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <View style={[s.dot, { backgroundColor: t.mileage[band] }]} />
          <Text style={[body(400), s.l12, { color: t.text }]}>{`${kmText(c)} · ${BAND_LABELS[band]}`}</Text>
        </View>
        <Text style={[body(400), s.l12, { color: t.text }]}>{[transOf(c), fuelOf(c)].filter(Boolean).join(" · ")}</Text>
        <Text style={[body(400), s.l12, { color: t.text }]}>
          <Text style={{ color: t.muted }}>Condition</Text> <Text style={body(700)}>{conditionLabel(c) || "—"}</Text>
          {c.dealership_province ? <Text style={{ color: t.muted }}>{` · ${c.dealership_province}`}</Text> : null}
        </Text>
      </View>
    </Pressable>
  );
}

const s = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: 10, overflow: "hidden" },
  photo: { aspectRatio: 4 / 3, alignItems: "center", justifyContent: "center" },
  photoLabel: { fontSize: 10, letterSpacing: 1, textTransform: "uppercase" },
  badge: { position: "absolute", top: 10, paddingVertical: 3, paddingHorizontal: 8, borderRadius: 999 },
  newText: { fontSize: 11, letterSpacing: 0.66, textTransform: "uppercase" },
  info: { paddingTop: 12, paddingHorizontal: 14, paddingBottom: 14, gap: 6 },
  l12: { fontSize: 12, lineHeight: 18.6 },
  l13: { fontSize: 13, lineHeight: 20.15 },
  kmRow: { flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0 },
  pill: { paddingVertical: 2, paddingHorizontal: 8, borderRadius: 999, borderWidth: 1 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  pills: { flexDirection: "row", gap: 6, flexWrap: "wrap" },
  row: { flexDirection: "row", gap: 12, padding: 8, borderWidth: 1, borderRadius: 10 },
  rowPhoto: { width: 112, height: 84, borderRadius: 6, overflow: "hidden" },
});
