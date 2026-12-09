import React, { useEffect, useRef, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { apiFetch } from "@/src/api";
import { FontGate, useWide } from "../auth/parts";
import { Btn, Panel } from "../ui";
import { PublicBar } from "../support/PublicBar";
import { TYPE } from "../fonts";
import { C, LAYOUT } from "../tokens";
import { draftCommand, errorMessage, forgetCapability, initialForm, keepCapability, loadCapability } from "./draft";
import { DESCRIPTIONS, firstInvalidStep, Form, Key, STEPS, STEP_KEYS, submission, validate } from "./model";
import { OnboardingStep } from "./steps";

function Wizard() {
  const router = useRouter();
  const wide = useWide();
  const { ref } = useLocalSearchParams<{ ref?: string }>();
  const referral = Array.isArray(ref) ? ref[0] : ref || "";
  const [form, setForm] = useState<Form>(() => initialForm(referral));
  const [token, setToken] = useState("");
  const [revision, setRevision] = useState(0);
  const [step, setStep] = useState(0);
  const [snapshot, setSnapshot] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [resumeWarning, setResumeWarning] = useState(false);
  const [reference, setReference] = useState("");
  const [reveal, setReveal] = useState(false);
  const [touched, setTouched] = useState<Set<Key>>(new Set());
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const inFlight = useRef(false);
  const initialised = useRef(false);
  const scroll = useRef<ScrollView>(null);
  const current = JSON.stringify({ form, step });
  const dirty = !!token && snapshot !== current;
  const problems = validate(form);

  async function finish(id: string) {
    setReference(id);
    setToken("");
    setForm(initialForm(""));
    await forgetCapability();
  }
  async function load() {
    setBusy(true);
    setError("");
    try {
      const stored = token || await loadCapability();
      if (!stored) return;
      const d = await draftCommand({ action: "read", token: stored });
      if (d.submitted && d.reference) { await finish(d.reference); return; }
      setToken(stored);
      setRevision(d.revision); setForm(d.data); setStep(d.step);
      setSnapshot(JSON.stringify({ form: d.data, step: d.step })); setSaveError(""); setReveal(false); setTouched(new Set());
    } catch (e: any) {
      if (e?.status === 404) {
        await forgetCapability(); setToken(""); setForm(initialForm(referral)); setStep(0);
        setError("Your previous draft expired. You can start a new application.");
      } else setError(errorMessage(e));
    } finally { setLoaded(true); setBusy(false); }
  }
  useEffect(() => {
    if (!initialised.current) { initialised.current = true; void load(); }
    // The initial referral is intentionally only used on a new draft.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function start() {
    if (busy || inFlight.current) return;
    inFlight.current = true; setBusy(true); setError("");
    try {
      const d = await draftCommand({ action: "start", data: initialForm(referral) });
      if (!d.token) throw new Error("A draft could not be created.");
      setToken(d.token); setRevision(d.revision); setForm(d.data); setStep(d.step);
      setSnapshot(JSON.stringify({ form: d.data, step: d.step }));
      setResumeWarning(!(await keepCapability(d.token)));
    } catch (e) { setError(errorMessage(e)); }
    finally { inFlight.current = false; setBusy(false); }
  }

  async function save() {
    if (!token || !dirty || busy || inFlight.current) return;
    inFlight.current = true; setSaving(true); setSaveError("");
    try {
      const d = await draftCommand({ action: "save", token, revision, data: form, step });
      if (d.submitted && d.reference) { await finish(d.reference); return; }
      setRevision(d.revision); setSnapshot(current);
    } catch (e) { setSaveError(errorMessage(e)); }
    finally { inFlight.current = false; setSaving(false); }
  }
  useEffect(() => {
    if (!dirty || busy || saving || saveError) return;
    const timer = setTimeout(() => { void save(); }, 700);
    return () => clearTimeout(timer);
    // A save completing while the form has changed schedules the next snapshot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, token, revision, snapshot, busy, saving, saveError]);

  const set = <K extends Key>(key: K, value: Form[K]) => {
    setForm((f) => ({ ...f, [key]: value,
      ...(key === "vat_registered" && value !== "yes" ? { vat_no: "" } : {}),
      ...(key === "entity_type" && value === "sole_proprietor" ? { company_reg_no: "" } : {}) }));
    setError("");
    setSaveError("");
  };
  const mark = (k: Key) => setTouched((prev) => new Set([...prev, k]));
  const go = (n: number) => { setStep(n); setReveal(false); setError(""); scroll.current?.scrollTo({ y: 0, animated: false }); };
  const next = () => {
    if (STEP_KEYS[step].some((k) => problems[k])) { setReveal(true); setError("Complete the highlighted fields to continue."); return; }
    go(step + 1);
  };
  async function send() {
    if (busy || saving || inFlight.current || !token) return;
    const first = firstInvalidStep(problems);
    if (first >= 0) { go(first); setReveal(true); setError("Complete the highlighted fields before submitting."); return; }
    inFlight.current = true; setBusy(true); setError("");
    try {
      const result = await apiFetch("/api/access-requests", { method: "POST", body: JSON.stringify(submission(form, token, revision)) });
      if (!result?.reference) throw new Error("The application reference is missing. Please retry.");
      await finish(result.reference);
    } catch (e) { setError(errorMessage(e)); }
    finally { inFlight.current = false; setBusy(false); }
  }
  async function discard() {
    if (busy || saving || inFlight.current) return;
    inFlight.current = true; setBusy(true); setError("");
    try {
      const d = await draftCommand({ action: "discard", token });
      if (d.submitted && d.reference) { await finish(d.reference); return; }
      await forgetCapability();
      setToken(""); setForm(initialForm(referral)); setStep(0); setConfirmDiscard(false); setSaveError(""); setReveal(false); setTouched(new Set());
    } catch (e) { setError(errorMessage(e)); }
    finally { inFlight.current = false; setBusy(false); }
  }

  const paragraph = (s: string) => <Text style={[TYPE.textMd, { color: C.sand }]}>{s}</Text>;
  const alert = (s: string) => <Text accessibilityRole="alert" style={[TYPE.textSm, { color: C.red }]}>{s}</Text>;
  const signedOutBar = <Btn small label="Sign in" onPress={() => router.replace("/(auth)/login")} disabled={busy} />;
  return <SafeAreaView edges={["top"]} style={{ flex: 1, backgroundColor: C.void }}>
    <PublicBar signedOut right={signedOutBar} />
    <ScrollView ref={scroll} contentContainerStyle={{ paddingHorizontal: wide ? LAYOUT.gutterDesk : LAYOUT.gutter, paddingTop: 28, paddingBottom: 48 }}
      keyboardShouldPersistTaps="handled">
      <View style={{ maxWidth: 1040, width: "100%", flexDirection: wide ? "row" : "column", gap: 24, alignItems: "flex-start" }}>
        <View style={{ gap: 12, width: wide ? 300 : "100%" }}>
          <Text accessibilityRole="header" style={[TYPE.displayMd, { color: C.white }]}>Dealer onboarding</Text>
          {paragraph("Join TradeApp's verified South African dealer network. Your application is reviewed before access is enabled.")}
          {token ? <>
            <View accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: STEPS.length, now: step + 1 }} style={{ flexDirection: "row", gap: 4, marginTop: 6 }}>
              {STEPS.map((_, i) => <View key={i} style={{ flex: 1, height: 4, borderRadius: 2, backgroundColor: i <= step ? C.white : C.mist }} />)}
            </View>
            <Text style={[TYPE.textSm, { color: C.sand }]}>Step {step + 1} of {STEPS.length}</Text>
            {wide && STEPS.map((name, i) => <Text key={name} style={[TYPE.textSm, { color: i === step ? C.white : C.sand }]}>{i + 1}. {name}</Text>)}
            <Text accessibilityLiveRegion="polite" style={[TYPE.textSm, { color: saveError ? C.red : C.sand }]}>
              {saving ? "Saving…" : saveError ? "Draft not saved" : dirty ? "Unsaved changes" : "Draft saved"}
            </Text>
            {resumeWarning && paragraph("Draft saved on the server, but this device couldn't store its resume key. Keep this page open.")}
          </> : null}
        </View>
        <Panel style={{ width: wide ? undefined : "100%", flex: wide ? 1 : undefined, minWidth: 0, gap: 16 }}>
          {reference ? <>
            <Text accessibilityRole="header" style={[TYPE.displayMd, { color: C.white }]}>Application received</Text>
            {paragraph("Our team will review your dealership information and contact you about verification, supporting documents and account activation. You don't need to submit again.")}
            <Text selectable style={[TYPE.textSm, { color: C.sand }]}>Reference: {reference}</Text>
            <Btn kind="primary" label="Back to sign in" onPress={() => router.replace("/(auth)/login")} />
          </> : !token ? <>
            <Text accessibilityRole="header" style={[TYPE.displayMd, { color: C.white }]}>Get started</Text>
            {paragraph("Have your business registration details, address and contact information handy. You can resume your saved application on this device for up to seven days.")}
            {error ? alert(error) : null}
            {loaded && error && <Btn label="Retry loading saved draft" disabled={busy} onPress={load} />}
            <Btn kind="primary" label={busy || !loaded ? "Loading…" : "Start application"} disabled={busy || !loaded || (!!error && !error.includes("expired"))} onPress={start} />
          </> : <>
            <Text accessibilityRole="header" style={[TYPE.displayMd, { color: C.white }]}>{STEPS[step]}</Text>
            {paragraph(DESCRIPTIONS[step])}
            <OnboardingStep form={form} set={set} step={step} problems={problems} touched={touched} mark={mark} reveal={reveal}
              disabled={busy} wide={wide} edit={go} openPrivacy={() => router.push("/privacy" as never)} />
            {error ? alert(error) : null}
            {saveError ? <View style={{ gap: 8 }}>{alert(saveError)}
              <Btn small label="Retry save" disabled={saving || busy} onPress={save} />
              <Btn small label="Reload saved draft (discard unsaved edits)" disabled={saving || busy} onPress={load} />
            </View> : null}
            <View style={{ flexDirection: "row", gap: 10, flexWrap: "wrap" }}>
              {step > 0 && <Btn label="Back" onPress={() => go(step - 1)} disabled={busy} />}
              <Btn kind="primary" label={busy ? "Submitting…" : step === 5 ? "Submit application" : "Continue"}
                onPress={step === 5 ? send : next} disabled={busy || (step === 5 && (saving || !!saveError))} />
            </View>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              <Btn small label={saving ? "Saving…" : "Save draft"} disabled={saving || busy || !dirty} onPress={save} />
              <Btn small label="Discard draft" disabled={busy || saving} onPress={() => setConfirmDiscard(true)} />
            </View>
            {confirmDiscard && <View style={{ gap: 8 }}>{paragraph("Delete the current application draft? You will need to start again.")}
              <Btn label="Keep application" onPress={() => setConfirmDiscard(false)} disabled={busy} />
              <Btn label="Discard application" onPress={discard} disabled={busy || saving} />
            </View>}
          </>}
        </Panel>
      </View>
    </ScrollView>
  </SafeAreaView>;
}

export function DealerOnboarding() { return <FontGate><Wizard /></FontGate>; }
