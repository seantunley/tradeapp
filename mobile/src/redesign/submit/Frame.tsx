/**
 * Submit's frame (app.js vSubmit, desktop.css `.wz`): the step rail, the live summary, the phone's step bars, the
 * desktop's Review & submit, and "Submitted for cover" (vSubmitted, `.landed`).
 */
import React, { useState } from "react";
import { Image, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";

import { panelCosts, panelsText, PHOTO_ORDER } from "@/src/features/submit/options";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import { typedVin, vinUnknown } from "@/src/utils/vin";
import { FEED_DAYS, feedDaysOf, MAX_FEED_DAYS } from "../carStatus";
import { useFeatures } from "@/src/utils/features";
import { body, heading, TYPE } from "../fonts";
import { dayMonthYear, km, rand } from "../format";
import { NavIcon } from "../NavIcon";
import { PhoneMark } from "../PhoneMark";
import { phoneMotion } from "../phoneMotion";
import { PageHead } from "../Page";
import { C, LAYOUT, radius, useDesk, CONTROL } from "../tokens";
import { Btn, Callout, Field, Label, Labelled, Panel, Plate, Row, Rows, Seg } from "../ui";
import { blank, digits, monthYear, pillOf, SERVICE, stepsFor, type Step } from "./model";

const webOnly = (o: object) => (Platform.OS === "web" ? o : {});

export function WizardSteps({ step, go, labels = stepsFor(true) }: { step: Step; go: (n: Step) => void; labels?: readonly string[] }) {
  return (
    <View style={s.steps} role="navigation" accessibilityLabel="Valuation steps">
      {labels.map((label, index) => {
        const next = (index + 1) as Step;
        const current = next === step;
        return (
          <Pressable key={label} onPress={() => go(next)} testID={`step-${next}`} role="button"
            {...webOnly(current ? { "aria-current": "step" } : {})}
            style={({ hovered }: { hovered?: boolean }) => [s.stepLink, hovered && s.stepHover, current && s.stepCurrent]}>
            {next < step ? <NavIcon name="check" size={14} color={C.green} /> : null}
            <Text style={[s.stepLabel, current && s.stepLabelCurrent]}>{label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** `.steps`: the phone's progress, one 4px bar per step, white up to the current one. Not read out (the title says it). */
export function Bars({ step, mint = false, labels = stepsFor(false) }: { step: Step; mint?: boolean; labels?: readonly string[] }) {
  return (
    <View style={s.bars} aria-hidden importantForAccessibility="no-hide-descendants">
      {labels.map((label, i) => <View key={label} style={[s.bar, i < step && { backgroundColor: mint ? "#8BF4BE" : C.white }, mint && { height: 6, borderRadius: 3 }]} />)}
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
    ["Photos", `${taken} / 6`],
    ["Panels marked", vm.unseen ? "Unseen" : String(vm.markedPanels.length)],
    ["Recon est.", vm.reconTotal ? rand(vm.reconTotal) : "—"],
    ["Service", vm.unseen ? "Unseen" : SERVICE.find(([v]) => v === vm.serviceHistory)?.[2] ?? "—"],
    ["Overall", vm.unseen ? "Unseen" : vm.overallCondition ?? "—"],
  ];
  return (
    <View style={s.summary} testID="submit-summary">
      <Text accessibilityRole="header" style={[TYPE.displaySm, { color: C.white }]}>Valuation summary</Text>
      {photo ? <View style={s.photo}><Image source={{ uri: photo }} style={StyleSheet.absoluteFill} resizeMode="cover" /></View> : null}
      <View style={{ gap: 2 }}>
        <Text style={[heading(600), { fontSize: 18, lineHeight: 21, color: C.white }]}>
          {carTitle(vm) || "New vehicle"}
        </Text>
        <Text style={[TYPE.textSm, { color: C.sand, letterSpacing: blank(vm.vin) ? 1 : 0 }]}>{blank(vm.vin) || "VIN not entered"}</Text>
      </View>
      <Rows>{rows.map(([k, v]) => <Row key={k} label={k} value={v} />)}</Rows>
    </View>
  );
}

const yesNo = (b: boolean | null | undefined) => (b ? "Yes" : "No");
const plan = (v: string | null | undefined) => (v === "active" ? "Active" : v === "expired" ? "Expired" : "");

/** On the phone, condition and the days open for covers are already visible on the same screen. */
export function PhoneReview({ vm, edit }: { vm: SubmitVehicleVM; edit: (n: Step) => void }) {
  const plate = vm.manualLicenseNumber?.trim().toUpperCase() || vm.licenseDiskInfo?.licenseNumber || vm.licenseDiskInfo?.licenceNo;
  const vehicle = carTitle(vm);
  const count = PHOTO_ORDER.filter(({ key }) => vm.photos[key]).length;
  const sections: [Step, string, string[]][] = [
    [1, "Vehicle", [
      vehicle || "Vehicle details incomplete",
      [plate || "Registration missing", digits(vm.mileage) ? km(Number(digits(vm.mileage))) : "Mileage missing"].join(" · "),
      vinUnknown(vm.vin) ? "VIN not entered" : `VIN ${typedVin(vm.vin)}`,
    ]],
    [2, "Photos", [`${count} of ${PHOTO_ORDER.length} photos`]],
  ];
  if (!vm.unseen) {
    const marked = vm.markedPanels?.length ?? 0;
    sections.push(
      [3, "Recon", [`${marked} ${marked === 1 ? "part" : "parts"} marked · ${vm.reconTotal ? rand(vm.reconTotal) : "No costs"}`]],
      [4, "Service history", [SERVICE.find(([key]) => key === vm.serviceHistory)?.[1] ?? "Not selected"]],
    );
  }
  return (
    <View style={{ marginTop: 24 }} testID="phone-review">
      <Text accessibilityRole="header" style={[heading(600), { fontSize: 22, color: C.white }]}>Check before submitting</Text>
      {sections.map(([n, title, lines]) => (
        <View key={n} style={{ borderBottomWidth: 1, borderColor: C.mist, paddingBottom: 10 }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <Text style={[body(700), { fontSize: 16, color: C.white }]}>{title}</Text>
            <Btn kind="link" label="Edit" accessibilityLabel={`Edit ${title}`} testID={`review-edit-${n}`}
              onPress={() => edit(n)} style={{ minHeight: 44, minWidth: 44, justifyContent: "flex-end" }} />
          </View>
          {lines.map((line, i) => <Text key={i} style={[TYPE.textSm, { color: C.sand }]}>{line}</Text>)}
        </View>
      ))}
    </View>
  );
}

/** The desktop's last step (app.js reviewBody): every answer by step, each with Edit, then what happens next. */
export function Review({ vm, province, go, next }: { vm: SubmitVehicleVM; province: string | null; go: (n: Step) => void; next: string }) {
  const photos = PHOTO_ORDER.filter((p) => vm.photos[p.key]).length;
  const pill = (n: number | null) => pillOf(n) ?? "—";
  const lines = vm.reconItems.filter((r) => r.area || digits(r.amount));
  const sections: [Step, string, [string, string][]][] = [
    [1, "Vehicle", [
      ["Registration", vm.manualLicenseNumber], ["VIN", blank(vm.vin)],
      ["Vehicle", carTitle(vm)], ["Colour", vm.colour ?? ""],
      ["Fuel · gearbox", [vm.fuelType, vm.transmission].filter(Boolean).join(" · ")],
      ["Mileage", digits(vm.mileage) ? km(Number(digits(vm.mileage))) : ""], ["Body type", vm.bodyType ?? ""], ["Province", province ?? ""],
      ["Inspected", vm.unseen ? "Not yet" : "Yes"],
    ]],
    [2, "Photos", [["Photos", `${photos} of 6`]]],
    [3, "Recon", vm.unseen ? [["Recon estimate", "Not needed: unseen"]] : [
      ["Damage and repairs", panelsText({ marked_panels: vm.markedPanels })],
      ...panelCosts(vm.markedPanels).map(item => [item.name, rand(item.amount)] as [string, string]),
      ...lines.map((r) => [`${r.category ?? "Other"} · ${r.area || "—"}`, rand(Number(digits(r.amount)) || 0)] as [string, string]),
      ["Recon estimate", rand(vm.reconTotal)],
    ]],
    [4, "Service history & plans", vm.unseen ? [["Service history", "Not needed: unseen"]] : [
      ["Service history", SERVICE.find(([v]) => v === vm.serviceHistory)?.[1] ?? ""],
      ["Last service", [monthYear(vm.lastServiceDate), digits(vm.lastServiceMileage) ? km(Number(digits(vm.lastServiceMileage))) : ""].filter(Boolean).join(" · ")],
      ["Factory warranty", plan(vm.factoryWarrantyStatus)], ["Maintenance plan", plan(vm.maintenancePlanStatus)], ["Service plan", plan(vm.servicePlanStatus)],
    ]],
    [5, "Condition", vm.unseen ? [["Overall", "Not needed: unseen"]] : [
      ["Overall", vm.overallCondition ?? ""],
      ["Cosmetic · interior", `${pill(vm.cosmeticRating)} · ${pill(vm.interiorRating)}`],
      ["Mechanical · general", `${pill(vm.mechanicalRating)} · ${pill(vm.historyRating)}`],
      ["Paint work · accident", `${vm.paintEvidence ? `Yes${vm.paintQuality ? ` (${vm.paintQuality.toLowerCase()})` : ""}` : "No"} · ${yesNo(vm.accidentDamage)}`],
      ...(vm.accidentDamage ? [["Type of damage", vm.accidentTypes.join(", ")] as [string, string]] : []),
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
      <FeedAndNext vm={vm} text={next} />
    </View>
  );
}

const DAYS = [7, FEED_DAYS, 21].map(String);
export const FEED_DAYS_UNCONFIRMED = "We couldn't confirm the days open for covers. Check them below and submit again.";
export const FEED_DAYS_ERROR = `Enter how many days the car is open for covers, from 1 to ${MAX_FEED_DAYS}.`;

/** How long the car stays in the live feed (#1063): 7, 14 or 21 days, or another number the dealer types. */
export function FeedDays({ vm }: { vm: SubmitVehicleVM }) {
  const [now] = useState(() => Date.now());
  const [other, setOther] = useState(!DAYS.includes(vm.feedDays));
  const days = feedDaysOf(vm.feedDays);
  const pick = (value: string, typed = false) => { setOther(typed); vm.setFeedDays(value); vm.setError(null); };
  return (
    <View style={{ gap: 8, marginTop: 22 }}>
      <Label>How long should the car be open for covers?</Label>
      <View role="group" accessibilityLabel="Days open for covers">
        <Seg options={[...DAYS.map(d => ({ key: d, label: `${d} days` })), { key: "other", label: "Other" }]}
          value={other ? "other" : vm.feedDays} onChange={d => { if (d !== "other") pick(d); else if (!other) pick("", true); }}
          testID="feed-days" />
      </View>
      {other ? (
        <Labelled label={`Number of days, 1 to ${MAX_FEED_DAYS}`} error={vm.feedDays && !days ? FEED_DAYS_ERROR : undefined} style={{ maxWidth: 260 }}>
          <Field value={vm.feedDays} onChangeText={t => pick(digits(t), true)} keyboardType="number-pad" inputMode="numeric" maxLength={2} testID="feed-days-input" />
        </Labelled>
      ) : null}
      {days ? <Text style={[TYPE.textSm, { color: C.sand }]} testID="feed-days-until">
        {`Open for covers until ${dayMonthYear(new Date(now + days * 86_400_000).toISOString())}.`}
      </Text> : null}
    </View>
  );
}

/** The days choice and "What happens next". A server that doesn't keep a car's own days gives every car 14, so there
 *  the choice isn't shown and the text says 14, whatever a draft holds (#1063). */
export function FeedAndNext({ vm, text }: { vm: SubmitVehicleVM; text: string }) {
  const choice = useFeatures().feedDays;
  return (
    <>
      {choice ? <FeedDays vm={vm} /> : null}
      <Next text={text} days={choice ? feedDaysOf(vm.feedDays) : FEED_DAYS} style={{ marginTop: 22 }} />
    </>
  );
}

/** `.callout.dim` "What happens next": the TransUnion trade value line (#331) and the live feed rule (#454). */
export function Next({ text, days, style }: { text: string; days: number | null; style?: object }) {
  return (
    <Callout tone="dim" lead="What happens next" style={style} testID="tu-quote">
      <Text style={[TYPE.textSm, { color: C.sand, maxWidth: 620 }]}>
        {`${text} The car is open for covers for ${days ? `${days} ${days === 1 ? "day" : "days"}` : "the days you choose"}, and covers stay open until you record the outcome. You'll be notified as covers land.`}
      </Text>
    </Callout>
  );
}

export type Sent = { title: string; plate: string; photo: string | null; edited: boolean };
export const carTitle = (vm: SubmitVehicleVM) => [vm.yearRegistered, vm.make, vm.model, vm.derivative].filter(Boolean).join(" ");
export const sentFrom = (vm: SubmitVehicleVM): Sent => ({ title: carTitle(vm), plate: vm.manualLicenseNumber, photo: photoOf(vm), edited: !!vm.resubmitFromId });

/** `.landed`: the car's photo under a scrim, its plate, "Submitted for cover" and the two ways on. */
export function Done({ sent, reference, onBack, onAnother }: { sent: Sent; reference?: string | null; onBack: () => void; onAnother: () => void }) {
  const desk = useDesk();
  const title = sent.edited ? "Changes saved" : "Submitted for cover";
  const text = sent.edited ? "The car is open for covers again with its new details. You can track incoming covers in My Valuations."
    : "Your vehicle has been submitted for cover. You can track incoming covers in My Valuations.";
  const another = sent.edited ? "Get cover for another car" : "Submit another";
  if (desk) {
    return (
      <View style={s.receipt} testID="submitted">
        <PageHead title={title} sub={[reference, sent.plate].filter(Boolean).join(" · ") || undefined} />
        <Panel title={sent.title || "Your vehicle"} style={{ maxWidth: 760 }}>
          {sent.photo ? <View style={s.receiptPhoto}><Image source={{ uri: sent.photo }} style={StyleSheet.absoluteFill} resizeMode="cover" /></View> : null}
          <Text style={[TYPE.textMd, { color: C.paper }]}>{text}</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <Btn kind="primary" label="Open valuation" onPress={onBack} testID="done-back" />
            <Btn label={another} onPress={onAnother} testID="done-another" />
          </View>
        </Panel>
      </View>
    );
  }
  return (
    <View style={[s.landed, s.landedPhone]} testID="submitted">
      {sent.photo ? <Image source={{ uri: sent.photo }} style={StyleSheet.absoluteFill} resizeMode="cover" /> : null}
      <LinearGradient colors={["rgba(10,10,10,0)", "rgba(10,10,10,0.72)", C.void]} locations={[0, 0.45, 1]} style={s.scrim} />
      <View style={[s.landedIn, { left: LAYOUT.gutter, right: LAYOUT.gutter, bottom: 28 }]}>
        {phoneMotion() ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <PhoneMark kind="sent" size={46} />
            {sent.plate ? <Plate text={sent.plate} /> : null}
          </View>
        ) : sent.plate ? <Plate text={sent.plate} /> : null}
        <Text accessibilityRole="header" style={[TYPE.displayMd, { color: C.white }]}>{title}</Text>
        <Text style={[TYPE.textLg, { color: C.paper, maxWidth: 560 }]}>{text}</Text>
        <View style={{ flexDirection: "row", gap: 10, flexWrap: "wrap" }}>
          <Btn kind="primary" label="Open valuation" onPress={onBack} testID="done-back" />
          <Btn label={another} onPress={onAnother} testID="done-another" />
        </View>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  steps: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  stepLink: { flexDirection: "row", alignItems: "center", gap: 7, paddingVertical: 7, paddingHorizontal: 11,
    borderRadius: CONTROL.radius, borderWidth: 1, borderColor: CONTROL.edge, backgroundColor: CONTROL.surface },
  stepHover: { borderColor: C.fog },
  stepCurrent: { backgroundColor: CONTROL.selected, borderColor: CONTROL.selected },
  stepLabel: { ...body(600), fontSize: 13, lineHeight: 18, color: C.paper },
  stepLabelCurrent: { color: CONTROL.selectedText },
  bars: { flexDirection: "row", gap: 6, marginTop: 14, marginBottom: 18 },
  bar: { flex: 1, height: 4, borderRadius: 2, backgroundColor: C.mist },
  summary: { width: 300, backgroundColor: C.ink, borderWidth: 1, borderColor: C.mist, borderRadius: radius.block, paddingVertical: 16, paddingHorizontal: 18, gap: 6, alignSelf: "flex-start" },
  photo: { height: 160, borderRadius: 12, overflow: "hidden", backgroundColor: C.slate, marginBottom: 8 },
  rvGrid: { flexDirection: "row", flexWrap: "wrap", columnGap: 40, rowGap: 8, marginTop: 12 },
  rv: { flexBasis: "40%", flexGrow: 1, minWidth: 0 },
  rvHead: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", borderTopWidth: 1, borderTopColor: C.mist, paddingTop: 14 },
  landed: { overflow: "hidden", backgroundColor: C.slate },
  receipt: { gap: 16 },
  receiptPhoto: { height: 245, borderRadius: radius.nav, overflow: "hidden", backgroundColor: C.slate },
  landedPhone: { flex: 1, minHeight: 560 },
  scrim: { position: "absolute", left: 0, right: 0, bottom: 0, height: "75%" },
  landedIn: { position: "absolute", gap: 12, maxWidth: 760, alignItems: "flex-start" },
});
