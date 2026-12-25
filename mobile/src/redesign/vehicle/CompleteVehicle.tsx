/**
 * A car loaded "Vehicle unseen", completed once its deal is done (#1533): Submit's Recon, Service history and Condition
 * steps on the same record. Offered after Deal done and skippable; the car's Condition & recon keeps a button for later.
 * No new version and no valuation: the price, the deal and the covers stay as they are.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { apiFetch, setRecordDealership } from "@/src/api";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { useDialog } from "@/src/components/feedback/dialog";
import { toast } from "@/src/components/feedback/toast";
import { authGeneration } from "@/src/context/authGeneration";
import { usePhotosAndRecon } from "@/src/features/submit/hooks/usePhotosAndRecon";
import { useSubmitFields } from "@/src/features/submit/hooks/useSubmitFields";
import { completedLines, inspectionAnswers, inspectionPhotos, keptRecon, savedInspection, sentInspectionPhotos } from "@/src/features/submit/inspectionAnswers";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import { sendWithUploads, useHeldUploads } from "@/src/utils/photoUploads";
import { guardWork } from "@/src/utils/unsavedWork";
import { TYPE } from "../fonts";
import { Page, PageHead } from "../Page";
import { PhoneHeader, phone } from "../Phone";
import { Bars, WizardSteps } from "../submit/Frame";
import { PanelMap } from "../submit/PanelMap";
import { StepCondition } from "../submit/StepCondition";
import { ReconCosts } from "../submit/StepRecon";
import { SHORTEST_KM, useServiceInterval } from "@/src/features/submit/useServiceInterval";
import { StepService } from "../submit/StepService";
import type { Step } from "../submit/model";
import { C, radius, useDesk } from "../tokens";
import { Btn } from "../ui";

/** With what is already saved of its condition and recon (inspectionAnswers.savedInspection). */
type Car = { id: string; reference?: string | null; name: string; revision: number; dealership_id?: string | null; can_complete: boolean;
  panel_photo_ids?: string[]; panel_photos?: Record<string, string>; mileage?: number | null; derivative_name?: string | null };
const LABELS = ["Recon", "Service history & plans", "Condition"] as const;
/** This page's steps by the number Submit's own rules know them by (usePhotosAndRecon.validateStep). */
const RULE = [3, 4, 5] as const;

export function CompleteVehicle({ id }: { id: string }) {
  const router = useRouter();
  const desk = useDesk();
  const [car, setCar] = useState<Car | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const toCar = useCallback(() => router.replace(`/vehicle/${encodeURIComponent(id)}` as never), [router, id]);
  const load = useCallback((signal?: AbortSignal) => {
    apiFetch(`/api/submissions/${encodeURIComponent(id)}/condition`, { signal }).then((r: Car) => {
      if (signal?.aborted) return;
      setRecordDealership(r.id, r.dealership_id); // a group manager's save here is for this car's dealership
      setProblem(r.can_complete ? null : "This vehicle’s condition and recon can’t be added now. They are already recorded, or its deal isn’t done.");
      setCar(r);
    }).catch((e: any) => {
      if (!signal?.aborted) setProblem([403, 404].includes(e?.status) ? "This vehicle is no longer available to this dealership." : "Couldn’t load the vehicle.");
    });
  }, [id]);
  useEffect(() => {
    const flight = new AbortController();
    load(flight.signal);
    return () => flight.abort();
  }, [load]);
  if (car?.can_complete) return <Form car={car} toCar={toCar} />;
  const body = problem ? (
    <View style={{ gap: 12, alignItems: "flex-start" }}>
      <Text role="alert" style={[TYPE.textMd, { color: C.white }]}>{problem}</Text>
      <View style={{ flexDirection: "row", gap: 8 }}>
        {car ? null : <Btn kind="primary" label="Retry" onPress={() => { setProblem(null); load(); }} testID="complete-retry" />}
        <Btn label="Open the vehicle" onPress={toCar} testID="complete-back" />
      </View>
    </View>
  ) : <TradeAppLoading color={C.white} accessibilityLabel="Loading the vehicle" />;
  return desk ? <Page testID="complete-vehicle-page">{body}</Page>
    : <SafeAreaView edges={["top", "bottom"]} style={phone.frame}><PhoneHeader title="Condition and recon" back={toCar} /><View style={phone.page}>{body}</View></SafeAreaView>;
}

type Fields = ReturnType<typeof useSubmitFields>;
const entered = (f: Pick<Fields, "reconItems" | "panelPhotos"> & Parameters<typeof inspectionAnswers>[0]) =>
  JSON.stringify({ ...inspectionAnswers(f), reconditioning_items: f.reconItems, photos: Object.keys(f.panelPhotos) });

function Form({ car, toCar }: { car: Car; toCar: () => void }) {
  const desk = useDesk();
  const { width } = useWindowDimensions();
  const cols = desk ? (width >= 1240 ? 3 : 2) : width >= 600 ? 2 : 1;
  const fields = useSubmitFields();
  // The form opens with what is saved, before anything is drawn (review of #1537).
  const [saved] = useState(() => savedInspection(car));
  const [blank] = useState(() => entered({ ...fields, ...saved }));
  const [filled, setFilled] = useState(false);
  if (!filled) {
    setFilled(true);
    fields.setServiceHistory(saved.serviceHistory);
    fields.setLastServiceDate(saved.lastServiceDate);
    fields.setLastServiceMileage(saved.lastServiceMileage);
    fields.setFactoryWarrantyStatus(saved.factoryWarrantyStatus);
    fields.setMaintenancePlanStatus(saved.maintenancePlanStatus);
    fields.setServicePlanStatus(saved.servicePlanStatus);
    fields.setPaintEvidence(saved.paintEvidence);
    fields.setPaintQuality(saved.paintQuality);
    fields.setAccidentDamage(saved.accidentDamage);
    fields.setAccidentTypes(saved.accidentTypes);
    fields.setOverallCondition(saved.overallCondition);
    fields.setMarkedPanels(saved.markedPanels);
    fields.setReconItems(saved.reconItems);
    fields.setMileage(String(car.mileage ?? "")); // not asked here: the services are due by it (#1569)
  }
  const savedPhotos = useMemo(() => Object.fromEntries((car.panel_photo_ids ?? []).map((slot) => [slot, car.panel_photos?.[slot] ?? ""])), [car]);
  const { panelPhotos, reconItems, markedPanels } = fields;
  useHeldUploads(useMemo(() => [...Object.values(panelPhotos), ...reconItems.flatMap((r) => r.photos)], [panelPhotos, reconItems]));
  // Only the inspection steps are drawn and checked here: no catalogue, draft, photo step or submit behind them.
  const vm = { ...fields, ...usePhotosAndRecon(fields as Parameters<typeof usePhotosAndRecon>[0]) } as unknown as SubmitVehicleVM;
  const interval = useServiceInterval(car, (car.mileage ?? 0) >= SHORTEST_KM);
  const [step, setStep] = useState(1);
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const pageDialog = useDialog();
  const scroll = useRef<ScrollView>(null);

  const answers = inspectionAnswers(vm);
  const now = entered(fields);
  const changed = now !== blank;
  // What is missing, until something is answered.
  const [missing, setMissing] = useState<{ text: string; at: string } | null>(null);
  const setError = (text: string | null) => setMissing(text ? { text, at: now } : null);
  const unsaved = useRef(false);
  useEffect(() => { unsaved.current = changed; }, [changed]);
  useEffect(() => guardWork(() => unsaved.current), []);

  // While the one save is on its way nothing on the page can be changed or left: the steps are hidden, with their answers.
  const go = (n: number) => {
    if (inFlight.current) return;
    setError(null);
    setStep(n);
    scroll.current?.scrollTo?.({ y: 0, animated: false });
  };
  const stepError = (n: number) => vm.validateStep(RULE[n - 1]) ?? (n === 3 && !vm.overallCondition ? "Choose the overall condition." : null);
  const leave = async () => {
    if (inFlight.current) return;
    if (!changed || await pageDialog.confirm({ title: "Leave without saving?", message: "What you entered here is not kept.",
      confirmLabel: "Leave", cancelLabel: "Stay", destructive: true })) toCar();
  };
  const next = () => {
    const e = stepError(step);
    if (e) setError(e); else go(step + 1);
  };
  const save = async () => {
    for (const n of [1, 2, 3]) {
      const e = stepError(n);
      if (e) { setStep(n); setError(e); return; }
    }
    if (inFlight.current) return;
    if (vm.photosConverting) return setError("A photo is still being added. Try again in a moment.");
    inFlight.current = true;
    setSaving(true);
    setError(null);
    const generation = authGeneration();
    const recon = keptRecon(reconItems);
    try {
      const { told } = await sendWithUploads(inspectionPhotos(vm, recon), generation, (sent) => {
        const photos = sentInspectionPhotos({ panelPhotos, markedPanels }, recon, sent);
        return apiFetch(`/api/submissions/${encodeURIComponent(car.id)}/condition`, { method: "POST", generation, body: JSON.stringify({
          ...answers, ...photos, reconditioning_items: completedLines(reconItems, photos.reconditioning_items), revision: car.revision }) });
      });
      unsaved.current = false;
      toast.success("Condition and recon added", told ? `The ${told === 1 ? "dealer" : `${told} dealers`} who covered this vehicle will be told.` : undefined);
      toCar();
    } catch (e: any) {
      if (!e?.cancelled) toast.error("Couldn't save", e); // cancelled: the session changed, and nothing was sent
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };

  const sub = [car.name, car.reference].filter(Boolean).join(" · ");
  const body = (
    <>
      {saving ? <View role="status" style={{ gap: 12, alignItems: "center", paddingVertical: 48 }} testID="complete-saving">
        <TradeAppLoading color={C.white} accessibilityLabel="Saving" />
        <Text style={[TYPE.textMd, { color: C.white }]}>Saving the condition and recon…</Text>
      </View> : null}
      <View style={saving ? { display: "none" } : undefined}>
        {step === 1 ? <View style={{ gap: 16 }}><PanelMap vm={vm} desk={desk} savedPhotos={savedPhotos} /><ReconCosts vm={vm} narrow={!desk} /></View> : null}
        {step === 2 ? <StepService vm={vm} cols={cols} interval={interval} /> : null}
        {step === 3 ? <StepCondition vm={vm} cols={cols} /> : null}
        {missing?.at === now ? <Text role="alert" style={[TYPE.textSm, { color: C.red, marginTop: 12 }]} testID="complete-error">{missing.text}</Text> : null}
      </View>
    </>
  );
  const notNow = <Btn kind={desk ? undefined : "link"} small label="Not now" onPress={leave} disabled={saving} testID="complete-skip"
    style={desk ? undefined : { alignSelf: "center" }} />;
  const back = step > 1 ? <Btn label="Back" onPress={() => go(step - 1)} disabled={saving} testID="back" /> : <View />;
  const forward = step < 3 ? <Btn kind="primary" label="Continue" onPress={next} testID="continue" />
    : <Btn kind="primary" label={saving ? "Saving…" : "Save details"} onPress={() => void save()} disabled={saving} testID="complete-save" />;
  if (desk) {
    return (
      <Page testID="complete-vehicle-page">
        <PageHead title={LABELS[step - 1]} sub={`${sub} · Step ${step} of 3`} right={notNow} />
        <WizardSteps step={step as Step} go={go} labels={LABELS} />
        <View style={s.form}>
          <View key={step}>{body}</View>
          <View style={s.foot}>{back}{forward}</View>
        </View>
      </Page>
    );
  }
  return (
    <SafeAreaView edges={["top", "bottom"]} style={phone.frame}>
      <PhoneHeader title="Condition and recon" back={step > 1 ? () => go(step - 1) : leave} right={notNow} />
      <ScrollView ref={scroll} key={step} testID="complete-vehicle-page" automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled"
        contentContainerStyle={[phone.page, { paddingBottom: 24 }]}>
        <View>
          <Bars step={step as Step} labels={LABELS} />
          <Text accessibilityRole="header" style={[phone.title, { color: C.white }]}>{LABELS[step - 1]}</Text>
          <Text style={[TYPE.textMd, { color: C.sand, marginTop: 2 }]}>{`${sub} · Step ${step} of 3`}</Text>
        </View>
        {body}
        <View style={s.foot}>{back}{forward}</View>
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  form: { backgroundColor: C.ink, borderWidth: 1, borderColor: C.mist, borderRadius: radius.block, padding: 18 },
  foot: { flexDirection: "row", justifyContent: "space-between", gap: 12, paddingTop: 18, marginTop: 22, borderTopWidth: 1, borderTopColor: C.mist },
});
