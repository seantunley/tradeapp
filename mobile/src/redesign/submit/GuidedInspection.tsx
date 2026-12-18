/** Optional phone-only guide. All changes are reviewable form edits; never submits a vehicle. */
import React, { useEffect, useRef, useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import { INSPECTION_STAGES, nextRequiredPhoto, PHOTO_GUIDANCE, validateInspectionMarks, appendNewInspectionMarks } from "@/src/features/submit/guidedInspection";
import { PHOTO_ORDER, panelText, type MarkedPanel, type PhotoKey } from "@/src/features/submit/options";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";
import { readAppConfig } from "@/src/utils/appConfig";
import { apiFetch } from "@/src/api";
import { connectInspectionVoice, smallInspectionPhoto, type VoiceConnection } from "@/src/features/submit/inspectionVoice";
import { C, radius } from "../tokens";
import { TYPE, body } from "../fonts";

const PHOTO_MESSAGES: Record<string,string> = {
  wrong_view: "This may be the wrong angle. Check the required view.",
  cropped_vehicle: "Part of the vehicle may be cut off. Step back and retake.",
  not_vehicle: "The vehicle is not clear in this photograph.",
  obstructed: "Something appears to obstruct the vehicle.",
  unclear: "The view may not be clear enough.",
};
type PhotoCheck = { uri: string; message: string };
export function GuidedInspection({ vm }: { vm: SubmitVehicleVM }) {
  const [stage, setStage] = useState<number | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [status, setStatus] = useState("idle");
  const [transcript, setTranscript] = useState("");
  const [guide, setGuide] = useState("");
  const [marks, setMarks] = useState<MarkedPanel[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [checks, setChecks] = useState<Partial<Record<PhotoKey, PhotoCheck>>>({});
  const voice = useRef<VoiceConnection | null>(null);
  const abort = useRef(new AbortController());
  const session = useRef(authGeneration());
  const form = useRef(vm.formEpoch.current);
  const lock = useRef(false);
  const current = () => !abort.current.signal.aborted && session.current === authGeneration() && form.current === vm.formEpoch.current;
  const next = nextRequiredPhoto(vm.photos);
  const duplicate = (key: PhotoKey, uri: string) => PHOTO_ORDER.some(p => p.key !== key && vm.photos[p.key] === uri);
  useEffect(() => {
    // React's development effect replay must not leave the next mount permanently cancelled.
    if (abort.current.signal.aborted) abort.current = new AbortController();
    const cancel = () => { abort.current.abort(); voice.current?.close(); voice.current = null; };
    const hidden = () => {
      if (document.visibilityState !== "hidden") return;
      if (voice.current) { voice.current.stop(); setStatus("ending"); }
      else if (lock.current) {
        cancel(); abort.current = new AbortController(); lock.current = false;
        setBusy(false); setStatus("idle");
      }
    };
    const unsub = subscribeAuthGeneration(cancel);
    document.addEventListener("visibilitychange", hidden);
    return () => { cancel(); unsub(); document.removeEventListener("visibilitychange", hidden); };
  }, []);
  const open = () => {
    setStage(0);
    void readAppConfig().then(c => { if (current()) setEnabled(c.features?.guided_inspection === true); }).catch(() => undefined);
  };
  const close = () => {
    voice.current?.close(); voice.current = null;
    abort.current.abort(); abort.current = new AbortController();
    lock.current = false;
    setStage(null); setStatus("idle"); setTranscript(""); setGuide(""); setMarks(null); setBusy(false); setMessage(""); setChecks({});
  };
  const startVoice = async () => {
    if (lock.current || !current() || !enabled) return;
    lock.current = true; setBusy(true); setStatus("connecting"); setMessage(""); setMarks(null);
    const signal = abort.current.signal;
    try {
      const conn = await connectInspectionVoice(session.current, signal, (speaker, delta) => {
        if (!current() || signal.aborted) return;
        if (speaker === "dealer") setTranscript(s => (s + delta).slice(0, 12_000));
        else setGuide(s => (s + delta).slice(-1200));
      }, state => { if (!signal.aborted && current()) { setStatus(state); if (state !== "listening") voice.current = null; } });
      if (!current() || signal.aborted) conn.close(); else voice.current = conn;
    } catch { if (current() && !signal.aborted) { setStatus("idle"); setMessage("Voice guidance could not connect. Continue manually or try again."); } }
    finally { if (!signal.aborted && current()) { lock.current = false; setBusy(false); } }
  };
  const extract = async () => {
    if (lock.current || !current() || !transcript.trim()) return;
    lock.current = true; setBusy(true); setMessage(""); setMarks(null);
    const signal = abort.current.signal;
    try {
      const res = await apiFetch("/api/inspection/conditions", { method: "POST", signal, generation: session.current, body: JSON.stringify({ transcript }) });
      if (current() && !signal.aborted) setMarks(validateInspectionMarks(res.marks));
    } catch { if (current() && !signal.aborted) setMessage("Could not prepare the observations. Please enter them manually."); }
    finally { if (current() && !signal.aborted) { lock.current = false; setBusy(false); } }
  };
  const check = async (key: PhotoKey, uri: string) => {
    if (lock.current || !current() || checks[key]?.uri === uri) return;
    if (duplicate(key, uri)) { setMessage("This exact photograph is already in another slot. Please take the required view."); return; }
    lock.current = true; setBusy(true); setMessage("");
    const signal = abort.current.signal;
    try {
      const blob = await smallInspectionPhoto(uri);
      if (!current() || signal.aborted) return;
      const res = await apiFetch("/api/inspection/photo/" + key, { method: "POST", generation: session.current, signal,
        headers: { "Content-Type": "image/jpeg" }, body: blob });
      if (current() && !signal.aborted) {
        const msg = res.status === "ok" ? "View looks suitable." : res.status === "uncertain" ? "View could not be confirmed. Review it yourself."
          : Array.isArray(res.issues) ? res.issues.map((i: string) => PHOTO_MESSAGES[i]).filter(Boolean).join(" ") : "Review the photograph.";
        setChecks(s => ({ ...s, [key]: { uri, message: msg || "Review the photograph." } }));
      }
    } catch { if (current() && !signal.aborted) setMessage("Photo check unavailable. Review the photo yourself; your original is kept."); }
    finally { if (current() && !signal.aborted) { lock.current = false; setBusy(false); } }
  };
  const active = status === "connecting" || status === "listening";
  const button = (label: string, action: () => void, disabled = false) => (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={action} style={{ padding: 12, borderRadius: radius.field, borderWidth: 1, borderColor: C.sand, opacity: disabled ? .5 : 1 }}>
      <Text style={[body(600), { color: C.white, textAlign: "center" }]}>{label}</Text>
    </Pressable>
  );
  return <View style={{ gap: 10, padding: 14, borderWidth: 1, borderColor: C.fog, borderRadius: radius.field }}>
    {stage === null ? button("Start guided inspection", open) : <>
      <Text style={[body(600), { color: C.green }]}>Inspection · {stage + 1} of {INSPECTION_STAGES.length} · {INSPECTION_STAGES[stage].title}</Text>
      <Text style={[TYPE.textSm, { color: C.sand }]}>{INSPECTION_STAGES[stage].instruction}</Text>
      {enabled ? <>
        <Text style={[TYPE.textSm, { color: C.sand }]}>Optional automated voice guide. Starting sends microphone audio to an external processing service for up to five minutes. Do not share personal information.</Text>
        {active ? button(status === "connecting" ? "Cancel connection" : "End voice session", () => {
          if (voice.current) { voice.current.stop(); setStatus("ending"); }
          else { abort.current.abort(); abort.current = new AbortController(); setStatus("idle"); setBusy(false); lock.current = false; }
        }) : button("Start voice session", () => { void startVoice(); }, busy || status === "ending")}
        {status === "listening" ? <Text accessibilityLiveRegion="polite" style={[TYPE.textSm, { color: C.green }]}>Microphone on · Listening</Text> : null}
        {guide && active ? <Text style={[TYPE.textSm, { color: C.white }]}>{guide.slice(-400)}</Text> : null}
        {status === "unconfirmed" ? <Text style={[TYPE.textSm, { color: C.sand }]}>Voice ended without a confirmed close. Check your transcript.</Text> : null}
        {!active && status !== "ending" ? <>
          <Text style={[TYPE.textSm, { color: C.sand }]}>Review or correct your spoken observations before preparing report entries.</Text>
          <TextInput accessibilityLabel="Inspection observations" value={transcript} onChangeText={s => { setTranscript(s); setMarks(null); }} multiline maxLength={12000}
            editable={!busy} style={{ color: C.white, borderColor: C.fog, borderWidth: 1, padding: 12, minHeight: 80, borderRadius: radius.field }} />
          {button("Prepare condition entries", () => { void extract(); }, busy || !transcript.trim())}
          {marks !== null ? <>
            <Text style={[TYPE.textSm, { color: C.sand }]}>{marks.length ? "Review proposed entries. Existing parts will not be replaced; correct those in the form." : "No definite new conditions found."}</Text>
            {marks.map(mark => <Text key={mark.panel} style={[TYPE.textSm, { color: C.white }]}>{panelText(mark)}{mark.recon_zar ? " · R" + mark.recon_zar : ""}{vm.markedPanels.some(p => p.panel === mark.panel) ? " · Existing, skipped" : ""}</Text>)}
            {marks.length ? button("Apply new entries to draft", () => { if (current()) { vm.setMarkedPanels(existing => appendNewInspectionMarks(existing, marks)); setMarks(null); setMessage("New entries added. Review the full condition report."); } }, busy) : null}
          </> : null}
        </> : null}
      </> : null}
      {stage === INSPECTION_STAGES.length - 1 && next ? <>
        <Text style={[TYPE.textSm, { color: C.sand }]}>{PHOTO_GUIDANCE[next.key]}</Text>
        {button("Take " + next.label + " photo", () => { void vm.pickPhoto(next.key, "camera"); }, active || status === "ending" || busy)}
      </> : null}
      {stage === INSPECTION_STAGES.length - 1 && !next ? <Text style={[TYPE.textSm, { color: C.white }]}>All required photographs captured. Review your report before submitting.</Text> : null}
      {enabled && stage === INSPECTION_STAGES.length - 1 ? <>
        <Text style={[TYPE.textSm, { color: C.sand }]}>Optional view checks send a small copy of the selected photo for processing. Keep documents and people out of view.</Text>
        {PHOTO_ORDER.filter(p => vm.photos[p.key]?.startsWith("data:image/")).map(p => {
          const uri = vm.photos[p.key]; const result = checks[p.key];
          return <View key={p.key} style={{ gap: 4 }}>
            {duplicate(p.key, uri) ? <Text style={[TYPE.textSm, { color: C.sand }]}>{p.label}: Same photograph as another slot. Please retake.</Text>
              : result?.uri === uri ? <Text style={[TYPE.textSm, { color: C.sand }]}>{p.label}: {result.message}</Text>
              : button("Check " + p.label + " view", () => { void check(p.key, uri); }, busy || active || status === "ending")}
          </View>;
        })}
      </> : null}
      {!!message && <Text accessibilityLiveRegion="polite" style={[TYPE.textSm, { color: C.sand }]}>{message}</Text>}
      <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
        {stage > 0 ? button("Back", () => setStage(stage - 1)) : null}
        {stage < INSPECTION_STAGES.length - 1 ? button("Next section", () => setStage(stage + 1)) : null}
        {button("Close guide", close)}
      </View>
    </>}
  </View>;
}
