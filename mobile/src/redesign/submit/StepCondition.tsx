/** Step 5 Condition: Overall, the four areas, paint work and accident damage. Damaged parts and their costs are in Recon. */
import React from "react";
import { Text, View } from "react-native";

import { useDialog } from "@/src/components/feedback/dialog";
import { ACCIDENT_DAMAGE_OPTIONS, PAINT_QUALITY_OPTIONS } from "@/src/features/submit/options";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import { TYPE } from "../fonts";
import { C } from "../tokens";
import { Btn } from "../ui";
import { Box, Grid, Pill, PillRow, Pills, RatingBlocks } from "./controls";
import { AREAS, type Area, OVERALL, PILL_SCORE, PILLS, pillOf, PRESET, type Pill as PillName } from "./model";
import { UnseenNote } from "./StepService";

export function StepCondition({ vm, cols }: { vm: SubmitVehicleVM; cols: number }) {
  const rating: Record<Area, [number | null, (n: number) => void]> = {
    cosmetic: [vm.cosmeticRating, vm.setCosmeticRating], interior: [vm.interiorRating, vm.setInteriorRating],
    mechanical: [vm.mechanicalRating, vm.setMechanicalRating], history: [vm.historyRating, vm.setHistoryRating],
  };
  // Only a value suggested here is safe to replace. A saved score (even one matching a preset)
  // may have been the dealer's deliberate choice. Do not infer authorship from the score alone.
  const suggestions = React.useRef<Partial<Record<Area, number>>>({});
  const pageDialog = useDialog();
  const pickOverall = (word: string, reset = false) => {
    vm.setOverallCondition(word);
    PRESET[word].forEach((p, i) => {
      const key = AREAS[i][0];
      const [current, set] = rating[key];
      if (!reset && current != null && current !== suggestions.current[key]) return;
      suggestions.current[key] = PILL_SCORE[p];
      set(PILL_SCORE[p]);
    });
  };
  const resetRatings = async () => {
    const word = vm.overallCondition;
    if (!word || !PRESET[word]) return;
    if (await pageDialog.confirm({ title: "Reset all ratings?", message: `Replace all four ratings with the suggestions for ${word}?`,
      confirmLabel: "Reset ratings", destructive: true })) pickOverall(word, true);
  };
  if (vm.unseen) return <UnseenNote what="a condition rating" />;
  const yesNo = (label: string, v: boolean, set: (b: boolean) => void, id: string) => (
    <Box label={label}><Pills label={label} options={["No", "Yes"]} value={v ? "Yes" : "No"} onChange={(x) => set(x === "Yes")} testID={id} /></Box>
  );
  const two = cols === 1 ? 1 : 2;
  return (
    <View style={{ gap: 16 }}>
      <Box label="Overall condition *">
        <RatingBlocks label="Overall condition" options={OVERALL.map(([word]) => word)}
          value={vm.overallCondition} onChange={pickOverall} testID="overall" />
        <Text style={[TYPE.textSm, { color: C.sand }]}>
          {OVERALL.find(([w]) => w === vm.overallCondition)?.[1] ?? "Choose the one that fits best."} Overall suggests ratings below. Your changes and saved ratings stay in place.
        </Text>
      </Box>
      <Grid cols={two}>
        {AREAS.map(([key, label]) => (
          <Box key={key} label={label}>
            <RatingBlocks label={label} options={PILLS} value={pillOf(rating[key][0])} onChange={(p) => {
              delete suggestions.current[key];
              rating[key][1](PILL_SCORE[p as PillName]);
            }} testID={`rate-${key}`} />
          </Box>
        ))}
      </Grid>
      {vm.overallCondition && PRESET[vm.overallCondition] ? (
        <Btn kind="link" label="Reset all ratings" testID="reset-ratings" onPress={resetRatings}
          style={{ alignSelf: "flex-start", minHeight: 44 }} />
      ) : null}
      <Grid cols={two}>
        <View style={{ gap: 12 }} testID="paint-question-group">
          {yesNo("Evidence of paint work", vm.paintEvidence, vm.setPaintEvidence, "paint")}
          {vm.paintEvidence ? (
            <Box label="Paint repair quality">
              <Pills label="Paint repair quality" options={[...PAINT_QUALITY_OPTIONS]} value={vm.paintQuality} onChange={(q) => vm.setPaintQuality(q as any)} testID="paint-quality" />
            </Box>
          ) : null}
        </View>
        <View style={{ gap: 12 }} testID="accident-question-group">
          {yesNo("Previous accident damage", vm.accidentDamage, vm.setAccidentDamage, "accident")}
          {vm.accidentDamage ? (
            <Box label="Type of damage">
              <PillRow label="Type of damage">
                {ACCIDENT_DAMAGE_OPTIONS.map((d) => {
                  const on = vm.accidentTypes.includes(d);
                  return <Pill key={d} label={d} on={on} testID={`damage-${d}`}
                    onPress={() => vm.setAccidentTypes(on ? vm.accidentTypes.filter((x) => x !== d) : [...vm.accidentTypes, d])} />;
                })}
              </PillRow>
            </Box>
          ) : null}
        </View>
      </Grid>
    </View>
  );
}
