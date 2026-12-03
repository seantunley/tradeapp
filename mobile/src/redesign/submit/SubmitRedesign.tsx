/**
 * Submit (03, prototype #5a): the four steps with the rail and live summary on the desktop, stacked on the phone (owner's
 * decision, 3 December 2026). Form state, drafts and sending are the existing useSubmitVehicle; this draws it anew.
 * Opened from Get cover with ?link=ID (the phone scanned the disc), ?reg=&vin= (typed in) or ?draft=ID.
 */
import React, { useEffect, useRef, useState } from "react";
import { Alert, Platform, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { SubmitDealershipPicker, submitDealershipId } from "@/src/features/groups/DealershipSwitcher";
import { useSubmitVehicle, type SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import { body, heading } from "../fonts";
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

/** Fill the form from Get cover's link: the disc the phone scanned, or the registration and VIN typed in. */
function useEntry(vm: SubmitVehicleVM) {
  const { link, reg, vin } = useLocalSearchParams<{ link?: string; reg?: string; vin?: string }>();
  const typed = `${reg ?? ""}|${vin ?? ""}`;
  const [seeded, setSeeded] = useState("|");
  if (typed !== seeded) {
    setSeeded(typed);
    if (reg) vm.setManualLicenseNumber(reg.toUpperCase());
    if (vin) vm.setVin(vin.toUpperCase());
  }
  // The link's disc is applied once, by the latest run only (#239): a reply that arrives after the link changed, the
  // screen closed or the effect re-ran is dropped, and the link is consumed (its disc deleted, #238) once applied.
  const applied = useRef<string | null>(null);
  const { applyLicenseDiskParsed: apply, setLicenseDisk } = vm;
  useEffect(() => {
    if (!link || applied.current === link) return;
    let live = true;
    apiFetch(`/api/scan-links/${link}`).then((r: any) => {
      const d = r?.disc;
      if (!live || !d || applied.current === link) return;
      applied.current = link;
      if (d.license_disk_data) setLicenseDisk(d.license_disk_data);
      apply({ raw: d.license_disk_data ?? "", tokens: [], licenseNumber: d.license_number, vin: d.vin, engineNo: d.engine_number,
        registerNumber: d.register_number, expiryDate: d.disc_expiry, make: d.make, model: d.model, colour: d.colour });
      apiFetch(`/api/scan-links/${link}`, { method: "DELETE" }).catch(() => {});
    }).catch(() => { if (live) toast.warning("That scan link has expired", "Enter the details yourself or send a new link."); });
    return () => { live = false; };
  }, [link, apply, setLicenseDisk]);
}

function confirmReset(yes: () => void) {
  const text = "Clear every field and start again?";
  if (Platform.OS === "web") { if (window.confirm(text)) yes(); return; }
  Alert.alert("Reset", text, [{ text: "Cancel", style: "cancel" }, { text: "Reset", style: "destructive", onPress: yes }]);
}

export function SubmitRedesign() {
  const vm = useSubmitVehicle({ seekingCover: true });
  const cat = useCatalogue(vm);
  useEntry(vm);
  const t = useTokens();
  const router = useRouter();
  const { width } = useWindowDimensions();
  const wide = Platform.OS === "web" && width >= COLUMN.wideFrom;
  const cols = wide ? 3 : width >= 560 ? 2 : 1;
  const [step, setStep] = useState<Step>(1);
  const [sentModel, setSentModel] = useState<string | null>(null);
  const [forId, setForId] = useState(submitDealershipId);

  const scroller = useRef<ScrollView>(null);
  const go = (n: Step) => { vm.setError(null); setStep(n); scroller.current?.scrollTo({ y: 0, animated: false }); };
  const stepError = (n: Step) => vm.validateStep(n)
    ?? (n === 1 && !vm.bodyType ? "Choose the body type." : null)
    ?? (n === 3 && !vm.unseen && !vm.overallCondition ? "Choose the overall condition." : null);
  const next = () => { const e = stepError(step); if (e) vm.setError(e); else go((step + 1) as Step); };
  const submit = () => {
    for (const n of [1, 2, 3, 4] as Step[]) {
      const e = stepError(n);
      if (e) { go(n); vm.setError(e); return; }
    }
    setSentModel(vm.model);
    vm.handleSubmit();
  };
  const home = wide ? "/get-cover" : "/";
  const save = async () => { await vm.saveAsDraft(); setStep(1); };
  const reset = () => confirmReset(() => { vm.resetForm(); setStep(1); });

  const footer = (
    <View style={[s.foot, { borderTopColor: t.divider }]}>
      {step > 1 ? <Btn label="Back" onPress={() => go((step - 1) as Step)} style={s.back} testID="back" /> : null}
      <View style={{ flex: 1 }} />
      {step < 4 ? (
        <Btn kind="primary" size={16} label="Continue" onPress={next} style={s.next} testID="continue" />
      ) : (
        <Btn kind="primary" size={16} label={vm.submitting ? "Submitting…" : "Submit for valuation"} onPress={submit} disabled={vm.submitting} style={s.next} testID="submit" />
      )}
    </View>
  );
  const form = (
    <>
      <SubmitDealershipPicker onChoose={setForId} />
      <View>
        <Label style={{ letterSpacing: 1.32 }}>{`Step ${step} of 4`}</Label>
        <Text style={[heading(600), { fontSize: 32, lineHeight: 35.84, letterSpacing: -0.48, marginTop: 2, color: t.text }]}>{STEPS[step - 1]}</Text>
      </View>
      {step === 1 ? <StepVehicle vm={vm} cat={cat} cols={cols} forId={forId} /> : null}
      {step === 2 ? <StepService vm={vm} cols={cols} /> : null}
      {step === 3 ? <StepCondition vm={vm} cols={cols} /> : null}
      {step === 4 ? <StepRecon vm={vm} narrow={cols === 1} /> : null}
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
});
