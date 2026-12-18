/** Optional phone-only guide. Existing controls and photo quality gate remain authoritative. */
import React, { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import { INSPECTION_STAGES, nextRequiredPhoto, PHOTO_GUIDANCE } from "@/src/features/submit/guidedInspection";
import { C, radius } from "../tokens";
import { TYPE, body } from "../fonts";

export function GuidedInspection({ vm }: { vm: SubmitVehicleVM }) {
  const [stage, setStage] = useState<number | null>(null);
  const next = nextRequiredPhoto(vm.photos);
  const button = (label: string, action: () => void) => (
    <Pressable accessibilityRole="button" onPress={action} style={{ padding: 12, borderRadius: radius.field, borderWidth: 1, borderColor: C.sand }}>
      <Text style={[body(600), { color: C.white, textAlign: "center" }]}>{label}</Text>
    </Pressable>
  );
  return <View style={{ gap: 10, padding: 14, borderWidth: 1, borderColor: C.fog, borderRadius: radius.field }}>
    {stage === null ? button("Start guided inspection", () => setStage(0)) : <>
      <Text style={[body(600), { color: C.white }]}>Inspection · {stage + 1} of {INSPECTION_STAGES.length} · {INSPECTION_STAGES[stage].title}</Text>
      <Text style={[TYPE.textSm, { color: C.sand }]}>{INSPECTION_STAGES[stage].instruction}</Text>
      {stage === INSPECTION_STAGES.length - 1 && next ? <>
        <Text style={[TYPE.textSm, { color: C.sand }]}>{PHOTO_GUIDANCE[next.key]}</Text>
        {button("Take " + next.label + " photo", () => { void vm.pickPhoto(next.key, "camera"); })}
      </> : null}
      {stage === INSPECTION_STAGES.length - 1 && !next ? <Text style={[TYPE.textSm, { color: C.white }]}>All required photographs captured. Review your report before submitting.</Text> : null}
      <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
        {stage > 0 ? button("Back", () => setStage(stage - 1)) : null}
        {stage < INSPECTION_STAGES.length - 1 ? button("Next section", () => setStage(stage + 1)) : null}
        {button("Close guide", () => setStage(null))}
      </View>
    </>}
  </View>;
}
