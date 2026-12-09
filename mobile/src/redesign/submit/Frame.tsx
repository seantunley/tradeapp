/**
 * Submit's frame (app.js vSubmit, desktop.css `.wz`): the step rail, the live summary, the phone's step bars, the
 * desktop's Review & submit, and "Submitted for cover" (vSubmitted, `.landed`).
 */
import React from "react";
import { Image, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";

import { extrasText, panelsText, PHOTO_ORDER } from "@/src/features/submit/options";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import { body, heading, TYPE } from "../fonts";
import { km, rand } from "../format";
import { NavIcon } from "../NavIcon";
import { C, LAYOUT, radius, useDesk, useDeskGutter } from "../tokens";
import { Btn, Callout, Plate, Row, Rows } from "../ui";
import { blank, digits, monthYear, pillOf, SERVICE, stepsFor, type Step } from "./model";

const webOnly = (o: object) => (Platform.OS === "web" ? o : {});

/** `.wz-side`: Get cover, the steps (a dot, a tick once done, slate when current), Save draft and Reset. */
export function Rail({ step, go, back, onSave, onReset, saving }: {
  step: Step; go: (n: Step) => void; back: () => void; onSave: () => void; onReset: () => void; saving: boolean;
}) {
  const link = (label: string, onPress: () => void, opts: { on?: boolean; done?: boolean; back?: boolean; testID?: string }) => (
    <Pressable key={label} onPress={onPress} testID={opts.testID} accessibilityRole={opts.back ? "link" : "button"}
      {...webOnly(opts.on ? { "aria-current": "step" } : {})} accessibilityState={{ selected: !!opts.on }}
      style={({ hovered }: any) => [s.stepLink, { backgroundColor: opts.on ? C.slate : hovered ? C.wash : "transparent" }]}>
      <View style={s.dotBox}>
        {opts.back ? <NavIcon name="back" size={16} color={C.sand} />
          : opts.done ? <NavIcon name="check" size={16} color={C.sand} />
            : <View style={[s.dot, opts.on && { backgroundColor: C.white, borderColor: C.white }]} />}
      </View>
      <Text style={[heading(600), { fontSize: 16, lineHeight: 24, color: opts.on ? C.white : C.sand }]}>{label}</Text>
    </Pressable>
  );
  return (
    <View style={s.rail} role="navigation" accessibilityLabel="Submission steps">
      {link("Get cover", back, { back: true, testID: "rail-back" })}
      {stepsFor(true).map((label, i) => {
        const n = (i + 1) as Step;
        return link(label, () => go(n), { on: n === step, done: n < step, testID: `step-${n}` });
      })}
      <View style={{ marginTop: 24, gap: 8 }}>
        <Btn block label={saving ? "Saving…" : "Save draft"} onPress={onSave} disabled={saving} testID="save-draft" />
        <Btn kind="link" label="Reset" onPress={onReset} testID="reset" style={{ alignSelf: "center" }} />
      </View>
    </View>
  );
}

/** `.steps`: the phone's progress, one 4px bar per step, white up to the current one. Not read out (the title says it). */
export function Bars({ step }: { step: Step }) {
  return (
    <View style={s.bars} aria-hidden importantForAccessibility="no-hide-descendants">
      {stepsFor(false).map((label, i) => <View key={label} style={[s.bar, i < step && { backgroundColor: C.white }]} />)}
    </View>
  );
}

const photoOf = (vm: SubmitVehicleVM) => PHOTO_ORDER.map((p) => vm.photos[p.key]).find(Boolean) || null;

/** `.wz-sum`: the car so far, in its own ink block. */
export function Summary({ vm }: { vm: SubmitVehicleVM }) {
  const photo = photoOf(vm);
  const taken = PHOTO_ORDER.filter((p) => vm.photos[p.key]).length;
  const rows: [string, string][] = [
    ["Mileage", digits(vm.mileage) ? km(Number(digits(vm.mileage))) : "—"],
    ["Service", vm.unseen ? "Unseen" : SERVICE.find(([v]) => v === vm.serviceHistory)?.[2] ?? "—"],
    ["Overall", vm.unseen ? "Unseen" : vm.overallCondition ?? "—"],
    ["Extras", String(vm.extrasFitted.length + (vm.extrasOther.trim() ? 1 : 0))],
    ["Panels marked", vm.unseen ? "Unseen" : String(vm.markedPanels.length)],
    ["Photos", `${taken} / 6`],
    ["Recon est.", vm.reconTotal ? rand(vm.reconTotal) : "—"],
  ];
  return (
    <View style={s.summary} testID="submit-summary">
      {photo ? <View style={s.photo}><Image source={{ uri: photo }} style={StyleSheet.absoluteFill} resizeMode="cover" /></View> : null}
      <View style={{ gap: 2 }}>
        <Text style={[heading(600), { fontSize: 18, lineHeight: 21, color: C.white }]}>
          {[vm.yearRegistered, vm.make, vm.model, vm.derivative].filter(Boolean).join(" ") || "New vehicle"}
        </Text>
        <Text style={[TYPE.textSm, { color: C.sand, letterSpacing: blank(vm.vin) ? 1 : 0 }]}>{blank(vm.vin) || "VIN not entered"}</Text>
      </View>
      <Rows>{rows.map(([k, v]) => <Row key={k} label={k} value={v} />)}</Rows>
    </View>
  );
}

const yesNo = (b: boolean | null | undefined) => (b ? "Yes" : "No");
const plan = (v: string | null | undefined) => (v === "active" ? "Active" : v === "expired" ? "Expired" : "");

/** The desktop's last step (app.js reviewBody): every answer by step, each with Edit, then what happens next. */
export function Review({ vm, province, go, next }: { vm: SubmitVehicleVM; province: string | null; go: (n: Step) => void; next: string }) {
  const photos = PHOTO_ORDER.filter((p) => vm.photos[p.key]).length;
  const pill = (n: number | null) => pillOf(n) ?? "—";
  const lines = vm.reconItems.filter((r) => r.area || digits(r.amount));
  const sections: [Step, string, [string, string][]][] = [
    [1, "Vehicle", [
      ["Registration", vm.manualLicenseNumber], ["VIN", blank(vm.vin)],
      ["Vehicle", [vm.yearRegistered, vm.make, vm.model, vm.derivative].filter(Boolean).join(" ")], ["Colour", vm.colour ?? ""],
      ["Fuel · gearbox", [vm.fuelType, vm.transmission].filter(Boolean).join(" · ")],
      ["Mileage", digits(vm.mileage) ? km(Number(digits(vm.mileage))) : ""], ["Body type", vm.bodyType ?? ""], ["Province", province ?? ""],
      ["Seen", vm.unseen ? "Not seen: valued as if perfect, subject to view" : "Seen"],
      ["Extras fitted", extrasText({ extras_fitted: vm.extrasFitted, extras_other: vm.extrasOther.trim() })],
    ]],
    [2, "Service history & plans", vm.unseen ? [["Service history", "Not needed: unseen"]] : [
      ["Service history", SERVICE.find(([v]) => v === vm.serviceHistory)?.[1] ?? ""],
      ["Last service", [monthYear(vm.lastServiceDate), digits(vm.lastServiceMileage) ? km(Number(digits(vm.lastServiceMileage))) : ""].filter(Boolean).join(" · ")],
      ["Factory warranty", plan(vm.factoryWarrantyStatus)], ["Maintenance plan", plan(vm.maintenancePlanStatus)], ["Service plan", plan(vm.servicePlanStatus)],
    ]],
    [3, "Condition & photos", [
      ...(vm.unseen ? [] : [
        ["Overall", vm.overallCondition ?? ""],
        ["Cosmetic · interior", `${pill(vm.cosmeticRating)} · ${pill(vm.interiorRating)}`],
        ["Mechanical · general", `${pill(vm.mechanicalRating)} · ${pill(vm.historyRating)}`],
        ["Body panels", panelsText({ marked_panels: vm.markedPanels })],
        ["Paint work · accident", `${vm.paintEvidence ? `Yes${vm.paintQuality ? ` (${vm.paintQuality.toLowerCase()})` : ""}` : "No"} · ${yesNo(vm.accidentDamage)}`],
        ...(vm.accidentDamage ? [["Type of damage", vm.accidentTypes.join(", ")]] : []),
      ] as [string, string][]),
      ["Photos", `${photos} of 6`],
    ]],
    [4, "Recon", vm.unseen ? [["Recon estimate", "Not needed: unseen"]] : [
      ...lines.map((r) => [`${r.category ?? "Other"} · ${r.area || "—"}`, rand(Number(digits(r.amount)) || 0)] as [string, string]),
      ["Recon estimate", rand(vm.reconTotal)],
    ]],
  ];
  return (
    <View>
      <Text style={[TYPE.textMd, { color: C.sand }]}>Check everything before it goes out. Dealers see this exactly as it is here.</Text>
      <View style={s.rvGrid}>
        {sections.map(([n, title, rows]) => (
          <View key={title} style={s.rv} testID={`review-${n}`}>
            <View style={s.rvHead}>
              <Text accessibilityRole="header" style={[heading(600), { fontSize: 18, lineHeight: 21, color: C.white }]}>{title}</Text>
              <Btn kind="link" label="Edit" onPress={() => go(n)} accessibilityLabel={`Edit ${title}`} style={{ paddingVertical: 0 }} testID={`review-edit-${n}`} />
            </View>
            <Rows>
              {rows.map(([k, v]) => (
                <Row key={k}>
                  <Text style={[TYPE.textMd, { color: C.sand, flexShrink: 0 }]}>{k}</Text>
                  <Text style={[body(700), { fontSize: 16, lineHeight: 24, color: C.white, textAlign: "right", flexShrink: 1 }]}>{v || "—"}</Text>
                </Row>
              ))}
            </Rows>
          </View>
        ))}
      </View>
      <Next text={next} style={{ marginTop: 22 }} />
    </View>
  );
}

/** `.callout.dim` "What happens next": the TransUnion trade value line (#331) and the live feed rule (#454). */
export function Next({ text, style }: { text: string; style?: object }) {
  return (
    <Callout tone="dim" lead="What happens next" style={style} testID="tu-quote">
      <Text style={[TYPE.textSm, { color: C.sand, maxWidth: 620 }]}>
        {`${text} The car is in the live feed for 14 days, and covers stay open until you record the outcome. You'll be notified as covers land.`}
      </Text>
    </Callout>
  );
}

export type Sent = { model: string | null; plate: string; photo: string | null };
export const sentFrom = (vm: SubmitVehicleVM): Sent => ({ model: vm.model, plate: vm.manualLicenseNumber, photo: photoOf(vm) });

/** `.landed`: the car's photo under a scrim, its plate, "Submitted for cover" and the two ways on. */
export function Done({ sent, onBack, onAnother }: { sent: Sent; onBack: () => void; onAnother: () => void }) {
  const desk = useDesk();
  const dg = useDeskGutter(); // the 1600 column (tokens gutterFor)
  return (
    <View style={[s.landed, desk ? [s.landedDesk, { marginHorizontal: dg }] : s.landedPhone]} testID="submitted">
      {sent.photo ? <Image source={{ uri: sent.photo }} style={StyleSheet.absoluteFill} resizeMode="cover" /> : null}
      <LinearGradient colors={["rgba(10,10,10,0)", "rgba(10,10,10,0.72)", C.void]} locations={[0, 0.45, 1]} style={s.scrim} />
      <View style={[s.landedIn, desk ? { left: LAYOUT.gutterDesk, bottom: 40 } : { left: LAYOUT.gutter, right: LAYOUT.gutter, bottom: 28 }]} testID="submitted-in">
        {sent.plate ? <Plate text={sent.plate} /> : null}
        <Text accessibilityRole="header" style={[TYPE.displayMd, { color: C.white }]}>Submitted for cover</Text>
        <Text style={[TYPE.textLg, { color: C.paper, maxWidth: 560 }]}>
          {`Your ${sent.model || "car"} is valued at its TransUnion trade value and the network can now place covers. We'll notify you as covers land.`}
        </Text>
        <View style={{ flexDirection: "row", gap: 10, flexWrap: "wrap" }}>
          <Btn kind="primary" label="Back to Get cover" onPress={onBack} testID="done-back" />
          <Btn label="Submit another" onPress={onAnother} testID="done-another" />
        </View>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  rail: { width: 230, gap: 6 },
  stepLink: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 9, paddingHorizontal: 12, borderRadius: 10 },
  dotBox: { width: 18, height: 18, alignItems: "center", justifyContent: "center" },
  dot: { width: 8, height: 8, borderRadius: 4, borderWidth: 1.5, borderColor: C.fog },
  bars: { flexDirection: "row", gap: 6, marginTop: 14, marginBottom: 18 },
  bar: { flex: 1, height: 4, borderRadius: 2, backgroundColor: C.mist },
  summary: { width: 300, backgroundColor: C.ink, borderWidth: 1, borderColor: C.mist, borderRadius: radius.block, paddingVertical: 16, paddingHorizontal: 18, gap: 6, alignSelf: "flex-start" },
  photo: { height: 160, borderRadius: 12, overflow: "hidden", backgroundColor: C.slate, marginBottom: 8 },
  rvGrid: { flexDirection: "row", flexWrap: "wrap", columnGap: 40, rowGap: 8, marginTop: 12 },
  rv: { flexBasis: "40%", flexGrow: 1, minWidth: 0 },
  rvHead: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", borderTopWidth: 1, borderTopColor: C.mist, paddingTop: 14 },
  landed: { overflow: "hidden", backgroundColor: C.slate },
  landedDesk: { minHeight: 430, marginTop: LAYOUT.pageTop, marginHorizontal: LAYOUT.gutterDesk, borderRadius: radius.block },
  landedPhone: { flex: 1, minHeight: 560 },
  scrim: { position: "absolute", left: 0, right: 0, bottom: 0, height: "75%" },
  landedIn: { position: "absolute", gap: 12, maxWidth: 760, alignItems: "flex-start" },
});
