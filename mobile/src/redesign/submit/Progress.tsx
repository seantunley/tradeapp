/** Submit's progress on a computer (#1545): the six steps as one bar. Each part fills with what its step still needs, and
 * opens that step. A tick means the step is complete, not only passed. */
import React, { useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";

import { PHOTO_ORDER } from "@/src/features/submit/options";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import { vehicleErrors } from "@/src/features/submit/vehicleErrors";
import { body } from "../fonts";
import { NavIcon } from "../NavIcon";
import { C } from "../tokens";
import { type FormStep, stepsFor, type Step } from "./model";

const webOnly = (o: object) => (Platform.OS === "web" ? o : {});
/** The vehicle step's fields that always need an answer; the others are checked only when filled in. */
const NEEDED = ["year_registered", "year_of_production", "make", "model", "derivative", "fuel_type", "transmission", "mileage", "body"] as const;

export type Progress = { part: number; done: boolean; note?: string };

/** A step that can't be passed yet never looks full: some answers are only needed because of others (a colour without a VIN,
 *  the repair quality of paintwork), and a photo may still be being checked. */
const NOT_YET = 0.9;

/** Whether the dealer has opened Recon and left it, which its progress needs and the step number can't say: any step can be
 *  opened from any other. `restart` begins another car at a step. */
export function useReconVisit(step: Step): [visited: boolean, restart: (at?: Step) => void] {
  const [at, setAt] = useState(step);
  const [visited, setVisited] = useState(false);
  if (at !== step) {
    if (at === 3) setVisited(true);
    setAt(step);
  }
  return [visited || (at === 3 && step !== 3), (next = 1) => { setAt(next); setVisited(false); }];
}

/** `reconVisited`: Recon has nothing it must be given, so it is complete once the dealer has been there. */
export function stepProgress(vm: SubmitVehicleVM, step: Step, reconVisited: boolean): Progress {
  const { part, done, note } = answered(vm, step, reconVisited);
  return { part: done ? 1 : Math.min(part, NOT_YET), done, ...(note ? { note } : {}) };
}

function answered(vm: SubmitVehicleVM, step: Step, reconVisited: boolean): Progress {
  if (step === 6) return { part: 0, done: false };
  if (vm.unseen && step > 2) return { part: 1, done: true, note: "Not needed" };
  const fine = !vm.validateStep(step as FormStep);
  if (step === 1) {
    const errors = vehicleErrors(vm);
    return { part: NEEDED.filter((key) => !errors[key]).length / NEEDED.length, done: fine };
  }
  if (step === 2) {
    const taken = PHOTO_ORDER.filter((p) => vm.photos[p.key]).length;
    return { part: taken / PHOTO_ORDER.length, done: fine, note: `${taken} of ${PHOTO_ORDER.length}` };
  }
  if (step === 3) {
    const marked = vm.markedPanels?.length ?? 0;
    const done = fine && reconVisited;
    return { part: marked ? 0.5 : 0, done, note: marked ? `${marked} marked` : undefined };
  }
  if (step === 4) return { part: vm.serviceHistory ? 1 : 0, done: fine };
  const answers = [vm.overallCondition, vm.cosmeticRating, vm.interiorRating, vm.mechanicalRating, vm.historyRating];
  return { part: answers.filter(Boolean).length / answers.length, done: fine && !!vm.overallCondition };
}

export function ProgressSteps({ vm, step, reconVisited, go }: { vm: SubmitVehicleVM; step: Step; reconVisited: boolean; go: (n: Step) => void }) {
  // Panels marked are there because Recon was opened, as in a draft resumed on a later step.
  const visited = reconVisited || (step !== 3 && !!vm.markedPanels?.length);
  return (
    <View style={s.steps} role="navigation" accessibilityLabel="Valuation steps">
      {stepsFor(true).map((label, index) => {
        const n = (index + 1) as Step;
        const current = n === step;
        const { part, done, note } = stepProgress(vm, n, visited);
        return (
          <Pressable key={label} onPress={() => go(n)} testID={`step-${n}`} role="button"
            accessibilityLabel={[label, note, done ? "complete" : null].filter(Boolean).join(", ")}
            {...webOnly(current ? { "aria-current": "step" } : {})} style={s.step}>
            {({ hovered }: { hovered?: boolean }) => (
              <>
                <View style={[s.track, (current || hovered) && { backgroundColor: C.fog }]}>
                  <View testID={`step-fill-${n}`} style={[s.fill, { width: `${Math.round(part * 100)}%` }]} />
                </View>
                <View style={s.label}>
                  <Text style={[s.text, (current || hovered) && { color: C.white }, current && body(700)]}>{note && !(vm.unseen && n > 2) ? `${label} · ${note}` : label}</Text>
                  {done ? <NavIcon name="check" size={13} color={C.green} /> : null}
                </View>
              </>
            )}
          </Pressable>
        );
      })}
    </View>
  );
}

const s = StyleSheet.create({
  steps: { flexDirection: "row", gap: 6 },
  step: { flex: 1, minWidth: 0, minHeight: 44, gap: 6, paddingTop: 4 },
  track: { height: 6, borderRadius: 3, backgroundColor: C.mist, overflow: "hidden" },
  fill: { height: 6, borderRadius: 3, backgroundColor: C.green },
  label: { flexDirection: "row", alignItems: "center", gap: 5 },
  text: { ...body(600), fontSize: 13, lineHeight: 18, color: C.sand, flexShrink: 1 },
});
