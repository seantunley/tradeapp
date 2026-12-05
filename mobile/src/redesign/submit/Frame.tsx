/** Submit's frame (#5a): the step rail, the live summary, the phone's step strip and "Submitted for cover" (#5a-5). */
import React from "react";
import { Image, Platform, Pressable, StyleSheet, Text, View } from "react-native";

import { PHOTO_ORDER } from "@/src/features/submit/options";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import { body, heading, mono } from "../fonts";
import { km, rand } from "../format";
import { Hatch } from "../Hatch";
import { NavIcon } from "../NavIcon";
import { useTokens } from "../tokens";
import { Btn, Label } from "../ui";
import { blank, digits, SERVICE, STEPS, type Step } from "./model";

function StepNumber({ n, step, size = 26 }: { n: number; step: Step; size?: number }) {
  const t = useTokens();
  const on = n === step, done = n < step;
  return (
    <View style={[s.num, { width: size, height: size, borderRadius: size / 2, backgroundColor: on ? t.accent : done ? t.text : "transparent",
      borderColor: on ? t.accent : done ? t.text : t.divider }]}>
      {/* Barlow has no ✓: the prototype's falls back to system-ui. */}
      <Text style={[heading(600), { fontSize: 13, color: on || done ? t.bg : t.muted }, done && Platform.OS === "web" ? { fontFamily: "system-ui" } : null]}>
        {done ? "✓" : String(n)}
      </Text>
    </View>
  );
}

export function Rail({ step, go, back, onSave, onReset, saving }: {
  step: Step; go: (n: Step) => void; back: () => void; onSave: () => void; onReset: () => void; saving: boolean;
}) {
  const t = useTokens();
  return (
    <View style={[s.rail, { borderRightColor: t.divider }]}>
      <Text onPress={back} style={[body(400), s.link, { color: t.accentLink }]}>← Get cover</Text>
      <Label style={{ letterSpacing: 1.32, marginBottom: 6 }}>Submit vehicle</Label>
      {STEPS.map((label, i) => {
        const n = (i + 1) as Step;
        return (
          <Pressable key={label} onPress={() => go(n)} testID={`step-${n}`} accessibilityRole="button" accessibilityState={{ selected: n === step }}
            style={[s.step, { backgroundColor: n === step ? t.selected : "transparent" }]}>
            <StepNumber n={n} step={step} />
            <Text style={[heading(600), { fontSize: 15, color: n <= step ? t.text : t.muted }]}>{label}</Text>
          </Pressable>
        );
      })}
      <View style={{ marginTop: "auto", gap: 6 }}>
        <Btn label={saving ? "Saving…" : "Save draft"} onPress={onSave} disabled={saving} testID="save-draft" />
        <Btn kind="ghost" label="Reset" onPress={onReset} testID="reset" style={{ alignSelf: "center" }} />
      </View>
    </View>
  );
}

/** The phone's step strip: four numbers, the current one in the accent. */
export function Strip({ step, go }: { step: Step; go: (n: Step) => void }) {
  return (
    <View style={{ flexDirection: "row", gap: 8 }}>
      {STEPS.map((label, i) => (
        <Pressable key={label} onPress={() => go((i + 1) as Step)} testID={`step-${i + 1}`} accessibilityRole="button" accessibilityLabel={label}>
          <StepNumber n={i + 1} step={step} size={30} />
        </Pressable>
      ))}
    </View>
  );
}

export function Summary({ vm }: { vm: SubmitVehicleVM }) {
  const t = useTokens();
  const photo = PHOTO_ORDER.map((p) => vm.photos[p.key]).find(Boolean);
  const taken = PHOTO_ORDER.filter((p) => vm.photos[p.key]).length;
  const rows: [string, string][] = [
    ["Mileage", digits(vm.mileage) ? km(Number(digits(vm.mileage))) : "—"],
    ["Service", vm.unseen ? "Unseen" : SERVICE.find(([v]) => v === vm.serviceHistory)?.[2] ?? "—"],
    ["Overall", vm.unseen ? "Unseen" : vm.overallCondition ?? "—"],
    ["Photos", `${taken} / 6`],
    ["Recon est.", rand(vm.reconTotal)],
  ];
  return (
    <View style={[s.summary, { borderLeftColor: t.divider }]}>
      <View style={[s.photo, { borderColor: t.divider }]}>{photo ? <Image source={{ uri: photo }} style={StyleSheet.absoluteFill} /> : <Hatch />}</View>
      <Text style={[heading(600), { fontSize: 18, lineHeight: 20.7, color: t.text }]}>
        {[vm.yearRegistered, vm.make, vm.model, vm.derivative].filter(Boolean).join(" ") || "Your vehicle"}
      </Text>
      <Text style={[mono, { fontSize: 12, fontWeight: "500", color: t.muted }]}>{blank(vm.vin) || "VIN to come"}</Text>
      <View>
        {rows.map(([k, v]) => (
          <View key={k} style={[s.row, { borderBottomColor: t.divider }]}>
            <Text style={[body(400), { fontSize: 13, color: t.muted }]}>{k}</Text>
            <Text style={[body(600), { fontSize: 13, color: t.text, textAlign: "right" }]}>{v}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

export function Done({ model, onBack, onAnother }: { model: string | null; onBack: () => void; onAnother: () => void }) {
  const t = useTokens();
  return (
    <View style={s.done}>
      <View style={[s.tick, { backgroundColor: t.accent }]}><NavIcon name="check" size={30} color={t.onAccent} /></View>
      <Text style={[heading(600), { fontSize: 44, lineHeight: 48.4, letterSpacing: -0.66, textAlign: "center", color: t.text }]}>Submitted for cover</Text>
      <Text style={[body(400), { fontSize: 15, lineHeight: 23.25, maxWidth: 480, textAlign: "center", color: t.text70 }]}>
        {`Your ${model || "car"} is valued at its TransUnion trade value and the network can now place covers. We'll notify you as covers land.`}
      </Text>
      <View style={{ flexDirection: "row", gap: 10, flexWrap: "wrap", justifyContent: "center" }}>
        <Btn kind="primary" label="Back to Get cover" onPress={onBack} style={s.doneBtn} testID="done-back" />
        <Btn label="Submit another" onPress={onAnother} style={s.doneBtn} testID="done-another" />
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  rail: { width: 240, borderRightWidth: 1, paddingVertical: 28, paddingHorizontal: 18, gap: 6 },
  link: { fontSize: 13, lineHeight: 20.15, textDecorationLine: "underline", marginBottom: 10, alignSelf: "flex-start" },
  step: { flexDirection: "row", alignItems: "center", gap: 10, padding: 10, borderRadius: 8 },
  num: { borderWidth: 1, alignItems: "center", justifyContent: "center" },
  summary: { width: 260, borderLeftWidth: 1, paddingVertical: 28, paddingHorizontal: 20, gap: 12 },
  photo: { aspectRatio: 4 / 3, borderRadius: 8, borderWidth: 1, overflow: "hidden" },
  row: { flexDirection: "row", justifyContent: "space-between", gap: 10, paddingVertical: 8, borderBottomWidth: 1 },
  done: { flex: 1, minHeight: 700, alignItems: "center", justifyContent: "center", gap: 14, padding: 40 },
  tick: { width: 64, height: 64, borderRadius: 32, alignItems: "center", justifyContent: "center" },
  doneBtn: { paddingVertical: 12, paddingHorizontal: 20 },
});
