/**
 * Submit (03, prototype #5a): the four steps with the rail and live summary on the desktop, stacked on the phone (owner's
 * decision, 3 December 2026). Form state, drafts and sending are the existing useSubmitVehicle; this draws it anew.
 * Opened from Get cover with ?link=ID (the phone scanned the disc), ?reg=&vin= (typed in) or ?draft=ID.
 */
import React, { useRef, useState } from "react";
import { Platform, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { dialog } from "@/src/components/feedback/dialog";
import { useAuth } from "@/src/context/AuthContext";
import { SubmitDealershipPicker, submitDealershipId } from "@/src/features/groups/DealershipSwitcher";
import { useSubmitVehicle } from "@/src/features/submit/useSubmitVehicle";
import { type TuQuote, useTuQuote } from "@/src/features/submit/useTuQuote";
import { body, heading } from "../fonts";
import { rand } from "../format";
import { NavIcon } from "../NavIcon";
import { COLUMN, useTokens } from "../tokens";
import { Btn, Label } from "../ui";
import { Done, Rail, Strip, Summary } from "./Frame";
import { STEPS, type Step } from "./model";
import { StepCondition } from "./StepCondition";
import { StepRecon } from "./StepRecon";
import { StepService } from "./StepService";
import { StepVehicle } from "./StepVehicle";
import { useCatalogue } from "./useCatalogue";
import { useScanLink } from "./useScanLink";

/** What the last step says about the valuation (#331): TradeAPP doesn't value cars, TransUnion's trade value does. */
const QUOTE_TEXT: Record<TuQuote["state"], (trade: number | null) => string> = {
  ok: (trade) => `TransUnion trade value: ${rand(trade)}. Submitting accepts it as this car's valuation, and the car goes straight to cover.`,
  loading: () => "Getting the TransUnion trade value…",
  none: () => "TransUnion has no trade value for this car. It goes straight to cover without a valuation.",
  error: () => "Couldn't reach TransUnion. Submitting sends the car straight to cover without a valuation.",
  missing: () => "TransUnion needs the VIN, registration and mileage. Without them the car goes straight to cover without a valuation.",
};

function confirmReset(yes: () => void) {
  void dialog.confirm({ title: "Reset", message: "Clear every field and start again?", confirmLabel: "Reset", destructive: true })
    .then((ok) => { if (ok) yes(); });
}

export function SubmitRedesign() {
  // The dealership a scan link was sent for: this car goes there whatever the switcher says (#239); the next car
  // doesn't (useScanLink ends the binding).
  const [linked, setLinked] = useState<string | null>(null);
  const vm = useSubmitVehicle({ seekingCover: true, dealershipId: linked });
  const cat = useCatalogue(vm);
  useScanLink(vm, setLinked);
  const { user } = useAuth();
  const linkedName = linked
    ? user?.dealer_group?.dealerships.find((d) => d.id === linked)?.name ?? (user?.dealership?.id === linked ? user.dealership.name : null)
    : null;
  const t = useTokens();
  const router = useRouter();
  const { width } = useWindowDimensions();
  const wide = Platform.OS === "web" && width >= COLUMN.wideFrom;
  const cols = wide ? 3 : width >= 560 ? 2 : 1;
  const [step, setStep] = useState<Step>(1);
  const [sentModel, setSentModel] = useState<string | null>(null);
  const [forId, setForId] = useState(submitDealershipId);
  const quote = useTuQuote({ vin: vm.vin, plate: vm.manualLicenseNumber || vm.licenseDiskInfo?.licenseNumber,
    mileage: vm.mileage, year: vm.yearOfProduction }, step === 4, linked ?? forId ?? null); // a quote is per dealership

  const scroller = useRef<ScrollView>(null);
  const go = (n: Step) => { vm.setError(null); setStep(n); scroller.current?.scrollTo({ y: 0, animated: false }); };
  const stepError = (n: Step) => vm.validateStep(n)
    ?? (n === 1 && !vm.bodyType ? "Choose the body type." : null)
    ?? (n === 3 && !vm.unseen && !vm.overallCondition ? "Choose the overall condition." : null);
  const next = () => { const e = stepError(step); if (e) vm.setError(e); else go((step + 1) as Step); };
  const checking = useRef(false);
  const submit = async () => {
    if (checking.current) return;
    for (const n of [1, 2, 3, 4] as Step[]) {
      const e = stepError(n);
      if (e) { go(n); vm.setError(e); return; }
    }
    checking.current = true;
    try {
      const bad = await cat.check(); // the catalogue selection still holds (#239)
      if (bad) { go(1); vm.setError(bad); return; }
    } finally {
      checking.current = false;
    }
    setSentModel(vm.model);
    vm.handleSubmit(quote.id); // submitting accepts the TransUnion trade value shown (#331)
  };
  const home = wide ? "/get-cover" : "/";
  // A saved draft clears the form, so the link's car is gone with it: the next car is unbound. Opening the draft
  // again shows the picker, so its dealership is chosen afresh (#239 re-review).
  const save = async () => { if (await vm.saveAsDraft()) setLinked(null); setStep(1); };
  const reset = () => confirmReset(() => { vm.resetForm(); setLinked(null); setStep(1); });

  const footer = (
    <View style={[s.foot, { borderTopColor: t.divider }]}>
      {step > 1 ? <Btn label="Back" onPress={() => go((step - 1) as Step)} style={s.back} testID="back" /> : null}
      <View style={{ flex: 1 }} />
      {step < 4 ? (
        <Btn kind="primary" size={16} label="Continue" onPress={next} style={s.next} testID="continue" />
      ) : (
        <Btn kind="primary" size={16} label={vm.submitting ? "Submitting…" : "Submit for cover"} onPress={submit}
          disabled={vm.submitting || quote.state === "loading"} style={s.next} testID="submit" />
      )}
    </View>
  );
  const form = (
    <>
      {linked ? (
        <Text style={[body(400), { fontSize: 13, color: t.text70 }]} testID="submit-linked-dealership">
          {`This car is for ${linkedName ?? "the dealership the scan link was sent for"} (from the scan link).`}
        </Text>
      ) : <SubmitDealershipPicker onChoose={setForId} />}
      <View>
        <Label style={{ letterSpacing: 1.32 }}>{`Step ${step} of 4`}</Label>
        <Text style={[heading(600), { fontSize: 32, lineHeight: 35.84, letterSpacing: -0.48, marginTop: 2, color: t.text }]}>{STEPS[step - 1]}</Text>
      </View>
      {step === 1 ? <StepVehicle vm={vm} cat={cat} cols={cols} forId={forId} linked={linked} /> : null}
      {step === 2 ? <StepService vm={vm} cols={cols} /> : null}
      {step === 3 ? <StepCondition vm={vm} cols={cols} /> : null}
      {step === 4 ? <StepRecon vm={vm} narrow={cols === 1} /> : null}
      {step === 4 ? (
        <View style={[s.quote, { borderColor: t.divider }]} testID="tu-quote">
          <Label size={10}>Valuation</Label>
          <Text style={[body(400), { fontSize: 14, lineHeight: 21, color: t.text }]}>{QUOTE_TEXT[quote.state](quote.trade)}</Text>
        </View>
      ) : null}
      {vm.error ? <Text style={[body(400), { fontSize: 13, color: t.danger }]} testID="submit-error">{vm.error}</Text> : null}
      {footer}
    </>
  );

  if (vm.submittedModalOpen) {
    return (
      <ScrollView style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={{ flexGrow: 1 }}>
        <Done model={sentModel} onBack={() => { vm.setSubmittedModalOpen(false); router.push(home as never); }}
          onAnother={() => { vm.setSubmittedModalOpen(false); setStep(1); }} />
      </ScrollView>
    );
  }
  if (wide) {
    return (
      <ScrollView ref={scroller} style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={{ flexGrow: 1 }}>
        <View style={s.wide}>
          <Rail step={step} go={go} back={() => router.push("/get-cover" as never)} onSave={save} onReset={reset} saving={vm.savingDraft} />
          <View style={s.centre}>{form}</View>
          <Summary vm={vm} />
        </View>
      </ScrollView>
    );
  }
  return (
    <SafeAreaView edges={["top"]} style={{ flex: 1, backgroundColor: t.bg }}>
      <View style={[s.head, { borderBottomColor: t.divider }]}>
        <Btn kind="ghost" label={<NavIcon name="back" size={20} color={t.text} />} onPress={() => router.push(home as never)} accessibilityLabel="Back" />
        <Label style={{ flex: 1, letterSpacing: 1.32 }}>Submit vehicle</Label>
        <Strip step={step} go={go} />
      </View>
      <ScrollView ref={scroller} contentContainerStyle={s.phone} keyboardShouldPersistTaps="handled">
        {form}
        <View style={{ flexDirection: "row", gap: 10, justifyContent: "center" }}>
          <Btn label={vm.savingDraft ? "Saving…" : "Save draft"} onPress={save} disabled={vm.savingDraft} testID="save-draft" />
          <Btn kind="ghost" label="Reset" onPress={reset} testID="reset" />
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  wide: { flexGrow: 1, flexDirection: "row", minHeight: 700 },
  centre: { flex: 1, minWidth: 0, paddingVertical: 28, paddingHorizontal: 32, gap: 20 },
  foot: { flexDirection: "row", alignItems: "center", gap: 10, marginTop: "auto", paddingTop: 16, borderTopWidth: 1 },
  back: { paddingVertical: 11, paddingHorizontal: 18 },
  next: { paddingVertical: 11, paddingHorizontal: 24 },
  head: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 12, paddingVertical: 10, borderBottomWidth: 1 },
  phone: { padding: 16, paddingBottom: 32, gap: 20 },
  quote: { borderWidth: 1, borderRadius: 10, padding: 14, gap: 4 },
});
