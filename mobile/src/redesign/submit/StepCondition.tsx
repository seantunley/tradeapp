/** Step 3 Condition & photos (#5a-3): Overall, the four areas, the six photos, paint work and accident damage. */
import React from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";

import { ACCIDENT_DAMAGE_OPTIONS, PAINT_QUALITY_OPTIONS, PHOTO_ORDER } from "@/src/features/submit/options";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import { body, heading } from "../fonts";
import { NavIcon } from "../NavIcon";
import { useTokens } from "../tokens";
import { Box, Grid, Pill, Pills } from "./controls";
import { AREAS, type Area, OVERALL, PILL_SCORE, PILLS, pillOf, PRESET, type Pill as PillName } from "./model";

/** Text the prototype leaves in its buttons' own font (the browser's Arial): the Overall descriptions and the "+". */
const ARIAL = Platform.OS === "web" ? { fontFamily: "Arial, sans-serif" } : body(400);

/** The design's photo names ("Driver's side"), keyed as the form stores them. */
const PHOTO_LABEL: Record<string, string> = {
  front_quarter: "Front quarter", front: "Front", driver_side: "Driver's side", passenger_side: "Passenger side", rear: "Rear", interior: "Interior",
};

export function StepCondition({ vm, cols }: { vm: SubmitVehicleVM; cols: number }) {
  const t = useTokens();
  const rating: Record<Area, [number | null, (n: number) => void]> = {
    cosmetic: [vm.cosmeticRating, vm.setCosmeticRating], interior: [vm.interiorRating, vm.setInteriorRating],
    mechanical: [vm.mechanicalRating, vm.setMechanicalRating], history: [vm.historyRating, vm.setHistoryRating],
  };
  const pickOverall = (word: string) => {
    vm.setOverallCondition(word);
    PRESET[word].forEach((p, i) => rating[AREAS[i][0]][1](PILL_SCORE[p]));
  };
  const taken = PHOTO_ORDER.filter((p) => vm.photos[p.key]).length;
  const yesNo = (v: boolean, set: (b: boolean) => void, id: string) => (
    <Pills options={["No", "Yes"]} value={v ? "Yes" : "No"} onChange={(x) => set(x === "Yes")} testID={id} />
  );
  return (
    <>
      {vm.unseen ? null : (
        <>
          <Box label="Overall condition">
            <Grid cols={cols === 1 ? 2 : 4} gap={8}>
              {OVERALL.map(([word, desc]) => {
                const on = vm.overallCondition === word;
                return (
                  <Pressable key={word} onPress={() => pickOverall(word)} testID={`overall-${word}`} accessibilityRole="button" accessibilityState={{ selected: on }}
                    style={[s.card, { borderColor: on ? t.text : t.divider, backgroundColor: on ? t.text : "transparent" }]}>
                    <Text style={[heading(600), { fontSize: 16, lineHeight: 19.2, color: on ? t.bg : t.text }]}>{word}</Text>
                    <Text style={[ARIAL, { fontSize: 12, lineHeight: 13.8, opacity: 0.75, color: on ? t.bg : t.text }]}>{desc}</Text>
                  </Pressable>
                );
              })}
            </Grid>
          </Box>
          <Grid cols={Math.min(cols, 2)} colGap={24}>
            {AREAS.map(([key, label]) => (
              <Box key={key} label={label}>
                <Pills options={PILLS} value={pillOf(rating[key][0])} onChange={(p) => rating[key][1](PILL_SCORE[p as PillName])} testID={`rate-${key}`} />
              </Box>
            ))}
          </Grid>
        </>
      )}
      <Box label={`Photos · ${taken} of 6 photos`}>
        <Grid cols={cols === 1 ? 3 : 6} gap={8}>
          {PHOTO_ORDER.map(({ key }) => {
            const on = !!vm.photos[key];
            return (
              <Pressable key={key} onPress={() => vm.pickPhoto(key)} testID={`photo-${key}`} accessibilityRole="button"
                style={[s.slot, { borderColor: on ? t.text : t.divider }]}>
                {on ? <NavIcon name="check" size={18} color={t.text} /> : <Text style={[ARIAL, { fontSize: 18, lineHeight: 20.7, color: t.text }]}>+</Text>}
                <Text numberOfLines={1} style={[body(600), { fontSize: 11, color: t.text }]}>{PHOTO_LABEL[key]}</Text>
              </Pressable>
            );
          })}
        </Grid>
      </Box>
      {vm.unseen ? null : (
        <>
          <Grid cols={cols}>
            <Box label="Evidence of paint work">{yesNo(vm.paintEvidence, vm.setPaintEvidence, "paint")}</Box>
            {vm.paintEvidence ? (
              <Box label="Paint repair quality">
                <Pills options={[...PAINT_QUALITY_OPTIONS]} value={vm.paintQuality} onChange={(q) => vm.setPaintQuality(q as any)} testID="paint-quality" />
              </Box>
            ) : null}
            <Box label="Previous accident damage">{yesNo(vm.accidentDamage, vm.setAccidentDamage, "accident")}</Box>
          </Grid>
          {vm.accidentDamage ? (
            <Box label="Type of damage">
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {ACCIDENT_DAMAGE_OPTIONS.map((d) => {
                  const on = vm.accidentTypes.includes(d);
                  return <Pill key={d} label={d} on={on} testID={`damage-${d}`}
                    onPress={() => vm.setAccidentTypes(on ? vm.accidentTypes.filter((x) => x !== d) : [...vm.accidentTypes, d])} />;
                })}
              </View>
            </Box>
          ) : null}
        </>
      )}
    </>
  );
}

const s = StyleSheet.create({
  card: { flexGrow: 1, padding: 12, borderWidth: 1, borderRadius: 10 },
  slot: { aspectRatio: 4 / 3, borderWidth: 1, borderStyle: "dashed", borderRadius: 8, alignItems: "center", justifyContent: "center", gap: 4, paddingHorizontal: 6 },
});
