import React, { useEffect, useRef, useState } from "react";
import { Animated, KeyboardAvoidingView, Platform, ScrollView, Text, View } from "react-native";
import { useReduceMotion } from "../useReduceMotion";
import { useLocalSearchParams, useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { apiFetch } from "@/src/api";
import { FontGate, useWide } from "../auth/parts";
import { Btn, Panel } from "../ui";
import { PublicBar } from "../support/PublicBar";
import { TYPE } from "../fonts";
import { C, LAYOUT } from "../tokens";
import { draftCommand, errorMessage, forgetCapability, initialForm, keepCapability, loadCapability } from "./draft";
import { DESCRIPTIONS, firstInvalidStep, Form, Key, STEPS, STEP_KEYS, requiredProgress, submission, validate } from "./model";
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
  const [resumeChoice, setResumeChoice] = useState(false);
  const [loadBlocked, setLoadBlocked] = useState(false);
  const [transitioning, setTransitioning] = useState(false);
  const reduceMotion = useReduceMotion();
  const opacity = useRef(new Animated.Value(1)).current;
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
  async function load(offerResume = false) {
    setBusy(true);
    setError(""); setLoadBlocked(false);
    try {
      const stored = token || await loadCapability();
      if (!stored) return;
      const d = await draftCommand({ action: "read", token: stored });
      if (d.submitted && d.reference) { await finish(d.reference); return; }
      setToken(stored);
      setRevision(d.revision); setForm(d.data); setStep(d.step);
      setSnapshot(JSON.stringify({ form: d.data, step: d.step })); setSaveError(""); setReveal(false); setTouched(new Set()); setResumeChoice(offerResume);
    } catch (e: any) {
      if (e?.status === 404) {
        await forgetCapability(); setToken(""); setForm(initialForm(referral)); setStep(0);
        setError("Your previous draft expired. You can start a new application.");
      } else { setLoadBlocked(true); setError(errorMessage(e)); }
    } finally { setLoaded(true); setBusy(false); }
  }
  useEffect(() => {
    if (!initialised.current) { initialised.current = true; void load(true); }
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

  async function save(target = step): Promise<boolean> {
    if (!token || busy || inFlight.current) return false;
    const savedSnapshot = JSON.stringify({ form, step: target });
    if (savedSnapshot === snapshot) return true;
    inFlight.current = true; setSaving(true); setSaveError("");
    try {
      const d = await draftCommand({ action: "save", token, revision, data: form, step: target });
      if (d.submitted && d.reference) { await finish(d.reference); return false; }
      setRevision(d.revision); setSnapshot(savedSnapshot); return true;
    } catch (e) { setSaveError(errorMessage(e)); return false; }
    finally { inFlight.current = false; setSaving(false); }
  }
  useEffect(() => {
    if (!dirty || busy || saving || saveError || resumeChoice || transitioning) return;
    const timer = setTimeout(() => { void save(); }, 700);
    return () => clearTimeout(timer);
    // A save completing while the form has changed schedules the next snapshot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, token, revision, snapshot, busy, saving, saveError, resumeChoice, transitioning]);

  const set = <K extends Key>(key: K, value: Form[K]) => {
    setForm((f) => ({ ...f, [key]: value,
      ...(key === "vat_registered" && value !== "yes" ? { vat_no: "" } : {}),
      ...(key === "entity_type" && value === "sole_proprietor" ? { company_reg_no: "" } : {}) }));
    setError("");
    setSaveError("");
  };
  const mark = (k: Key) => setTouched((prev) => new Set([...prev, k]));
  const go = (n: number) => { setStep(n); setReveal(false); setError(""); scroll.current?.scrollTo({ y: 0, animated: false }); };
  useEffect(() => {
    opacity.setValue(reduceMotion ? 1 : 0.7);
    const animation = Animated.timing(opacity, { toValue: 1, duration: reduceMotion ? 0 : 170, useNativeDriver: Platform.OS !== "web" });
    animation.start(); return () => animation.stop();
  }, [step, reduceMotion, opacity]);
  async function navigate(n: number) {
    if (busy || saving || transitioning || inFlight.current) return;
    setTransitioning(true);
    try { if (await save(n)) go(n); } finally { setTransitioning(false); }
  }
  const next = () => {
    if (STEP_KEYS[step].some((k) => problems[k])) { setReveal(true); setError("Complete the highlighted fields to continue."); return; }
    void navigate(step + 1);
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
      setToken(""); setForm(initialForm(referral)); setStep(0); setConfirmDiscard(false); setResumeChoice(false); setSaveError(""); setReveal(false); setTouched(new Set());
    } catch (e) { setError(errorMessage(e)); }
    finally { inFlight.current = false; setBusy(false); }
  }

  const paragraph = (s: string) => <Text style={[TYPE.textMd, { color: C.sand }]}>{s}</Text>;
  const alert = (s: string) => <Text accessibilityRole="alert" style={[TYPE.textSm, { color: C.red }]}>{s}</Text>;
  const signedOutBar = <Btn small label="Sign in" onPress={() => router.replace("/(auth)/login")} disabled={busy} />;
  const actionsDisabled = busy || saving || transitioning;
  const actions = <View style={{ flexDirection: "row", gap: 10, alignItems: "center" }}>
    {step > 0 && <Btn label="Back" onPress={() => { void navigate(step - 1); }} disabled={actionsDisabled} />}
    <Btn style={{ flex: 1 }} kind="primary" label={busy ? "Submitting…" : transitioning ? "Saving…" : step === 5 ? "Submit application" : step === 3 ? "I’ll upload later" : "Continue"}
      onPress={step === 5 ? send : next} disabled={actionsDisabled || (step === 5 && !!saveError)} />
  </View>;
  return <SafeAreaView edges={["top", "bottom"]} style={{ flex: 1, backgroundColor: C.void }}>
    <PublicBar signedOut right={signedOutBar} />
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
    <ScrollView ref={scroll} contentContainerStyle={{ paddingHorizontal: wide ? LAYOUT.gutterDesk : LAYOUT.gutter, paddingTop: 28, paddingBottom: 48 }}
      keyboardShouldPersistTaps="handled">
      <View style={{ maxWidth: 1040, width: "100%", flexDirection: wide ? "row" : "column", gap: 24, alignItems: "flex-start" }}>
        <View style={{ gap: 12, width: wide ? 300 : "100%" }}>
          <Text accessibilityRole="header" style={[TYPE.displayMd, { color: C.white }]}>Dealer onboarding</Text>
          {paragraph("Join TradeApp's verified South African dealer network. Your application is reviewed before access is enabled.")}
          {token && !resumeChoice ? <>
            <View accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: STEPS.length, now: step + 1 }} style={{ flexDirection: "row", gap: 4, marginTop: 6 }}>
              {STEPS.map((_, i) => <View key={i} style={{ flex: 1, height: 4, borderRadius: 2, backgroundColor: i <= step ? C.white : C.mist }} />)}
            </View>
            <Text style={[TYPE.textSm, { color: C.sand }]}>Step {step + 1} of {STEPS.length} · {requiredProgress(form)}% of required details complete</Text>
            {wide && STEPS.map((name, i) => <View key={name} style={{ flexDirection: "row", alignItems: "center", gap: 12 }}><View style={{ width: 30, height: 30, borderRadius: 15, borderWidth: 1, borderColor: i === step ? C.white : C.mist, backgroundColor: i === step ? C.white : C.ink, alignItems: "center", justifyContent: "center" }}><Text style={[TYPE.textSm, { color: i === step ? C.void : C.sand }]}>{i + 1}</Text></View><Text accessibilityState={{ selected: i === step }} style={[TYPE.textSm, { flex: 1, color: i === step ? C.white : C.sand }]}>{name}</Text></View>)}
            <Text accessibilityLiveRegion="polite" style={[TYPE.textSm, { color: saveError ? C.red : C.sand }]}>
              {saving ? "Saving securely…" : saveError ? "Not saved — retry when connected" : dirty ? "Changes waiting to save" : "✓ Draft saved"}
            </Text>
            {resumeWarning && paragraph("Draft saved on the server, but this device couldn't store its resume key. Keep this page open.")}
          </> : null}
        </View>
        <Panel style={{ width: wide ? undefined : "100%", flex: wide ? 1 : undefined, minWidth: 0, gap: 16 }}>
          {reference ? <>
            <Text accessibilityRole="header" style={[TYPE.displayMd, { color: C.white }]}>Application received</Text>
            {paragraph("Our team will review your dealership information and contact you about verification, supporting documents and account activation. You don't need to submit again.")}
            <Text style={[TYPE.textMd, { color: C.white }]}>Save your application reference</Text>
            <Text selectable style={[TYPE.textMd, { color: C.white }]}>{reference}</Text>
            {paragraph("1. Application review  ·  2. Verification  ·  3. Account activation")}
            <Btn kind="primary" label="Back to sign in" onPress={() => router.replace("/(auth)/login")} />
          </> : resumeChoice ? <>
            <Text accessibilityRole="header" style={[TYPE.displayMd, { color: C.white }]}>Welcome back</Text>
            {paragraph("A saved application is available on this device. Resume where you left off, or discard it and start again.")}
            {error ? alert(error) : null}
            <Btn kind="primary" label="Continue your application" disabled={busy} onPress={() => setResumeChoice(false)} />
            <Btn label="Start a new application" disabled={busy} onPress={() => setConfirmDiscard(true)} />
            {confirmDiscard && <View style={{ gap: 8 }}>{paragraph("Starting again deletes the saved draft.")}<Btn kind="danger" label="Discard saved draft" disabled={busy} onPress={discard} /><Btn label="Keep draft" onPress={() => setConfirmDiscard(false)} disabled={busy} /></View>}
          </> : !token ? <>
            <Text accessibilityRole="header" style={[TYPE.displayMd, { color: C.white }]}>Welcome to TradeApp</Text>
            {paragraph("Complete six short steps with your contact, business and dealership details. Have your registration and trading address handy. You can resume a saved application on this device for up to seven days.")}
            {error ? alert(error) : null}
            {loaded && loadBlocked && <Btn label="Retry loading saved draft" disabled={busy} onPress={() => { void load(true); }} />}
            <Btn kind="primary" label={busy || !loaded ? "Loading…" : "Start application"} disabled={busy || !loaded || loadBlocked} onPress={start} />
          </> : <>
            <Animated.View style={{ opacity, gap: 16 }}>
            <Text accessibilityRole="header" style={[TYPE.displayMd, { color: C.white }]}>{STEPS[step]}</Text>
            {paragraph(DESCRIPTIONS[step])}
            <OnboardingStep form={form} set={set} step={step} problems={problems} touched={touched} mark={mark} reveal={reveal}
              disabled={busy || transitioning} wide={wide} edit={(n) => { void navigate(n); }} openPrivacy={() => router.push("/privacy" as never)} />
            </Animated.View>
            {error ? alert(error) : null}
            {saveError ? <View style={{ gap: 8 }}>{alert(saveError)}
              <Btn small label="Retry save" disabled={saving || busy} onPress={() => { void save(); }} />
              <Btn small label="Reload saved draft (discard unsaved edits)" disabled={saving || busy} onPress={() => { void load(); }} />
            </View> : null}
            {wide && actions}
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              <Btn small label={saving ? "Saving…" : "Save draft"} disabled={saving || busy || !dirty} onPress={() => { void save(); }} />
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
    {!wide && token && !resumeChoice && !reference ? <View style={{ paddingHorizontal: LAYOUT.gutter, paddingVertical: 12, borderTopWidth: 1, borderColor: C.mist, backgroundColor: C.void }}>{actions}</View> : null}
    </KeyboardAvoidingView>
  </SafeAreaView>;
}

export function DealerOnboarding() { return <FontGate><Wizard /></FontGate>; }
