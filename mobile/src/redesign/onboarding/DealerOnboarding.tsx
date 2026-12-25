import React, { useEffect, useRef, useState } from "react";
import { Animated, KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, View, useWindowDimensions } from "react-native";
import { useReduceMotion } from "../useReduceMotion";
import { useLocalSearchParams, useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { apiFetch } from "@/src/api";
import { saveRun } from "@/src/utils/saveRun";
import { FontGate, useWide } from "../auth/parts";
import { Btn } from "../ui";
import { LinearGradient } from "expo-linear-gradient";
import { useSecurityCheck } from "../auth/securityCheck";
import { ApplicationBar, ContinueButton, Progress, Showroom, s } from "./Showroom";
import { body, TYPE } from "../fonts";
import { C } from "../tokens";
import { documentSummary, draftCommand, errorMessage, forgetCapability, initialForm, keepCapability, loadCapability, forgetHash, readGrant, sameEmail, type UploadedDocument } from "./draft";
import { ContinueElsewhere, EmailConfirm } from "./EmailTools";
import { DocumentsStep } from "./DocumentsStep";
import { DESCRIPTIONS, firstInvalidStep, Form, Key, STEPS, STEP_KEYS, submission, validate } from "./model";
import { OnboardingStep } from "./steps";

const AUTOSAVE_DELAY_MS = 5000;
const revisionConflict = (e: unknown) => e instanceof Error && "status" in e && e.status === 409;

function Wizard() {
  const router = useRouter();
  const wide = useWide();
  const { width, height } = useWindowDimensions();
  const [editing, setEditing] = useState(false);
  const [conflict, setConflict] = useState(false);
  const { ref } = useLocalSearchParams<{ ref?: string }>();
  const referral = Array.isArray(ref) ? ref[0] : ref || "";
  const [form, setForm] = useState<Form>(() => initialForm(referral));
  const [token, setToken] = useState("");
  const [revision, setRevision] = useState(0);
  const [saves] = useState(saveRun); // a save whose answer was lost doesn't block the next (#1499)
  const [step, setStep] = useState(0);
  const [snapshot, setSnapshot] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [resumeChoice, setResumeChoice] = useState(false);
  const [loadBlocked, setLoadBlocked] = useState(false);
  const [transitioning, setTransitioning] = useState(false);
  const reduceMotion = useReduceMotion();
  const [opacity] = useState(() => new Animated.Value(1));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [resumeWarning, setResumeWarning] = useState(false);
  const [reference, setReference] = useState("");
  const [reveal, setReveal] = useState(false);
  const [touched, setTouched] = useState<Set<Key>>(new Set());
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [documents, setDocuments] = useState<UploadedDocument[]>([]);
  const [documentsAvailable, setDocumentsAvailable] = useState(false);
  const [uploading, setWorking] = useState(false);
  // #727: whether the server asks for a confirmed email address, and the address confirmed (case aside)
  const [emailCheck, setEmailCheck] = useState(false);
  const [verifiedEmail, setVerifiedEmail] = useState("");
  const [receipt, setReceipt] = useState(false);
  const inFlight = useRef(false);
  const initialised = useRef(false);
  const [purchase, setPurchase] = useState(() => readGrant("purchase"));
  const scroll = useRef<ScrollView>(null);
  const current = JSON.stringify({ form, step });
  const check = useSecurityCheck("access_request",
    loaded && !loadBlocked && !reference && !resumeChoice && (!token || step === STEPS.length - 1),
    token ? "access_request" : "onboarding");
  const dirty = !!token && snapshot !== current;
  const problems = validate(form);

  async function finish(id: string, emailed = false) {
    setReference(id);
    setReceipt(emailed);
    scroll.current?.scrollTo({ y: 0, animated: false });
    setToken("");
    setForm(initialForm(""));
    setDocuments([]);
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
      setConflict(false); setEditing(false); setConfirmDiscard(false);
      setToken(stored);
      scroll.current?.scrollTo({ y: 0, animated: false });
      setRevision(d.revision); setForm(d.data); setStep(d.step);
      setDocuments(d.documents || []); setDocumentsAvailable(!!d.documents_available);
      setEmailCheck(!!d.email_verification); setVerifiedEmail(d.verified_email || "");
      setSnapshot(JSON.stringify({ form: d.data, step: d.step })); setSaveError(""); setReveal(false); setTouched(new Set()); setResumeChoice(offerResume);
    } catch (e: any) {
      if (e?.status === 404) {
        await forgetCapability(); setToken(""); setForm(initialForm(referral)); setStep(0); setDocuments([]);
        setConflict(false); setResumeChoice(false); setConfirmDiscard(false); setSaveError(""); setEditing(false);
        setError("Your previous draft expired. You can start a new application.");
      } else { setLoadBlocked(true); setError(errorMessage(e)); }
    } finally { setLoaded(true); setBusy(false); }
  }
  /** A link from the email "Continue your application" (#727): its one-time secret moves the draft to this device,
   *  which keeps the draft's new capability; the device it was started on can no longer change it. */
  async function openResumed(d: Awaited<ReturnType<typeof draftCommand>>) {
    if (!d.token) throw new Error("The application could not be opened. Ask for a new link.");
    setToken(d.token); setRevision(d.revision); setForm(d.data); setStep(d.step);
    setDocuments(d.documents || []); setDocumentsAvailable(!!d.documents_available);
    setEmailCheck(!!d.email_verification); setVerifiedEmail(d.verified_email || "");
    setSnapshot(JSON.stringify({ form: d.data, step: d.step })); setResumeChoice(false);
    setLoaded(true);
    setResumeWarning(!(await keepCapability(d.token)));
  }
  async function resumeFailed(e: any) {
    const why = e?.status === 404
      ? "This link has run out or was already used. Ask for a new one from the device where you started, or start a new application."
      : errorMessage(e);
    await load(true);  // a draft already on this device is still offered
    setError(why);
  }
  /** Runs from the mount effect: every state change is in the promise's callbacks (react-hooks/set-state-in-effect). */
  function resumeFromLink(grant: string) {
    return draftCommand({ action: "resume", grant }).then(openResumed).catch(resumeFailed);
  }
  useEffect(() => {
    if (!initialised.current) {
      initialised.current = true;
      const grant = readGrant("resume");
      forgetHash();
      void Promise.resolve(grant).then((g) => (g ? resumeFromLink(g) : load(true)));
    }
    // The initial referral is intentionally only used on a new draft.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function start() {
    if (busy || inFlight.current || !check.ready) return;
    inFlight.current = true; setBusy(true); setError("");
    try {
      const d = await draftCommand({ action: "start", data: initialForm(referral), grant: purchase || undefined }, check.headers);
      if (!d.token) throw new Error("A draft could not be created.");
      setPurchase("");
      setEditing(false); setConflict(false);
      setToken(d.token); setRevision(d.revision); setForm(d.data); setStep(d.step);
      setDocuments(d.documents || []); setDocumentsAvailable(!!d.documents_available);
      setEmailCheck(!!d.email_verification); setVerifiedEmail("");
      setSnapshot(JSON.stringify({ form: d.data, step: d.step }));
      setResumeWarning(!(await keepCapability(d.token)));
    } catch (e) { actionError(e); }
    finally { check.reset(); inFlight.current = false; setBusy(false); }
  }

  async function save(target = step): Promise<boolean> {
    if (!token || busy || inFlight.current || conflict) return false;
    const savedSnapshot = JSON.stringify({ form, step: target });
    if (savedSnapshot === snapshot) return true;
    inFlight.current = true; setSaving(true); setSaveError("");
    try {
      const d = await draftCommand({ action: "save", token, revision, data: form, step: target }, saves.next());
      saves.answered();
      if (d.submitted && d.reference) { await finish(d.reference); return false; }
      setRevision(d.revision); setSnapshot(savedSnapshot); return true;
    } catch (e) {
      if (revisionConflict(e)) actionError(e);
      else setSaveError(errorMessage(e));
      return false;
    }
    finally { inFlight.current = false; setSaving(false); }
  }
  useEffect(() => {
    if (!dirty || busy || saving || saveError || conflict || resumeChoice || transitioning) return;
    const timer = setTimeout(() => { void save(); }, AUTOSAVE_DELAY_MS);
    return () => clearTimeout(timer);
    // A save completing while the form has changed schedules the next snapshot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, token, revision, snapshot, busy, saving, saveError, conflict, resumeChoice, transitioning]);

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
  async function navigate(n: number, returning = false) {
    if (busy || saving || transitioning || uploading || inFlight.current || conflict) return;
    setTransitioning(true);
    try { if (await save(n)) { setEditing(returning); go(n); } } finally { setTransitioning(false); }
  }
  const next = () => {
    if (STEP_KEYS[step].some((k) => problems[k])) { setReveal(true); setError("Complete the highlighted fields to continue."); scroll.current?.scrollTo({ y: 0, animated: !reduceMotion }); return; }
    void navigate(editing ? 5 : step + 1);
  };
  function actionError(e: unknown) {
    if (revisionConflict(e)) {
      setConflict(true);
      setSaveError("");
      setConfirmDiscard(false);
    }
    setError(errorMessage(e));
  }
  async function send() {
    if (busy || saving || uploading || inFlight.current || !token || !check.ready || conflict) return;
    const first = firstInvalidStep(problems);
    if (first >= 0) { setEditing(true); go(first); setReveal(true); setError("Complete the highlighted fields before submitting."); return; }
    if (emailCheck && !sameEmail(verifiedEmail, form.email)) {
      setEditing(true); go(0); setError("Confirm your email address with the code we email you, then send the application."); return;
    }
    inFlight.current = true; setBusy(true); setError("");
    try {
      const result = await apiFetch("/api/access-requests", { method: "POST", headers: check.headers, body: JSON.stringify(submission(form, token, revision, documents.map((d) => d.id))) });
      if (!result?.reference) throw new Error("The application reference is missing. Please retry.");
      await finish(result.reference, !!result.receipt);
    } catch (e) { actionError(e); }
    finally { check.reset(); inFlight.current = false; setBusy(false); }
  }
  async function discard() {
    if (busy || saving || inFlight.current || conflict) return;
    inFlight.current = true; setBusy(true); setError("");
    try {
      const d = await draftCommand({ action: "discard", token, revision }, saves.next());
      if (d.submitted && d.reference) { await finish(d.reference); return; }
      await forgetCapability();
      setToken(""); setForm(initialForm(referral)); setStep(0); setConfirmDiscard(false); setResumeChoice(false); setSaveError(""); setReveal(false); setTouched(new Set());
      setDocuments([]);
    } catch (e) { actionError(e); }
    finally { inFlight.current = false; setBusy(false); }
  }

  async function saveAndExit() {
    if (busy || saving || transitioning || inFlight.current || resumeWarning) return;
    setTransitioning(true);
    try { if (await save()) router.replace("/(auth)/login"); }
    finally { setTransitioning(false); }
  }

  const paragraph = (text: string) => <Text style={s.copy}>{text}</Text>;
  const alert = (text: string) => <Text accessibilityRole="alert" style={[TYPE.textSm, { color: C.red }]}>{text}</Text>;
  const active = !!token && !resumeChoice && !reference;
  const last = step === STEPS.length - 1;
  const locked = busy || saving || transitioning || uploading;
  const compact = !wide || height < 800;
  const pad = wide ? Math.min(width * 0.034, compact ? 30 : 54) : 18;
  const reload = <Btn small label="Reload saved draft (discard unsaved edits)" disabled={locked} onPress={() => { void load(resumeChoice); }} />;
  const nextLabel = ["Continue to business", "Continue to operations", "Continue to documents", "Continue to preferences", "Review application", "Submit application"][step];
  const actions = <View style={{ flexDirection: wide ? "row" : "column-reverse", justifyContent: "space-between",
    alignItems: wide ? "center" : "stretch", gap: wide ? 14 : 0, borderTopWidth: 1, borderColor: "#51595e",
    paddingTop: wide ? 22 : 10, paddingHorizontal: wide ? 0 : 18, backgroundColor: wide ? "transparent" : "#131618" }}>
    <Pressable accessibilityRole="button" disabled={locked || resumeWarning || conflict} onPress={saveAndExit}
      style={{ minHeight: 44, justifyContent: "center", alignItems: "center", opacity: resumeWarning || conflict ? 0.45 : 1 }}>
      <Text style={[TYPE.textSm, body(600), { color: C.white }]}>Save and exit</Text>
    </Pressable>
    <ContinueButton disabled={locked || conflict || (last && (!!saveError || !check.ready))}
      label={busy ? "Working…" : transitioning ? "Saving…" : editing ? "Save and return to review" : nextLabel}
      onPress={last ? send : next} />
  </View>;
  const content = <View style={{ gap: compact ? 13 : 22 }}>
          {reference ? <>
            <Text accessibilityRole="header" style={[TYPE.displayMd, { color: C.white }]}>Application received</Text>
            {paragraph("Our team will review your dealership information and contact you about verification, supporting documents and account activation. You don't need to submit again.")}
            <Text style={[TYPE.textMd, { color: C.white }]}>Save your application reference</Text>
            <Text selectable style={[TYPE.textMd, { color: C.white }]}>{reference}</Text>
            {receipt && paragraph("We've also emailed you this reference.")}
            {paragraph("1. Application review  ·  2. Verification  ·  3. Account activation")}
            <Btn kind="primary" label="Back to sign in" onPress={() => router.replace("/(auth)/login")} />
          </> : resumeChoice ? <>
            <Text accessibilityRole="header" style={[TYPE.displayMd, { color: C.white }]}>Welcome back</Text>
            {paragraph("A saved application is available on this device. Resume where you left off, or discard it and start again.")}
            {error ? alert(error) : null}
            {conflict && reload}
            <ContinueButton label="Continue your application" disabled={busy || conflict} onPress={() => { setResumeChoice(false); setConfirmDiscard(false); }} />
            <Btn label="Start a new application" disabled={busy || conflict} onPress={() => setConfirmDiscard(true)} />
            {confirmDiscard && <View style={{ gap: 8 }}>{paragraph("Starting again deletes the saved draft.")}<Btn kind="danger" label="Discard saved draft" disabled={busy} onPress={discard} /><Btn label="Keep draft" onPress={() => setConfirmDiscard(false)} disabled={busy} /></View>}
          </> : !token ? <>
            <Text accessibilityRole="header" style={[TYPE.displayMd, { color: C.white }]}>Welcome to TradeApp</Text>
            {paragraph("Complete six short steps with your contact, business and dealership details. Have your registration and trading address handy. You can resume a saved application on this device for up to seven days, or email yourself a link to continue on another device.")}
            {error ? alert(error) : null}
            {loaded && loadBlocked && <Btn label="Retry loading saved draft" disabled={busy} onPress={() => { void load(true); }} />}
            {loaded && !loadBlocked && check.widget}
            {purchase ? <>
              {paragraph("Start with the dealership, work email and mobile from your purchase confirmation. You can edit all three.")}
              <Btn label="Enter my details manually" disabled={busy} onPress={() => setPurchase("")} />
            </> : null}
            <ContinueButton label={busy || !loaded ? "Loading…" : purchase ? "Use my details and start" : "Start application"} disabled={busy || !loaded || loadBlocked || !check.ready} onPress={start} />
          </> : <>
            <Progress wide={wide} step={step} failed={!!saveError || conflict} saved={!saving && !saveError && !dirty && !conflict}
              status={conflict ? "Draft changed" : saving ? "Saving…" : saveError ? "Save failed" : dirty ? "Changes pending" : "Draft saved"} />
            {resumeWarning && paragraph("Your draft is saved but this device could not store the resume key. Keep this page open.")}
            <Animated.View style={{ opacity, gap: compact ? 12 : 21 }}>
              <View style={{ gap: 5, marginBottom: wide ? 10 : 1 }}>
                <Text accessibilityRole="header" style={[s.headline, { fontSize: wide ? 44 : 30, lineHeight: wide ? 55 : 38 }]}>{STEPS[step]}</Text>
                <Text style={[wide ? TYPE.textMd : TYPE.textSm, { color: "#cbd2d6" }]}>{DESCRIPTIONS[step]}</Text>
              </View>
              <OnboardingStep key={step} form={form} set={set} step={step} problems={problems} touched={touched} mark={mark} reveal={reveal}
                disabled={busy || transitioning || conflict} wide={wide} edit={(n) => { void navigate(n, true); }} openPrivacy={() => router.push("/privacy" as never)}
                documentsStep={<DocumentsStep token={token} documents={documents} setDocuments={setDocuments} available={documentsAvailable}
                  disabled={busy || transitioning || conflict} setWorking={setWorking} />}
                documentSummary={documentSummary(documents, documentsAvailable)} />
              {emailCheck && (step === 0 || last) && <EmailConfirm token={token} email={form.email} verified={sameEmail(verifiedEmail, form.email)}
                save={() => save()} disabled={busy || transitioning || conflict || !!saveError} confirmed={setVerifiedEmail} />}
            </Animated.View>
            {last && check.widget}
            {error ? alert(error) : null}
            {saveError ? <View style={{ gap: 8 }}>{alert(saveError)}
              <Btn small label="Retry save" disabled={locked} onPress={() => { void save(); }} />
            </View> : null}
            {(saveError || conflict) && reload}
            {step > 0 && !editing && <Btn small kind="link" label="Back" disabled={locked || conflict} onPress={() => { void navigate(step - 1); }} />}
            {!!form.email.trim() && <ContinueElsewhere token={token} email={form.email} save={() => save()} disabled={locked || conflict} />}
            {wide && actions}
          </>}
  </View>;
  const surface = <LinearGradient colors={["#2b3135", "#191d20", "#111416"]} locations={[0, 0.35, 1]}
    start={{ x: 0, y: 0 }} end={{ x: 0.86, y: 1 }}
    style={[s.panel, wide ? { flex: 1, marginVertical: compact ? 16 : 36, marginRight: 22, overflow: "hidden" }
      : { paddingHorizontal: pad, paddingVertical: 16, marginTop: -12, borderBottomWidth: 0, borderBottomLeftRadius: 0, borderBottomRightRadius: 0, flexGrow: 1 }]}>
    {wide ? <ScrollView ref={scroll} keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ padding: pad, flexGrow: 1, justifyContent: "center" }}>{content}</ScrollView> : content}
  </LinearGradient>;
  return <SafeAreaView edges={["top", "bottom"]} style={{ flex: 1, backgroundColor: "#0c0f11" }}>
    <ApplicationBar wide={wide} disabled={locked || (active && resumeWarning)} signIn={() => active ? void saveAndExit() : router.replace("/(auth)/login")} />
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      {wide ? <View style={{ flex: 1, flexDirection: "row" }}>
        <Showroom wide step={reference ? STEPS.length : step} />
        {surface}
      </View> : <>
        <ScrollView ref={scroll} contentContainerStyle={{ flexGrow: 1 }} keyboardShouldPersistTaps="handled">
          <Showroom wide={false} step={step} />
          {surface}
        </ScrollView>
        {active && actions}
      </>}
    </KeyboardAvoidingView>
  </SafeAreaView>;
}

export function DealerOnboarding() { return <FontGate><Wizard /></FontGate>; }
