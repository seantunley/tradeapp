/**
 * Submit stepper, desktop 5a (`240 | 1fr | 260`: steps rail, the step, live summary) and phone 5b (one step at a
 * time with a sticky Back / Continue), docs/design/README.md. The steps reuse today's submit sections (their `part`
 * props split them along the README's steps), so the form state, validation, drafts and submit call are unchanged.
 * Step 4 carries the fee checkbox inline; Submit stays disabled until it is ticked.
 */
import React, { useRef, useState } from "react";
import { Image, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { Pressable } from "@/src/components/HapticButtons";
import { radius, useThemeColors as useThemeOf } from "@/src/theme";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import { SubmitVehicleIdentity } from "@/src/features/submit/sections/SubmitVehicleIdentity";
import { SubmitVehicleDetails } from "@/src/features/submit/sections/SubmitVehicleDetails";
import { SubmitCondition } from "@/src/features/submit/sections/SubmitCondition";
import { SubmitReconditioning } from "@/src/features/submit/sections/SubmitReconditioning";
import { GhostButton, PrimaryButton, SecondaryButton, useTradeStyles } from "@/src/features/vehicle/trade/TradeParts";
import { LAST_STEP, SUBMIT_STEPS, stepForError, summaryRows } from "./submitSteps";

export function TradeSubmit({ view }: { view: SubmitVehicleVM }) {
  const { colors: c, router, error, submitting, unseen, billingAckChecked, setBillingAckChecked, setError, validate, performSubmit } = view;
  const s = useTradeStyles();
  const wide = useWindowDimensions().width >= 1024;
  const [step, setStep] = useState(0);
  const scroll = useRef<ScrollView>(null);
  const goTo = (n: number) => { setStep(n); scroll.current?.scrollTo?.({ y: 0, animated: false }); };
  const submit = () => {
    const err = validate();
    if (err) { setError(err); goTo(stepForError(err)); return; }
    setError(null);
    setBillingAckChecked(false);
    performSubmit();
  };

  const body = (
    <>
      <Text style={s.eyebrow}>{`Step ${step + 1} of ${SUBMIT_STEPS.length}`}</Text>
      <Text style={[s.h2, { marginBottom: 4 }]}>{SUBMIT_STEPS[step]}</Text>
      {step === 0 ? (<><SubmitVehicleIdentity view={view} /><SubmitVehicleDetails view={view} /><SubmitCondition view={view} part="vehicle" /></>) : null}
      {step === 1 ? (unseen ? <Text style={s.muted}>Not needed for an unseen vehicle.</Text> : <SubmitCondition view={view} part="service" />) : null}
      {step === 2 ? (<><SubmitCondition view={view} part="condition" /><SubmitReconditioning view={view} part="damage" /></>) : null}
      {step === 3 ? (<><SubmitReconditioning view={view} part="recon" /><FeeCard checked={billingAckChecked} onToggle={() => setBillingAckChecked((v) => !v)} /></>) : null}
      {error ? <Text style={{ color: c.tradeDanger, fontWeight: "600" }} testID="stepper-error">{error}</Text> : null}
    </>
  );
  const footer = (
    <View style={[styles.footer, { borderTopColor: c.border, backgroundColor: c.bg }]}>
      {step > 0 ? <SecondaryButton label="Back" onPress={() => goTo(step - 1)} testID="stepper-back" style={wide ? undefined : { flex: 1 }} /> : <View />}
      {step < LAST_STEP
        ? <PrimaryButton label="Continue" onPress={() => goTo(step + 1)} testID="stepper-continue" style={wide ? undefined : { flex: 1 }} />
        : <PrimaryButton label="Submit for valuation" onPress={submit} disabled={!billingAckChecked} loading={submitting} testID="stepper-submit" style={wide ? undefined : { flex: 1 }} />}
    </View>
  );

  if (!wide) {
    return (
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined} testID="trade-submit-phone">
        <View style={styles.phoneHead}>
          <Pressable onPress={() => (step > 0 ? goTo(step - 1) : router.back())} accessibilityRole="button" accessibilityLabel="Back" hitSlop={10}>
            <Ionicons name="chevron-back" size={22} color={c.text} />
          </Pressable>
          <View style={styles.progress}>
            {SUBMIT_STEPS.map((label, i) => <View key={label} style={[styles.segment, { backgroundColor: i <= step ? c.lime : c.border }]} />)}
          </View>
          <Pressable onPress={view.handleResetPress} accessibilityRole="button" accessibilityLabel="Reset or save draft" hitSlop={10}>
            <Ionicons name="refresh-outline" size={20} color={c.text} />
          </Pressable>
        </View>
        <ScrollView ref={scroll} contentContainerStyle={{ padding: 16, gap: 8, paddingBottom: 24 }} keyboardShouldPersistTaps="handled">{body}</ScrollView>
        <View style={{ paddingBottom: view.tabBarHeight }}>{footer}</View>
      </KeyboardAvoidingView>
    );
  }
  return (
    <View style={styles.grid} testID="trade-submit-desktop">
      <View style={[styles.rail, { borderRightColor: c.border }]}>
        <GhostButton label="← Back" onPress={() => router.back()} />
        {SUBMIT_STEPS.map((label, i) => <StepRow key={label} n={i} label={label} current={i === step} done={i < step} onPress={() => goTo(i)} />)}
        <View style={{ gap: 8, marginTop: 12 }}>
          <SecondaryButton label="Save draft" onPress={view.saveAsDraft} disabled={view.savingDraft} testID="stepper-save-draft" />
          <GhostButton label="Reset" onPress={view.handleResetPress} />
        </View>
      </View>
      <View style={{ flex: 1 }}>
        <ScrollView ref={scroll} contentContainerStyle={{ paddingHorizontal: 32, paddingVertical: 28, gap: 8 }} keyboardShouldPersistTaps="handled">{body}</ScrollView>
        {footer}
      </View>
      <Summary view={view} />
    </View>
  );
}

function StepRow({ n, label, current, done, onPress }: { n: number; label: string; current: boolean; done: boolean; onPress: () => void }) {
  const c = useThemeOf();
  const fill = current ? c.lime : done ? c.text : "transparent";
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityState={{ selected: current }} testID={`stepper-step-${n + 1}`}
      style={{ flexDirection: "row", alignItems: "center", gap: 12, minHeight: 44 }}>
      <View style={[styles.circle, { backgroundColor: fill, borderColor: current ? c.lime : done ? c.text : c.border }]}>
        {done ? <Ionicons name="checkmark" size={14} color={c.bg} /> : <Text style={{ fontWeight: "800", color: current ? c.onLime : c.textSecondary }}>{n + 1}</Text>}
      </View>
      <Text style={{ flex: 1, color: current ? c.text : c.textSecondary, fontWeight: current ? "700" : "500" }}>{label}</Text>
    </Pressable>
  );
}

function FeeCard({ checked, onToggle }: { checked: boolean; onToggle: () => void }) {
  const s = useTradeStyles();
  const c = useThemeOf();
  return (
    <View style={[s.card, { padding: 16, gap: 10, marginTop: 16 }]} testID="stepper-fee">
      <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
        <Text style={{ color: c.text, fontWeight: "700" }}>Submission fee</Text>
        <Text style={s.money}>R50.00</Text>
      </View>
      <Pressable onPress={onToggle} accessibilityRole="checkbox" accessibilityState={{ checked }} testID="stepper-fee-check"
        style={{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 44 }}>
        <View style={[styles.box, { borderColor: checked ? c.lime : c.border, backgroundColor: checked ? c.lime : "transparent" }]}>
          {checked ? <Ionicons name="checkmark" size={14} color={c.onLime} /> : null}
        </View>
        <Text style={{ flex: 1, color: c.text }}>I agree to the R50 fee for this submission.</Text>
      </Pressable>
      <Text style={s.muted}>Charged when you submit, whether or not dealers place cover.</Text>
    </View>
  );
}

function Summary({ view }: { view: SubmitVehicleVM }) {
  const s = useTradeStyles();
  const c = view.colors;
  const title = [view.yearOfProduction, view.make, view.model, view.derivative].filter(Boolean).join(" ") || "New vehicle";
  const photo = view.photos.front_quarter || view.photos.front;
  return (
    <View style={[styles.summary, { borderLeftColor: c.border }]} testID="stepper-summary">
      {photo ? <Image source={{ uri: photo }} style={styles.photo} /> : <View style={[styles.photo, { backgroundColor: c.card }]} />}
      <Text style={{ color: c.text, fontWeight: "800", fontSize: 16 }}>{title}</Text>
      {view.vin && view.vin !== "TBC" ? <Text style={[s.muted, { fontFamily: Platform.OS === "web" ? "monospace" : undefined }]}>{view.vin}</Text> : null}
      <View style={[s.divider, { marginVertical: 8 }]} />
      {summaryRows(view).map((r) => (
        <View key={r.label} style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: 4 }}>
          <Text style={s.muted}>{r.label}</Text>
          <Text style={{ color: c.text, fontWeight: "600" }}>{r.value}</Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  grid: { flex: 1, flexDirection: "row" },
  rail: { width: 240, padding: 20, gap: 6, borderRightWidth: StyleSheet.hairlineWidth },
  summary: { width: 260, padding: 20, gap: 4, borderLeftWidth: StyleSheet.hairlineWidth },
  photo: { width: "100%", aspectRatio: 4 / 3, borderRadius: radius.md, marginBottom: 10 },
  circle: { width: 28, height: 28, borderRadius: 14, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  box: { width: 22, height: 22, borderRadius: 4, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  footer: { flexDirection: "row", justifyContent: "space-between", gap: 12, padding: 16, borderTopWidth: StyleSheet.hairlineWidth },
  phoneHead: { flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: 16, paddingVertical: 10 },
  progress: { flex: 1, flexDirection: "row", gap: 4 },
  segment: { flex: 1, height: 4, borderRadius: 2 },
});
