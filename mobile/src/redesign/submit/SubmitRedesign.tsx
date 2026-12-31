/**
 * Submit (app.js vSubmit, desktop.css `.wz`): six steps on the desktop (the last is Review & submit) under one progress
 * bar, beside the car's own card, with the buttons kept in view at the foot of the form (#1545); five steps on the phone,
 * under the step bars, with the buttons at the foot. Form state, drafts and sending are the existing useSubmitVehicle;
 * this draws it. Opened from Get cover with ?link=ID (the phone scanned the disc), ?reg=&vin= (typed in), ?draft=ID,
 * or ?scan= and ?new= (nav newCar: another car, scanned here or typed in on the form).
 */
import React, { useEffect, useRef, useState } from "react";
import { BackHandler, Platform, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useIsFocused, useLocalSearchParams, useRouter } from "expo-router";

import { dialog, useDialog } from "@/src/components/feedback/dialog";
import { useAuth } from "@/src/context/AuthContext";
import { SubmitDealershipPicker, submitDealershipId, useActingDealership } from "@/src/features/groups/DealershipSwitcher";
import { useSubmitVehicle } from "@/src/features/submit/useSubmitVehicle";
import { priced, useReconSuggestions } from "@/src/features/submit/useReconSuggestions";
import { useReconPreference } from "../recon/preference";
import { ReconContext } from "./ReconSuggestions";
import { AvaChecks } from "./AvaChecks";
import { useAutoDraft } from "@/src/features/submit/hooks/useAutoDraft";
import { isStandalone } from "@/src/pwa/pwa";
import { type TuQuote, useTuQuote } from "@/src/features/submit/useTuQuote";
import { feedDaysConfirmed, useFeatures } from "@/src/utils/features";
import { FEED_DAYS, feedDaysOf } from "../carStatus";
import { TYPE, body as bodyFont } from "../fonts";
import { isTouchScreen } from "@/src/features/submit/hooks/usePhotosAndRecon";
import { rand } from "../format";
import { Page, PageHead } from "../Page";
import { advanceCapture, warmBesideSubmit } from "../nav";
import { SafeAreaView } from "react-native-safe-area-context";
import { PhoneHeader, phone } from "../Phone";
import { C, nativeApp, radius, useDesk } from "../tokens";
import { Btn, Callout } from "../ui";
import { Bars, carTitle, Done, FEED_DAYS_ERROR, FEED_DAYS_UNCONFIRMED, FeedAndNext, PhoneReview, Review, type Sent, sentFrom } from "./Frame";
import { CarCard } from "./CarCard";
import { ProgressSteps, useReconVisit } from "./Progress";
import { ConfirmEditCovers } from "./ConfirmEditCovers";
import { draftStep, FORM_STEPS, type FormStep, provinceFor, type Step, stepsFor } from "./model";
import { StepCondition } from "./StepCondition";
import { StepPhotos } from "./StepPhotos";
import { StepRecon } from "./StepRecon";
import { serviceInterval } from "@/src/features/submit/serviceIntervals";
import { StepService } from "./StepService";
import { StepVehicle } from "./StepVehicle";
import { useCatalogue } from "./useCatalogue";
import { useScanLink } from "./useScanLink";
import { checkVin } from "./vinCheck";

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
  const { user } = useAuth();
  const { link, reg, vin, resubmit_from, scan, new: another } = useLocalSearchParams();
  // Cached tabs must never write a different car (or another account) into the previous draft.
  return <DealerWizard key={JSON.stringify([user?.id, link, reg, vin, resubmit_from, scan, another])} />;
}

function DealerWizard() {
  const resubmitFrom = useLocalSearchParams<{ resubmit_from?: string }>().resubmit_from;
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
  useEffect(() => {
    const timer = setTimeout(() => { void warmBesideSubmit(); }, 3000); // after the form's own files and photos
    return () => clearTimeout(timer);
  }, []);
  const { width } = useWindowDimensions();
  const desk = useDesk();
  const steps = stepsFor(desk);
  const last = steps.length as Step;
  const cols = desk ? (width >= 1240 ? 3 : 2) : width >= 600 ? 2 : 1;
  const [asked, setStep] = useState<Step>(1);
  const [vehicleAttempt, setVehicleAttempt] = useState(0);
  const [reviewing, setReviewing] = useState(false);
  const scroll = useRef<ScrollView>(null);
  const step = Math.min(asked, last) as Step; // the window narrowed from desktop's review to the phone's last step
  const [reconVisited, restartProgress] = useReconVisit(step); // another car starts again
  const [sent, setSent] = useState<Sent | null>(null);
  // The server refused a field: open the step that holds it, with the reason under the form (#1536).
  const [refusedShown, setRefusedShown] = useState(vm.refused);
  if (vm.refused !== refusedShown) {
    setRefusedShown(vm.refused);
    if (vm.refused) { setStep(vm.refused.step); setReviewing(false); }
  }
  const [openedDraft, setOpenedDraft] = useState<string | null>(null);
  if (vm.loadedDraftId !== openedDraft) {
    setOpenedDraft(vm.loadedDraftId);
    setVehicleAttempt(0);
    setReviewing(false);
    if (vm.loadedDraftId) { setStep(draftStep(vm.loadedWizardStep)); restartProgress(draftStep(vm.loadedWizardStep)); }
  }
  // On the render that schedules the restored step, autosave must already see that step.
  const restoring = vm.loadedDraftId && vm.loadedDraftId !== openedDraft;
  const draftStatus = useAutoDraft(vm, restoring ? Math.min(draftStep(vm.loadedWizardStep), last) as Step : step);
  const [forId, setForId] = useState(submitDealershipId);
  // The one dealership this car is for, named the way the submit names it (useSubmitAction): an edited car's own (#1117),
  // else the scan link's, else the one picked. The TransUnion lookup, the VIN check and the submit all use it, so a
  // quote paid for is a quote the submit can accept.
  const dealership = (vm.resubmitFromId && vm.resubmitDealershipId) || linked || forId || null;
  const quote = useTuQuote({ vin: vm.vin, plate: vm.manualLicenseNumber || vm.licenseDiskInfo?.licenseNumber,
    mileage: vm.mileage, year: vm.yearOfProduction, mm: vm.manualEntry ? null : cat.mmCode },
    step === last, dealership); // a quote is per dealership

  const { setError } = vm;
  const go = React.useCallback((n: Step) => {
    setError(null); setStep(n); setVehicleAttempt(0); setReviewing(false);
  }, [setError]);
  const invalid = (n: Step, message: string) => {
    setStep(n);
    setError(n === 1 ? null : message);
    if (n === 1) setVehicleAttempt((count) => count + 1);
  };
  // validateStep(1) holds the one VIN rule (src/utils/vin, #456): a VIN typed wrong doesn't move on.
  const stepError = (n: Step) => (n > FORM_STEPS.length ? null : vm.validateStep(n as FormStep))
    ?? (n === 5 && !vm.unseen && !vm.overallCondition ? "Choose the overall condition." : null);
  const [checking, setChecking] = useState(false);
  const { feedDays: daysKept } = useFeatures();
  const pageDialog = useDialog(); // its warnings close when the page does
  const vinSeen = useRef(new Set<string>()); // the VIN warnings the dealer carried on past (#1044)
  // Asked for the dealership the car is for, as the submit names it (an edited car's own, else the scan link's or the
  // one picked), and at the last check for the TransUnion value the dealer accepted, so the model compared is the one
  // the server records.
  const vinCheck = (quoteId: string | null = null) => checkVin({
    vin: vm.vin, make: vm.make, model: vm.model, year: vm.yearOfProduction, manual: vm.manualEntry,
    dealership, quoteId }, vinSeen.current, pageDialog);
  /** Spoken notes that haven't filled the form yet (#1499): the dealer says so before going on without them. False: on the
   *  recon step, with the notes open. */
  const withoutNotes = async (message: string, leave: string) => {
    if (!vm.inspectionNotes?.get() || vm.unseen) return true;
    const i = await pageDialog.choose("Your spoken notes aren’t in the form yet", message,
      [{ label: "Go to notes", style: "cancel" }, { label: leave }]);
    if (i !== 1) setStep(3);
    return i === 1;
  };
  // Only for a new car, and only from a press with the notice on screen (#1563). An edited car keeps where it was loaded.
  const locates = !vm.resubmitFromId && !vm.resubmitLoading;
  const askLocation = () => { if (locates) vm.askLocation(); };
  const next = async () => {
    if (checking) return;
    const e = stepError(step);
    if (e) { invalid(step, e); return; }
    if (step === 3 && !(await withoutNotes("Tap Finish and fill form to use them. If you carry on, they stay on this step.", "Carry on"))) return;
    if (step === 1) {
      setChecking(true);
      try {
        // An older car's values may no longer be in the catalogue: said here, not after the last step (#1536). Fresh picks
        // come from the catalogue itself, so a new car isn't checked twice.
        const stale = vm.resubmitFromId || vm.loadedDraftId ? await cat.check() : null;
        if (stale) { setVehicleAttempt(1); vm.setError(stale); return; }
        if (await vinCheck() === "back") return;
      } finally { setChecking(false); }
    }
    askLocation();
    go(reviewing && !desk ? last : (step + 1) as Step);
  };
  const submit = async () => {
    if (checking) return;
    for (const n of FORM_STEPS) {
      const e = stepError(n);
      if (e) { invalid(n, e); return; }
    }
    if (daysKept && !feedDaysOf(vm.feedDays)) { vm.setError(FEED_DAYS_ERROR); return; } // chosen on this last step (#1063)
    if (!(await withoutNotes("The vehicle goes out without them.", "Submit without them"))) return;
    askLocation(); // a draft opened on this step hasn't asked yet
    let vin: Awaited<ReturnType<typeof checkVin>>;
    setChecking(true);
    try {
      const bad = await cat.check(); // the catalogue selection still holds (#239)
      if (bad) { go(1); setVehicleAttempt(1); vm.setError(bad); return; }
      // A number other than the usual 14 goes only to a server that says now that it keeps it (#1063 review).
      if (daysKept && feedDaysOf(vm.feedDays) !== FEED_DAYS && !(await feedDaysConfirmed())) { vm.setError(FEED_DAYS_UNCONFIRMED); return; }
      vin = await vinCheck(quote.id); // the model too, now that TransUnion has been asked
      if (vin === "back") { go(1); return; }
    } finally {
      setChecking(false);
    }
    setSent(sentFrom(vm));
    vm.handleSubmit(quote.id, vin);
  };
  // A saved draft clears the form, so the link's car is gone with it: the next car is unbound. Opening the draft
  // again shows the picker, so its dealership is chosen afresh (#239 re-review).
  const save = async () => {
    if (!(await withoutNotes("A draft doesn’t keep them.", "Save without them"))) return;
    if (await vm.saveAsDraft(step)) {
      setLinked(null);
      go(1);
      restartProgress();
    }
  };
  const reset = () => confirmReset(() => { vm.resetForm(); setLinked(null); go(1); restartProgress(); });

  const busy = vm.submitting || checking || vm.savingDraft || !!vm.inspectionAudio?.blocked;
  // Editing a car already loaded (#1117, My Valuations > Edit): saving loads it again as a new version.
  const editing = !!vm.resubmitFromId;
  const confirmCovers = <ConfirmEditCovers count={vm.coverConfirm?.count ?? null} busy={vm.submitting}
    onCancel={() => vm.setCoverConfirm(null)} onConfirm={vm.confirmCoverCancellation} />;
  const focused = useIsFocused();
  const preference = useReconPreference();
  const priceFor = dealership ?? acting ?? user?.dealership?.id ?? user?.dealership_id;
  // Keep the request above the step views. Existing marks can load cached prices
  // while the dealer checks the other steps or continues to review.
  const estimate = preference.enabled && !!priceFor && priceFor === preference.dealershipId
    && focused && !vm.unseen && (step === 3 || !!vm.markedPanels?.length)
    && !vm.submittedModalOpen && !vm.resubmitLoading && !vm.submitting && !vm.savingDraft;
  const suggestions = useReconSuggestions(vm, priceFor ?? null, estimate);
  // The market takes about a minute, so prices often arrive after the dealer has moved on (#1568).
  const toReview = estimate && step > 3 && !suggestions.busy ? suggestions.lines.filter(priced) : [];
  const previous = React.useCallback(() => {
    if (busy) return;
    if (step > 1) go((step - 1) as Step);
    else if (router.canGoBack()) router.back();
    else router.replace("/get-cover");
  }, [busy, step, go, router]);
  React.useEffect(() => {
    if (desk || !focused || Platform.OS !== "android" || vm.submittedModalOpen) return;
    const handler = BackHandler.addEventListener("hardwareBackPress", () => {
      previous();
      return true;
    });
    return () => handler.remove();
  }, [desk, focused, vm.submittedModalOpen, previous]);
  const back = <Btn label="Back" onPress={() => go((step - 1) as Step)} testID="back" />;
  const forward = step < last
    ? <Btn kind="primary" label={reviewing && !desk ? "Back to review" : "Continue"} disabled={checking || !!vm.inspectionAudio?.blocked || (!desk && busy)} onPress={next} testID="continue" />
    : <Btn kind="primary" label={busy ? (editing ? "Saving…" : "Submitting…") : editing ? "Save changes" : "Submit for cover"} onPress={submit} disabled={busy || quote.state === "loading"} testID="submit" />;
  const nextText = QUOTE_TEXT[quote.state](quote.trade);

  const body = (
    <>
      {draftStatus ? <Text style={[TYPE.textSm, { color: C.sand, marginBottom: 8 }]}
        accessibilityLiveRegion="polite" testID="draft-status">{draftStatus}</Text> : null}
      {editing ? (
        <Callout lead="Saving cancels this car’s active covers" style={{ marginBottom: 14 }} testID="submit-editing">
          {`${vm.resubmitFromRef ?? "The car"} is loaded again as a new version, with a new TransUnion value. Reports you ordered move with it, unless you change the VIN.`}
        </Callout>
      ) : vm.resubmitLoading ? (
        <Text style={[TYPE.textSm, { color: C.sand, marginBottom: 12 }]} testID="submit-edit-loading">Loading the vehicle…</Text>
      ) : linked ? (
        <Text style={[TYPE.textSm, { color: C.sand, marginBottom: 12 }]} testID="submit-linked-dealership">
          {`This car is for ${linkedName ?? "the dealership the scan link was sent for"} (from the scan link).`}
        </Text>
      ) : <SubmitDealershipPicker onChoose={setForId} />}
      {step === 1 ? <StepVehicle vm={vm} cat={cat} cols={cols} forId={forId} linked={linked} scroll={scroll} attempt={vehicleAttempt} /> : null}
      {step === 2 ? <StepPhotos vm={vm} cols={cols} /> : null}
      <ReconContext.Provider value={estimate ? suggestions : null}>
        {step === 3 ? <StepRecon vm={vm} /> : null}
      </ReconContext.Provider>
      {toReview.length ? (
        <Callout tone="ok" lead={`${toReview.length} suggested repair ${toReview.length === 1 ? "price" : "prices"} to review`}
          style={{ marginBottom: 14 }} testID="recon-ready">
          <Text style={[TYPE.textSm, { color: C.sand, marginBottom: 8 }]}>
            {`${rand(toReview.reduce((sum, line) => sum + line.amount, 0))} in total. Nothing is added until you use a price.`}
          </Text>
          <Btn small label="Go to Recon" style={{ alignSelf: "flex-start", minHeight: 44 }} testID="recon-ready-open"
            onPress={() => { go(3); if (!desk && step === last) setReviewing(true); }} />
        </Callout>
      ) : null}
      {step === 4 ? <StepService vm={vm} cols={cols} interval={serviceInterval({ make_name: vm.make,
        model_name: vm.model, derivative_name: vm.derivative, fuel_type: vm.fuelType, year_of_production: vm.yearOfProduction })} /> : null}
      {step === 5 ? <StepCondition key={vm.formEpoch?.current} vm={vm} cols={cols} /> : null}
      {!vm.unseen && (step === 3 || step === last) ? <AvaChecks key={step} vm={vm} step={step}
        edit={n => { go(n); if (!desk && step === last) setReviewing(true); }} /> : null}
      {step === last && quote.other ? (
        <Callout tone="amber" lead="Check the variant" style={{ marginBottom: 14 }} testID="tu-other-variant">
          {`TransUnion matched this VIN to ${quote.other}. ${quote.state === "ok" ? "The value shown is for the variant you picked" : "It has no trade figure for the variant you picked"}. If you picked the wrong one, go back to Vehicle and change it.`}
        </Callout>
      ) : null}
      {step === last && !desk ? (
        <>
          <PhoneReview vm={vm} edit={(n) => { go(n); setReviewing(true); }} />
          <FeedAndNext vm={vm} text={nextText} />
        </>
      ) : null}
      {step === 6 ? <Review vm={vm} province={vm.province ?? provinceFor(user, linked ?? acting, forId)} go={go} next={nextText} /> : null}
      {locates && (step === 1 || !vm.locationAsked) ? (
        <Text testID="location-note" style={[TYPE.textSm, { color: C.sand, marginTop: 14 }]}>
          Your device’s location is saved with this car. Only TradeApp staff can see it.
        </Text>
      ) : null}
      {vm.error ? <Text role="alert" style={[TYPE.textSm, { color: C.red, marginTop: 12 }]} testID="submit-error">{vm.error}</Text> : null}
    </>
  );

  if (vm.submittedModalOpen && sent) {
    const done = <Done sent={sent} reference={vm.submittedReference} onBack={() => {
      vm.setSubmittedModalOpen(false);
      const destination = vm.submittedId ? `/vehicle/${encodeURIComponent(vm.submittedId)}` as const : "/submissions";
      if (!desk) setStep(1);
      if (nativeApp()) advanceCapture(router, destination);
      else router.replace(destination);
    }}
      onAnother={() => { vm.setSubmittedModalOpen(false); setStep(1); restartProgress(); }} />;
    return <Page style={desk ? undefined : { paddingHorizontal: 0, flex: 1 }}>{done}</Page>;
  }
  const mintInspection = Platform.OS === "web" && !desk && isTouchScreen() && step === 3;
  if (!resubmitFrom && vm.params?.draft && vm.params.draft !== vm.loadedDraftId) {
    return <Page>
      <Text accessibilityLiveRegion="polite" style={[TYPE.textMd, { color: C.white }]}>
        {vm.failedDraft === vm.params.draft ? "Couldn’t open this draft. Check your connection." : "Opening draft…"}
      </Text>
      <Btn label="Saved drafts" onPress={() => router.replace("/saved-drafts" as never)} />
    </Page>;
  }
  const title = (
    <View style={{ flexShrink: 1 }}>
      <Text accessibilityRole="header" style={[phone.title, { color: C.white }, mintInspection && { ...bodyFont(700), fontSize: 29, lineHeight: 34, letterSpacing: -.7 }]}>{steps[step - 1]}</Text>
      <Text style={[TYPE.textMd, { color: C.sand, marginTop: 2 }]}>{`Step ${step} of ${last}`}</Text>
    </View>
  );
  // A car's record is changed only on a computer (owner, 18 Dec 2026, #1344): an edit link opened on a phone or in the
  // installed app (native or the home-screen web app) shows this instead of the form.
  if ((editing || resubmitFrom) && (!desk || nativeApp() || isStandalone())) {
    const toList = () => router.replace("/submissions" as never);
    return (
      <SafeAreaView edges={["top", "bottom"]} style={phone.frame} testID="submit-edit-computer-only">
        <PhoneHeader title="Edit vehicle" back={toList} />
        <View style={phone.page}>
          <Text style={[TYPE.textMd, { color: C.white }]}>Vehicle details can only be changed on a computer. Open My Valuations there and select Edit.</Text>
          <Btn label="My Valuations" onPress={toList} testID="edit-computer-only-back" />
        </View>
      </SafeAreaView>
    );
  }
  if (desk) {
    return (
      <Page testID="submit-desktop">
        <PageHead title={steps[step - 1]} sub={`${editing ? ["Edit", carTitle(vm) || "vehicle", vm.resubmitFromRef].filter(Boolean).join(" ") : "Get cover"} · Step ${step} of ${last}`}
          right={editing ? undefined : (
            <View style={s.desktopActions}>
              <Btn small label="Saved drafts" onPress={() => router.push("/saved-drafts" as never)} />
              <Btn small label={vm.savingDraft ? "Saving…" : "Save draft"} onPress={save} disabled={vm.savingDraft || busy} testID="save-draft" />
            </View>
          )} />
        <ProgressSteps vm={vm} step={step} reconVisited={editing || reconVisited} go={go} />
        <View style={[s.wz, width < 1160 && s.stacked]}>
          <View style={s.form}>
            <View key={step}>{body}</View>
            <View style={s.footer}>
              {step > 1 ? back : editing ? <Btn label="My Valuations" onPress={() => router.push("/submissions" as never)} testID="rail-back" />
                : <Btn label="Get cover" onPress={() => router.push("/get-cover")} testID="rail-back" />}
              <View style={s.desktopActions}>
                {/* A draft doesn't keep the car being edited, so an edit has no draft or reset (#1117). */}
                {editing ? null : <Btn kind="link" label="Reset" disabled={busy} onPress={reset} testID="reset" />}
                {forward}
              </View>
            </View>
          </View>
          <CarCard vm={vm} quote={step === last ? quote : null} />
        </View>
        {confirmCovers}
      </Page>
    );
  }
  return (
    <SafeAreaView edges={["top", "bottom"]} style={phone.frame}>
      <PhoneHeader title={editing ? "Edit vehicle" : "Get cover"} back={previous} right={editing ? undefined :
        <Btn kind="link" small label={vm.savingDraft ? "Saving…" : "Save draft"} onPress={save}
          disabled={busy} style={{ minHeight: 44 }} textStyle={{ color: C.green }} testID="save-draft" />
      } />
      <ScrollView ref={scroll} key={step} testID="submit-phone" automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled"
        contentContainerStyle={[phone.page, { paddingBottom: 24 }]}>
        <View><Bars step={step} mint={mintInspection} />{title}</View>
        {body}
        <View style={s.foot}>
          <Btn label="Back" disabled={busy} onPress={previous} testID="back" />
          {forward}
        </View>
        {editing ? null : <Btn kind="link" small label="Reset" disabled={busy} onPress={reset} testID="reset" style={{ minHeight: 44, minWidth: 44 }} />}
      </ScrollView>
      {confirmCovers}
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  wz: { flexDirection: "row", alignItems: "flex-start", gap: 16 },
  stacked: { flexDirection: "column" },
  form: { flex: 2.16, minWidth: 0, alignSelf: "stretch", backgroundColor: C.ink, borderWidth: 1, borderColor: C.mist, borderRadius: radius.block, padding: 18 },
  footer: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 10,
    paddingVertical: 14, marginTop: 18, marginBottom: -18, borderTopWidth: 1, borderColor: C.mist, backgroundColor: C.ink, zIndex: 2,
    ...(Platform.OS === "web" ? { position: "sticky" as never, bottom: 0 } : {}) },
  desktopActions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  foot: { flexDirection: "row", justifyContent: "space-between", gap: 12, paddingTop: 18, marginTop: 22, borderTopWidth: 1, borderTopColor: C.mist },
});
