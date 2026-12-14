/**
 * Submit (app.js vSubmit, desktop.css `.wz`): five steps on the desktop (the last is Review & submit) between the step
 * rail and the live summary, with the step's title and buttons fixed on top of its ink block; four steps on the phone,
 * under the step bars, with the buttons at the foot. Form state, drafts and sending are the existing useSubmitVehicle;
 * this draws it. Opened from Get cover with ?link=ID (the phone scanned the disc), ?reg=&vin= (typed in) or ?draft=ID.
 */
import React, { useState } from "react";
import { BackHandler, Platform, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useIsFocused, useRouter } from "expo-router";

import { dialog } from "@/src/components/feedback/dialog";
import { useAuth } from "@/src/context/AuthContext";
import { SubmitDealershipPicker, submitDealershipId, useActingDealership } from "@/src/features/groups/DealershipSwitcher";
import { useSubmitVehicle } from "@/src/features/submit/useSubmitVehicle";
import { type TuQuote, useTuQuote } from "@/src/features/submit/useTuQuote";
import { feedDaysConfirmed, useFeatures } from "@/src/utils/features";
import { FEED_DAYS, feedDaysOf } from "../carStatus";
import { TYPE } from "../fonts";
import { rand } from "../format";
import { Page, PageHead } from "../Page";
import { advanceCapture } from "../nav";
import { SafeAreaView } from "react-native-safe-area-context";
import { PhoneHeader, phone } from "../Phone";
import { C, nativeApp, radius, useDesk } from "../tokens";
import { Btn } from "../ui";
import { Bars, Done, FEED_DAYS_ERROR, FEED_DAYS_UNCONFIRMED, FeedAndNext, Review, type Sent, sentFrom, Summary, WizardSteps } from "./Frame";
import { draftStep, provinceFor, type Step, stepsFor } from "./model";
import { StepCondition } from "./StepCondition";
import { StepRecon } from "./StepRecon";
import { StepService } from "./StepService";
import { StepVehicle } from "./StepVehicle";
import { useCatalogue } from "./useCatalogue";
import { useScanLink } from "./useScanLink";

/** The lookup supplies reference figures for a vehicle submitted for cover. */
const QUOTE_TEXT: Record<TuQuote["state"], (trade: number | null) => string> = {
  ok: (trade) => `TransUnion trade reference: ${rand(trade)}. Submit the vehicle to receive covers from other dealers.`,
  loading: () => "Getting the TransUnion trade value…",
  none: () => "TransUnion has no trade figure for this car. You can still submit this vehicle for cover.",
  error: () => "Couldn’t reach TransUnion. You can still submit this vehicle for cover.",
  missing: () => "TransUnion needs the VIN, registration and mileage for its lookup. You can still submit this vehicle for cover.",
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
  const acting = useActingDealership();
  const linkedName = linked
    ? user?.dealer_group?.dealerships.find((d) => d.id === linked)?.name ?? (user?.dealership?.id === linked ? user.dealership.name : null)
    : null;
  const router = useRouter();
  const { width } = useWindowDimensions();
  const desk = useDesk();
  const app = !desk && nativeApp();
  const steps = stepsFor(desk);
  const last = steps.length as Step;
  const cols = desk ? (width >= 1240 ? 3 : 2) : width >= 600 ? 2 : 1;
  const [asked, setStep] = useState<Step>(1);
  const step = Math.min(asked, last) as Step; // the window narrowed from desktop's step 5 to the phone's four
  const [sent, setSent] = useState<Sent | null>(null);
  const [openedDraft, setOpenedDraft] = useState<string | null>(null);
  if (vm.loadedDraftId !== openedDraft) {
    setOpenedDraft(vm.loadedDraftId);
    if (vm.loadedDraftId) setStep(draftStep(vm.loadedWizardStep));
  }
  const [forId, setForId] = useState(submitDealershipId);
  const quote = useTuQuote({ vin: vm.vin, plate: vm.manualLicenseNumber || vm.licenseDiskInfo?.licenseNumber,
    mileage: vm.mileage, year: vm.yearOfProduction }, step === last, linked ?? forId ?? null); // a quote is per dealership

  const { setError } = vm;
  const go = React.useCallback((n: Step) => { setError(null); setStep(n); }, [setError]);
  // validateStep(1) holds the one VIN rule (src/utils/vin, #456): a VIN typed wrong doesn't move on.
  const stepError = (n: Step) => (n > 4 ? null : vm.validateStep(n as 1 | 2 | 3 | 4))
    ?? (n === 1 && !vm.bodyType ? "Choose the body type." : null)
    ?? (n === 3 && !vm.unseen && !vm.overallCondition ? "Choose the overall condition." : null);
  const next = () => { const e = stepError(step); if (e) vm.setError(e); else go((step + 1) as Step); };
  const [checking, setChecking] = useState(false);
  const { feedDays: daysKept } = useFeatures();
  const submit = async () => {
    if (checking) return;
    for (const n of [1, 2, 3, 4] as Step[]) {
      const e = stepError(n);
      if (e) { go(n); vm.setError(e); return; }
    }
    if (daysKept && !feedDaysOf(vm.feedDays)) { vm.setError(FEED_DAYS_ERROR); return; } // chosen on this last step (#1063)
    setChecking(true);
    try {
      const bad = await cat.check(); // the catalogue selection still holds (#239)
      if (bad) { go(1); vm.setError(bad); return; }
      // A number other than the usual 14 goes only to a server that says now that it keeps it (#1063 review).
      if (daysKept && feedDaysOf(vm.feedDays) !== FEED_DAYS && !(await feedDaysConfirmed())) { vm.setError(FEED_DAYS_UNCONFIRMED); return; }
    } finally {
      setChecking(false);
    }
    setSent(sentFrom(vm));
    vm.handleSubmit(quote.id);
  };
  // A saved draft clears the form, so the link's car is gone with it: the next car is unbound. Opening the draft
  // again shows the picker, so its dealership is chosen afresh (#239 re-review).
  const save = async () => {
    if (await vm.saveAsDraft(desk || app ? step : undefined)) {
      setLinked(null);
      setStep(1);
    }
  };
  const reset = () => confirmReset(() => { vm.resetForm(); setLinked(null); setStep(1); });

  const busy = vm.submitting || checking || (app && vm.savingDraft);
  const focused = useIsFocused();
  const previous = React.useCallback(() => {
    if (busy) return;
    if (step > 1) go((step - 1) as Step);
    else if (router.canGoBack()) router.back();
    else router.replace("/get-cover");
  }, [busy, step, go, router]);
  React.useEffect(() => {
    if (!app || !focused || Platform.OS !== "android" || vm.submittedModalOpen) return;
    const handler = BackHandler.addEventListener("hardwareBackPress", () => {
      previous();
      return true;
    });
    return () => handler.remove();
  }, [app, focused, vm.submittedModalOpen, previous]);
  const back = step > 1
    ? <Btn label="Back" onPress={() => go((step - 1) as Step)} testID="back" />
    : <Btn label={vm.savingDraft ? "Saving…" : "Save draft"} onPress={save} disabled={vm.savingDraft} testID="save-draft-foot" />;
  const forward = step < last
    ? <Btn kind="primary" label="Continue" disabled={app && busy} onPress={next} testID="continue" />
    : <Btn kind="primary" label={busy ? "Submitting…" : "Submit for cover"} onPress={submit} disabled={busy || quote.state === "loading"} testID="submit" />;
  const nextText = QUOTE_TEXT[quote.state](quote.trade);

  const body = (
    <>
      {linked ? (
        <Text style={[TYPE.textSm, { color: C.sand, marginBottom: 12 }]} testID="submit-linked-dealership">
          {`This car is for ${linkedName ?? "the dealership the scan link was sent for"} (from the scan link).`}
        </Text>
      ) : <SubmitDealershipPicker onChoose={setForId} />}
      {step === 1 ? <StepVehicle vm={vm} cat={cat} cols={cols} forId={forId} linked={linked} /> : null}
      {step === 2 ? <StepService vm={vm} cols={cols} /> : null}
      {step === 3 ? <StepCondition vm={vm} cols={cols} /> : null}
      {step === 4 ? <StepRecon vm={vm} narrow={!desk} /> : null}
      {step === 4 && !desk ? <FeedAndNext vm={vm} text={nextText} /> : null}
      {step === 5 ? <Review vm={vm} province={provinceFor(user, linked ?? acting, forId)} go={go} next={nextText} /> : null}
      {vm.error ? <Text role="alert" style={[TYPE.textSm, { color: C.red, marginTop: 12 }]} testID="submit-error">{vm.error}</Text> : null}
    </>
  );

  if (vm.submittedModalOpen && sent) {
    const done = <Done sent={sent} onBack={() => {
      vm.setSubmittedModalOpen(false);
      const destination = vm.submittedId ? `/vehicle/${encodeURIComponent(vm.submittedId)}` as const : "/submissions";
      if (app) {
        setStep(1);
        advanceCapture(router, destination);
      } else router.replace(destination);
    }}
      onAnother={() => { vm.setSubmittedModalOpen(false); setStep(1); }} />;
    return <Page style={desk ? undefined : { paddingHorizontal: 0, flex: 1 }}>{done}</Page>;
  }
  const title = (
    <View style={{ flexShrink: 1 }}>
      <Text accessibilityRole="header" style={[app ? phone.title : TYPE.displayMd, { color: C.white }]}>{steps[step - 1]}</Text>
      <Text style={[TYPE.textMd, { color: C.sand, marginTop: 2 }]}>{`Step ${step} of ${last}`}</Text>
    </View>
  );
  if (desk) {
    return (
      <Page testID="submit-desktop">
        <PageHead title={steps[step - 1]} sub={`New valuation · Step ${step} of ${last}`}
          right={<Btn small label="Saved drafts" onPress={() => router.push("/saved-drafts" as never)} />} />
        <WizardSteps step={step} go={go} />
        <View style={[s.wz, width < 1160 && s.stacked]}>
          <View style={s.form}>
            <View key={step}>{body}</View>
            <View style={s.footer}>
              {step > 1 ? back : <Btn label="Get cover" onPress={() => router.push("/get-cover")} testID="rail-back" />}
              <View style={s.desktopActions}>
                <Btn kind="link" label="Reset" onPress={reset} testID="reset" />
                <Btn label={vm.savingDraft ? "Saving…" : "Save draft"} onPress={save} disabled={vm.savingDraft || busy} testID="save-draft" />
                {forward}
              </View>
            </View>
          </View>
          <Summary vm={vm} />
        </View>
      </Page>
    );
  }
  if (app) {
    return (
      <SafeAreaView edges={["top", "bottom"]} style={phone.frame}>
        <PhoneHeader title="Get cover" back={previous} right={
          <Btn kind="link" small label={vm.savingDraft ? "Saving…" : "Save draft"} onPress={save}
            disabled={busy} style={{ minHeight: 44 }} textStyle={{ color: C.green }} testID="save-draft" />
        } />
        <ScrollView key={step} testID="submit-phone" automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled"
          contentContainerStyle={[phone.page, { paddingBottom: 24 }]}>
          <View><Bars step={step} />{title}</View>
          {body}
          <View style={s.foot}>
            <Btn label="Back" disabled={busy} onPress={previous} testID="back" />
            {forward}
          </View>
          <Btn kind="link" small label="Reset" disabled={busy} onPress={reset} testID="reset" />
        </ScrollView>
      </SafeAreaView>
    );
  }
  return (
    <Page key={step} testID="submit-phone">
      <View>
        <Bars step={step} />
        {title}
        <View style={{ marginTop: 18 }}>{body}</View>
        <View style={s.foot}>{back}{forward}</View>
        <View style={s.extra}>
          {step > 1 ? <Btn kind="link" label={vm.savingDraft ? "Saving…" : "Save draft"} onPress={save} disabled={vm.savingDraft} testID="save-draft" /> : null}
          <Btn kind="link" label="Reset" onPress={reset} testID="reset" />
        </View>
      </View>
    </Page>
  );
}

const s = StyleSheet.create({
  wz: { flexDirection: "row", alignItems: "flex-start", gap: 16 },
  stacked: { flexDirection: "column" },
  form: { flex: 1, minWidth: 0, alignSelf: "stretch", backgroundColor: C.ink, borderWidth: 1, borderColor: C.mist, borderRadius: radius.block, padding: 18 },
  footer: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 10,
    paddingTop: 14, marginTop: 18, borderTopWidth: 1, borderColor: C.mist },
  desktopActions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  foot: { flexDirection: "row", justifyContent: "space-between", gap: 12, paddingTop: 18, marginTop: 22, borderTopWidth: 1, borderTopColor: C.mist },
  extra: { flexDirection: "row", justifyContent: "center", gap: 24, marginTop: 8 },
});
