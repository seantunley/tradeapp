/** Optional phone-only guide. All changes are reviewable form edits; never submits a vehicle. */
import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import Svg, { Defs, Ellipse, G, LinearGradient as ArtGradient, Path, Rect, Stop } from "react-native-svg";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import { INSPECTION_STAGES, nextRequiredPhoto, PHOTO_GUIDANCE, validateInspectionMarks, appendNewInspectionMarks } from "@/src/features/submit/guidedInspection";
import { panelText, type MarkedPanel } from "@/src/features/submit/options";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";
import { readAppConfig } from "@/src/utils/appConfig";
import { apiFetch } from "@/src/api";
import { connectInspectionVoice, voiceFailureMessage, type VoiceConnection, type VoiceStatus } from "@/src/features/submit/inspectionVoice";
import { C, HOME, radius } from "../tokens";
import { TYPE, body } from "../fonts";
import { NavIcon, type IconName } from "../NavIcon";

const MINT = HOME.surfaces.mint[0];
type Status = VoiceStatus | "idle" | "ending";
const STARTING = new Set<Status>(["permission", "connecting", "waiting"]);
const STATUS_TEXT: Record<Status,string> = {
  idle: "Ready when you are", permission: "Waiting for microphone permission…",
  connecting: "Connecting voice guidance…", waiting: "Preparing your conversation…",
  listening: "Microphone on · Listening", ending: "Ending voice session…",
  ended: "Session ended · Review your observations", unconfirmed: "Voice session interrupted",
};

/** Lightweight vector artwork, based on the approved mint/gunmetal scan-phone mockup.
 * No remote image, animation loop, camera stream or extra bundle dependency.
 */
function ScanArt() {
  return <Svg width={108} height={116} viewBox="0 0 108 116" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
    <Defs>
      <ArtGradient id="inspect-metal" x1="0" y1="0" x2="1" y2="1">
        <Stop offset="0" stopColor="#C2EDE0" /><Stop offset=".22" stopColor="#536E6B" /><Stop offset=".55" stopColor="#142524" /><Stop offset="1" stopColor="#567B6F" />
      </ArtGradient>
      <ArtGradient id="inspect-screen" x1="0" y1="0" x2="1" y2="1"><Stop offset="0" stopColor="#243F39" /><Stop offset="1" stopColor="#0A1719" /></ArtGradient>
      <ArtGradient id="inspect-orbit" x1="0" y1="0" x2="1" y2="0"><Stop offset="0" stopColor="#37D89C" stopOpacity=".18" /><Stop offset=".55" stopColor="#ACFFE0" /><Stop offset="1" stopColor="#30BE85" stopOpacity=".45" /></ArtGradient>
    </Defs>
    <Ellipse cx="53" cy="99" rx="41" ry="8" fill="#071412" opacity=".7" />
    <G rotation="-12" origin="50,57">
      <Rect x="25" y="8" width="56" height="98" rx="12" fill="url(#inspect-metal)" />
      <Rect x="28" y="11" width="50" height="91" rx="10" fill="url(#inspect-screen)" stroke="#65978B" strokeWidth=".8" />
      <Rect x="44" y="16" width="18" height="3" rx="1.5" fill="#88B0A4" opacity=".7" />
      <Rect x="37" y="26" width="32" height="10" rx="5" fill="#315B4A" stroke="#5BDA9C" strokeWidth=".6" />
      <Path d="M43 31h2m4 0h14" stroke="#AEFFE0" strokeWidth="2" strokeLinecap="round" />
      <Path d="M36 49v-5h7m20 0h7v5M36 66v5h7m20 0h7v-5" stroke="#A8FFE0" strokeWidth="2.2" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      <Path d="M42 57l3-7h16l3 7 2 3v5h-4v-3H44v3h-4v-5z" fill="#D1FFEA" />
      <Path d="M46 52h14l2 5H44z" fill="#214D42" />
      <Path d="M43 60h3m14 0h3" stroke="#214D42" strokeWidth="1.5" strokeLinecap="round" />
    </G>
    <Ellipse cx="53" cy="80" rx="49" ry="14" rotation="-16" origin="53,80" fill="none" stroke="url(#inspect-orbit)" strokeWidth="4" />
    <Path d="M88 26l6-8m-3 16 10-3m-9 11 9 2" stroke="#87F5BF" strokeWidth="2.5" strokeLinecap="round" />
  </Svg>;
}

function GuideButton({ label, onPress, disabled = false, primary = false, icon, testID }: {
  label: string; onPress: () => void; disabled?: boolean; primary?: boolean; icon?: IconName; testID?: string;
}) {
  const color = primary ? "#102820" : HOME.highlight;
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
      style={({ pressed }) => [s.button, primary ? s.primaryButton : s.secondaryButton, disabled && { opacity: .45 }, pressed && { transform: [{ scale: .98 }] }]}>
      <LinearGradient pointerEvents="none" colors={primary ? ["#C0FFE2", "#85F3BD", "#49D895"] : ["#374440", "#25332F", "#1B2825"]} style={StyleSheet.absoluteFill} />
      <View style={s.buttonContent}>
        {icon ? <NavIcon name={icon} size={19} color={color} /> : null}
        <Text style={[body(700), { color, textAlign: "center", fontSize: 14, lineHeight: 20, flexShrink: 1 }]}>{label}</Text>
        {primary ? <NavIcon name="proceed" size={20} color={color} /> : null}
      </View>
    </Pressable>
  );
}

export function GuidedInspection({ vm }: { vm: SubmitVehicleVM }) {
  const [stage, setStage] = useState<number | null>(null);
  const [availability, setAvailability] = useState<"loading" | "enabled" | "unavailable">("loading");
  const [status, setStatus] = useState<Status>("idle");
  const [transcript, setTranscript] = useState("");
  const [guide, setGuide] = useState("");
  const [marks, setMarks] = useState<MarkedPanel[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [playbackBlocked, setPlaybackBlocked] = useState(false);
  const voice = useRef<VoiceConnection | null>(null);
  const abort = useRef(new AbortController());
  const session = useRef(authGeneration());
  const form = useRef(vm.formEpoch.current);
  const lock = useRef(false);
  const current = () => !abort.current.signal.aborted && session.current === authGeneration() && form.current === vm.formEpoch.current;
  const next = nextRequiredPhoto(vm.photos);
  const nextCheck = next ? vm.photoCheckFor?.(next.key) : undefined;
  useEffect(() => {
    if (abort.current.signal.aborted) abort.current = new AbortController();
    const cancel = () => { voice.current?.stop(); abort.current.abort(); voice.current?.close(); voice.current = null; };
    const changed = () => {
      cancel(); lock.current = false; setBusy(false); setStage(null); setStatus("idle");
      setTranscript(""); setGuide(""); setMarks(null); setMessage(""); setPlaybackBlocked(false); setAvailability("loading");
    };
    const hidden = () => {
      if (document.visibilityState !== "hidden") return;
      if (voice.current) { setStatus("ending"); voice.current.stop(); }
      else if (lock.current) {
        cancel(); abort.current = new AbortController(); lock.current = false;
        setBusy(false); setStatus("idle"); setMessage("Voice paused when the app went into the background. Start again when ready.");
      }
    };
    const unsub = subscribeAuthGeneration(changed);
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", hidden);
    return () => { cancel(); unsub(); if (typeof document !== "undefined") document.removeEventListener("visibilitychange", hidden); };
  }, []);
  const checkAvailability = () => {
    setAvailability("loading");
    const signal = abort.current.signal;
    void readAppConfig().then(c => {
      if (current() && !signal.aborted) setAvailability(c.features?.guided_inspection === true ? "enabled" : "unavailable");
    }).catch(() => {
      if (current() && !signal.aborted) setAvailability("unavailable");
    });
  };
  const open = () => {
    abort.current.abort(); abort.current = new AbortController();
    session.current = authGeneration(); form.current = vm.formEpoch.current;
    setStage(0); setStatus("idle"); setMessage("");
    checkAvailability();
  };
  const close = () => {
    voice.current?.stop(); abort.current.abort(); voice.current?.close(); voice.current = null;
    abort.current = new AbortController(); lock.current = false;
    setStage(null); setStatus("idle"); setTranscript(""); setGuide(""); setMarks(null); setBusy(false); setMessage(""); setPlaybackBlocked(false);
  };
  const startVoice = async () => {
    if (lock.current) { setMessage("An inspection action is already running. Please wait or cancel it."); return; }
    if (!current()) { setMessage("This inspection changed. Close and reopen the guide."); return; }
    if (availability !== "enabled") { setMessage("Voice guidance is not available. Continue manually."); return; }
    lock.current = true; setBusy(true); setStatus("permission"); setMessage(""); setMarks(null); setPlaybackBlocked(false);
    const signal = abort.current.signal;
    try {
      const conn = await connectInspectionVoice(session.current, signal, (speaker, delta) => {
        if (!current() || signal.aborted) return;
        if (speaker === "dealer") setTranscript(s => (s + delta).slice(0, 12_000));
        else setGuide(s => (s + delta).slice(-1200));
      }, (state, detail) => {
        if (signal.aborted || !current()) return;
        setStatus(state);
        if (detail) setMessage(detail);
        if (state === "ended" || state === "unconfirmed") { voice.current = null; setPlaybackBlocked(false); }
      }, blocked => { if (!signal.aborted && current()) setPlaybackBlocked(blocked); });
      if (!current() || signal.aborted) { conn.stop(); conn.close(); }
      else if (!conn.isClosed()) voice.current = conn;
    } catch (error) {
      if (current() && !signal.aborted) { setStatus("idle"); setMessage(voiceFailureMessage(error)); setPlaybackBlocked(false); }
    } finally { if (!signal.aborted && current()) { lock.current = false; setBusy(false); } }
  };
  const endVoice = () => {
    if (voice.current) { setStatus("ending"); voice.current.stop(); }
    else {
      abort.current.abort(); abort.current = new AbortController(); lock.current = false;
      setStatus("idle"); setBusy(false); setPlaybackBlocked(false); setMessage("Connection cancelled. You can start again.");
    }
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
  const starting = STARTING.has(status);
  const active = starting || status === "listening";
  const ending = status === "ending";
  return <View style={s.card} testID="guided-inspection">
    <LinearGradient colors={["#29473F", "#1E2C2D", "#141C20"]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={StyleSheet.absoluteFill} pointerEvents="none" />
    <View style={s.accent} pointerEvents="none" />
    {stage === null ? <>
      <View style={s.hero}>
        <ScanArt />
        <View style={s.heroCopy}>
          <View style={s.badge}><View style={s.dot} /><Text style={s.badgeText}>GUIDED INSPECTION</Text></View>
          <Text style={s.heroTitle}>Walk it. Check it.</Text>
          <Text style={s.sub}>A guided walkthrough of your vehicle’s condition and photos.</Text>
        </View>
      </View>
      <GuideButton primary icon="camera" label="Start live guided inspection" onPress={open} testID="inspection-open" />
      <Text style={s.hint}>Optional voice guidance · You stay in control</Text>
    </> : <>
      <View style={s.sectionHead}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={s.badgeText}>GUIDED INSPECTION · {stage + 1} OF {INSPECTION_STAGES.length}</Text>
          <Text style={s.heroTitle}>{INSPECTION_STAGES[stage].title}</Text>
        </View>
        <View style={s.iconDisc}><NavIcon name={stage === INSPECTION_STAGES.length - 1 ? "camera" : "getCover"} size={24} color={MINT} /></View>
      </View>
      <View style={s.progress} accessibilityElementsHidden>
        {INSPECTION_STAGES.map((item, i) => <View key={item.title} style={[s.track, { backgroundColor: i <= stage ? MINT : "#40524F" }]} />)}
      </View>
      <Text style={s.sub}>{INSPECTION_STAGES[stage].instruction}</Text>
      <View style={s.voicePanel}>
        <View style={s.sectionHead}>
          <View style={s.iconDisc}><NavIcon name="chat" size={21} color={MINT} /></View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={s.sectionTitle}>Live voice guide</Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              {starting || ending || availability === "loading" ? <ActivityIndicator size="small" color={MINT} /> : <View style={[s.dot, { backgroundColor: status === "listening" ? MINT : "#839B94" }]} />}
              <Text testID="inspection-voice-status" accessibilityLiveRegion="polite" style={s.hint}>{availability === "loading" ? "Checking availability…" : availability === "unavailable" ? "Voice unavailable · Manual guide ready" : STATUS_TEXT[status]}</Text>
            </View>
          </View>
        </View>
        {availability === "enabled" ? <>
          <Text style={s.hint}>Starting sends microphone audio to an external processing service for up to five minutes. Do not share personal information.</Text>
          {active ? <GuideButton icon="x" label={starting ? "Cancel connection" : "End voice session"} onPress={endVoice} testID="inspection-stop-voice" />
            : <GuideButton primary icon="chat" label={status === "ended" || status === "unconfirmed" ? "Restart voice session" : "Start voice session"} onPress={() => { void startVoice(); }} disabled={busy || ending} testID="inspection-start-voice" />}
          {status === "listening" ? <Text style={s.mintText}>Say hello to begin, then describe what you see.</Text> : null}
          {playbackBlocked && active ? <GuideButton primary label="Enable voice audio" onPress={() => { void voice.current?.resumeAudio(); }} disabled={busy} icon="chat" /> : null}
          {guide && active ? <Text style={s.guideReply}>{guide.slice(-400)}</Text> : null}
          {status === "unconfirmed" ? <Text style={s.hint}>Voice ended without a confirmed close. Check your transcript.</Text> : null}
        </> : availability === "unavailable" ? <GuideButton label="Retry voice availability" onPress={checkAvailability} icon="refresh" /> : null}
        {!!message ? <View style={s.notice}><NavIcon name="info" size={18} color={C.amber} /><Text testID="inspection-voice-message" accessibilityLiveRegion="polite" style={[s.sub, { flex: 1, color: C.paper }]}>{message}</Text></View> : null}
      </View>
      {availability === "enabled" && !active && !ending ? <View style={s.voicePanel}>
        <Text style={s.sectionTitle}>Your observations</Text>
        <Text style={s.hint}>Review or correct your spoken observations before preparing report entries.</Text>
        <TextInput accessibilityLabel="Inspection observations" value={transcript} onChangeText={value => { setTranscript(value); setMarks(null); }} multiline maxLength={12000}
          editable={!busy} placeholder="Describe the condition…" placeholderTextColor="#82938D" style={s.input} />
        <GuideButton primary icon="check" label="Prepare condition entries" onPress={() => { void extract(); }} disabled={busy || !transcript.trim()} />
        {marks !== null ? <>
          <Text style={s.hint}>{marks.length ? "Review proposed entries. Existing parts will not be replaced; correct those in the form." : "No definite new conditions found."}</Text>
          {marks.map(mark => <Text key={mark.panel} style={s.sub}>{panelText(mark)}{mark.recon_zar ? " · R" + mark.recon_zar : ""}{vm.markedPanels.some(p => p.panel === mark.panel) ? " · Existing, skipped" : ""}</Text>)}
          {marks.length ? <GuideButton primary label="Apply new entries to draft" icon="check" onPress={() => { if (current()) { vm.setMarkedPanels(existing => appendNewInspectionMarks(existing, marks)); setMarks(null); setMessage("New entries added. Review the full condition report."); } }} disabled={busy} /> : null}
        </> : null}
      </View> : null}
      {stage === INSPECTION_STAGES.length - 1 ? <View style={s.voicePanel}>
        <Text style={s.sectionTitle}>Vehicle photographs</Text>
        {next ? <>
          <Text style={s.sub}>{PHOTO_GUIDANCE[next.key]}</Text>
          {nextCheck ? <Text accessibilityLiveRegion="polite" style={[s.hint, { color: nextCheck.status === "rejected" || nextCheck.status === "duplicate" ? C.red : MINT }]}>{nextCheck.message}</Text> : null}
          <GuideButton primary icon="camera" label={nextCheck?.status === "checking" ? "Checking vehicle photo…" : "Take " + next.label + " photo"} onPress={() => { void vm.pickPhoto(next.key, "camera", true); }} disabled={starting || ending || busy || nextCheck?.status === "checking"} />
          {status === "listening" ? <Text style={s.hint}>If your camera moves the app into the background, restart voice when you return.</Text> : null}
        </> : <Text style={s.mintText}>All required photographs captured. Review your report before submitting.</Text>}
        <Text style={s.hint}>Photo checks also appear in the shared slots below. Rejected photos do not fill a required slot.</Text>
      </View> : null}
      <View style={s.footer}>
        {stage > 0 ? <View style={{ flex: 1 }}><GuideButton label="Back" icon="back" onPress={() => setStage(stage - 1)} /></View> : null}
        {stage < INSPECTION_STAGES.length - 1 ? <View style={{ flex: 2 }}><GuideButton primary label="Next section" onPress={() => setStage(stage + 1)} /></View> : null}
      </View>
      <GuideButton label="Close guide" onPress={close} />
    </>}
  </View>;
}

const s = StyleSheet.create({
  card: { backgroundColor: "#1D2B2B", borderWidth: 1.5, borderTopColor: "#A3E8D0", borderLeftColor: "#527D73", borderRightColor: "#4F8E78", borderBottomColor: "#64C8A1",
    borderRadius: 22, padding: 15, gap: 12, overflow: "hidden" },
  accent: { position: "absolute", top: 0, left: 22, right: 22, height: 2, borderRadius: 2, backgroundColor: MINT, opacity: .8 },
  hero: { flexDirection: "row", alignItems: "center", gap: 10 },
  heroCopy: { flex: 1, minWidth: 0, gap: 5 },
  heroTitle: { ...body(700), color: C.white, fontSize: 22, lineHeight: 27, letterSpacing: -.5 },
  badge: { flexDirection: "row", alignItems: "center", gap: 5, alignSelf: "flex-start" },
  badgeText: { ...body(700), color: MINT, fontSize: 10, lineHeight: 15, letterSpacing: .8 },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: MINT },
  sub: { ...TYPE.textSm, color: "#D2DEDC" },
  hint: { ...TYPE.textXs, color: "#B4C7C1", flexShrink: 1 },
  mintText: { ...TYPE.textSm, color: MINT },
  button: { minHeight: 48, justifyContent: "center", borderRadius: 15, borderWidth: 1.25, overflow: "hidden", paddingHorizontal: 11, paddingVertical: 12 },
  primaryButton: { borderTopColor: "#D6FFEC", borderColor: "#8EF1BF", backgroundColor: "#75EDAC" },
  secondaryButton: { borderColor: "#627B72", backgroundColor: "#2E3A37" },
  buttonContent: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },
  sectionHead: { flexDirection: "row", alignItems: "center", gap: 10 },
  sectionTitle: { ...body(700), fontSize: 16, lineHeight: 23, color: C.white },
  iconDisc: { width: 44, height: 44, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: "#294B3D", borderWidth: 1, borderTopColor: "#6CAA93", borderColor: "#406F5C" },
  progress: { flexDirection: "row", gap: 5 },
  track: { flex: 1, height: 5, borderRadius: 3 },
  voicePanel: { padding: 12, gap: 10, borderRadius: 16, backgroundColor: "#152321", borderWidth: 1, borderColor: "#3D5F55" },
  notice: { flexDirection: "row", alignItems: "flex-start", gap: 8, backgroundColor: "#3D3025", padding: 10, borderRadius: 10 },
  guideReply: { ...TYPE.textSm, color: C.white, backgroundColor: "#294138", padding: 10, borderRadius: 10 },
  input: { ...TYPE.textMd, color: C.white, borderColor: "#607E73", borderWidth: 1, padding: 12, minHeight: 90, borderRadius: radius.field, backgroundColor: "#172421" },
  footer: { flexDirection: "row", gap: 8 },
});
