/** Optional phone-only guide. All changes are reviewable form edits; never submits a vehicle. */
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import Svg, { Defs, Ellipse, G, LinearGradient as ArtGradient, Path, Rect, Stop } from "react-native-svg";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import { INSPECTION_STAGES, nextRequiredPhoto, PHOTO_GUIDANCE, validateInspectionResult, mergeReviewedInspectionMarks, formatInspectionConversation, requestsPhoto, INSPECTION_TRANSCRIPT_MAX, type InspectionFragment } from "@/src/features/submit/guidedInspection";
import { panelText, type MarkedPanel, type PhotoKey } from "@/src/features/submit/options";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";
import { readAppConfig } from "@/src/utils/appConfig";
import { apiFetch } from "@/src/api";
import { connectInspectionVoice, voiceFailureMessage, type VoiceConnection, type VoiceStatus } from "@/src/features/submit/inspectionVoice";
import { C, HOME, radius } from "../tokens";
import { TYPE, body } from "../fonts";
import { NavIcon, type IconName } from "../NavIcon";

const MINT = HOME.surfaces.mint[0];
type Status = VoiceStatus | "idle" | "ending" | "photo-paused";
const STARTING = new Set<Status>(["permission", "connecting", "waiting"]);
const STATUS_TEXT: Record<Status,string> = {
  "photo-paused": "Voice muted · Taking photo",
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
  const [transcriptOpen, setTranscriptOpen] = useState(false);
  const [guide, setGuide] = useState("");
  const [marks, setMarks] = useState<MarkedPanel[] | null>(null);
  const [unresolved, setUnresolved] = useState<string[]>([]);
  const [preparing, setPreparing] = useState(false);
  const [photoOpen, setPhotoOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const [transcriptLimit, setTranscriptLimit] = useState(false);
  const [applied, setApplied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [playbackBlocked, setPlaybackBlocked] = useState(false);
  const voice = useRef<VoiceConnection | null>(null);
  const abort = useRef(new AbortController());
  const session = useRef(authGeneration());
  const form = useRef(vm.formEpoch.current);
  const lock = useRef(false);
  const extraction = useRef(false);
  const fragments = useRef<InspectionFragment[]>([]);
  const transcriptRef = useRef("");
  const editedPrefix = useRef("");
  const guideTail = useRef("");
  const voiceSequence = useRef(0);
  const photoCue = useRef("");
  const lastPrepared = useRef("");
  const lastPhotoUpdate = useRef("");
  const overflow = useRef(false);
  const stopIntent = useRef<"review" | "pause" | "none">("none");
  // Only a picker launched by our explicit guided camera/gallery press may keep the muted peer alive.
  const photoFlight = useRef<{ signal: AbortSignal; conn?: VoiceConnection; settled: boolean; resuming: boolean } | null>(null);
  const current = () => !abort.current.signal.aborted && session.current === authGeneration() && form.current === vm.formEpoch.current;
  const next = nextRequiredPhoto(vm.photos);
  const nextCheck = next ? vm.photoCheckFor?.(next.key) : undefined;
  const nextRef = useRef(next);
  useLayoutEffect(() => { nextRef.current = next; }, [next]);
  const photoKey = next?.key;
  const photoState = nextCheck?.status;
  useEffect(() => {
    if (status !== "listening" || stage !== INSPECTION_STAGES.length - 1) return;
    const label = next?.label ?? "";
    const text = !next ? "All six required photographs are accepted. Do not ask for another required photo."
      : photoState === "rejected" || photoState === "duplicate" ? "The " + label + " photo was rejected. Ask the dealer to retake that same view; do not advance."
      : photoState === "checking" ? "The " + label + " photograph is being checked. Wait; do not request another view."
      : "The next required photo is " + label + ". Request that view only and wait for app confirmation.";
    if (voice.current && lastPhotoUpdate.current !== text) {
      lastPhotoUpdate.current = text;
      voice.current.photoUpdate(text);
    }
  }, [status, stage, photoKey, photoState, next]);
  async function resumePicker() {
    const flight = photoFlight.current;
    if (!flight || !flight.settled || flight.resuming || flight.signal.aborted || !current() || document.visibilityState !== "visible") return;
    flight.resuming = true;
    const conn = flight.conn;
    try {
      if (conn && conn === voice.current && !conn.isClosed()) {
        const ok = await conn.resumeAfterPhoto();
        if (photoFlight.current !== flight || flight.signal.aborted || !current()) return;
        if (ok && conn === voice.current && !conn.isClosed() && document.visibilityState === "visible") {
          stopIntent.current = "none"; lastPhotoUpdate.current = "";
          setStatus("listening"); setMessage("");
        } else if (conn === voice.current && !conn.isClosed()) {
          stopIntent.current = "pause"; setStatus("ending"); conn.stop();
        }
      }
    } finally {
      if (photoFlight.current === flight && !flight.signal.aborted && current()) {
        photoFlight.current = null; setPicking(false);
      }
    }
  }
  useEffect(() => {
    if (abort.current.signal.aborted) abort.current = new AbortController();
    const cancel = () => { photoFlight.current = null; voice.current?.stop(); abort.current.abort(); voice.current?.close(); voice.current = null; };
    const changed = () => {
      cancel(); lock.current = false; setBusy(false); setStage(null); setStatus("idle");
      fragments.current = []; transcriptRef.current = ""; editedPrefix.current = ""; guideTail.current = ""; lastPrepared.current = ""; overflow.current = false; extraction.current = false; stopIntent.current = "none";
      setTranscript(""); setTranscriptOpen(false); setGuide(""); setMarks(null); setUnresolved([]); setPreparing(false); setPhotoOpen(false); setPicking(false); setApplied(false); setTranscriptLimit(false); setMessage(""); setPlaybackBlocked(false); setAvailability("loading");
    };
    const hidden = () => {
      if (document.visibilityState === "visible") { void resumePicker(); return; }
      if (document.visibilityState !== "hidden") return;
      const flight = photoFlight.current;
      if (flight?.conn && flight.conn === voice.current && !flight.settled && !flight.signal.aborted) {
        // Already muted before the picker was opened. The transport enforces the bounded pause.
        return;
      }
      if (voice.current) {
        // Backgrounding outside a known pending picker still stops and releases the microphone.
        if (stopIntent.current !== "review") stopIntent.current = "pause";
        setStatus("ending"); voice.current.stop();
      } else if (lock.current) {
        cancel(); abort.current = new AbortController(); lock.current = false;
        setPicking(false); setBusy(false); setStatus("idle"); setMessage("Voice paused when the app went into the background. Start again when ready.");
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
    setStage(0); setStatus("idle"); setMessage(""); setTranscriptOpen(false);
    checkAvailability();
  };
  const close = () => {
    if (voice.current) { stopIntent.current = "review"; setStatus("ending"); voice.current.stop(); return; }
    if (preparing || lock.current) { setMessage("Please finish or cancel the current inspection action first."); return; }
    // Collapse the guide, but retain the observations and proposals for this form.
    setPhotoOpen(false); setStage(null); setStatus("idle"); setPlaybackBlocked(false);
  };
  const startVoice = async () => {
    if (lock.current || photoFlight.current || voice.current || extraction.current) { setMessage("An inspection action is already running. Please wait or cancel it."); return; }
    if (!current()) { setMessage("This inspection changed. Close and reopen the guide."); return; }
    if (availability !== "enabled") { setMessage("Voice guidance is not available. Continue manually."); return; }
    if (overflow.current) { setMessage("Your observations are at the review limit. Apply or correct them before starting again."); return; }
    lock.current = true; setBusy(true); setStatus("permission"); setMessage(""); setPlaybackBlocked(false);
    voiceSequence.current += 1; guideTail.current = ""; lastPhotoUpdate.current = ""; photoCue.current = ""; stopIntent.current = "none";
    const signal = abort.current.signal;
    try {
      const sequence = voiceSequence.current;
      const conn = await connectInspectionVoice(session.current, signal, (speaker, delta, timing) => {
        if (!current() || signal.aborted) return;
        if (speaker === "guide") {
          guideTail.current = (guideTail.current + delta).slice(-1200);
          setGuide(guideTail.current);
          const slot = nextRef.current;
          if (slot && photoCue.current !== slot.key && requestsPhoto(guideTail.current, slot.key)) {
            photoCue.current = slot.key; setStage(INSPECTION_STAGES.length - 1); setPhotoOpen(true);
          }
        }
        if (overflow.current) return;
        const fragment: InspectionFragment = { speaker, delta, ...timing, session: sequence };
        fragments.current.push(fragment);
        const full = [editedPrefix.current, formatInspectionConversation(fragments.current)].filter(Boolean).join("\n");
        if (full.length > INSPECTION_TRANSCRIPT_MAX || fragments.current.length > 2000) {
          fragments.current.pop(); overflow.current = true; setTranscriptLimit(true); stopIntent.current = "review";
          setMessage("Observation review limit reached. Voice is ending so you can review the captured findings.");
          if (voice.current) { setStatus("ending"); voice.current.stop(); }
          return;
        }
        transcriptRef.current = full;
        setTranscript(full); setApplied(false); setMarks(null); setUnresolved([]);
      }, (state, detail) => {
        if (signal.aborted || !current()) return;
        setStatus(state);
        if (detail) setMessage(detail);
        if (state === "ended" || state === "unconfirmed") {
          voice.current = null; setPlaybackBlocked(false);
          const intent = stopIntent.current;
          stopIntent.current = "none";
          if (intent === "review" && transcriptRef.current.trim() && (editedPrefix.current.trim() || fragments.current.some(f => f.speaker === "dealer" && f.delta.trim())))
            void prepareObservations(transcriptRef.current, false);
          else if (intent === "pause") setMessage(photoFlight.current?.conn ? "Your phone closed the voice connection during photo capture. Your inspection is retained; resume voice here if needed." : "Voice paused for your phone activity. Observations are retained. Continue taking photos, then finish and review.");
          else if (transcriptRef.current.trim()) setMessage("Voice stopped. Your observations are retained; prepare them for review when ready.");
        }
      }, blocked => { if (!signal.aborted && current()) setPlaybackBlocked(blocked); });
      if (!current() || signal.aborted) { conn.stop(); conn.close(); }
      else if (!conn.isClosed()) {
        voice.current = conn;
        if (overflow.current) { setStatus("ending"); conn.stop(); }
        else if (nextRef.current) conn.photoUpdate("The next required photograph, when the dealer reaches photos, is " + nextRef.current.label + ".");
        else conn.photoUpdate("All required photo slots already contain photographs.");
      }
    } catch (error) {
      if (current() && !signal.aborted) { setStatus("idle"); setMessage(voiceFailureMessage(error)); setPlaybackBlocked(false); }
    } finally { if (!signal.aborted && current()) { lock.current = false; setBusy(false); } }
  };
  const pickGuidedPhoto = async (key: PhotoKey, source: "camera" | "gallery") => {
    if (photoFlight.current || !current() || lock.current || nextRef.current?.key !== key) return;
    const conn = voice.current;
    const flight = { signal: abort.current.signal, conn: undefined as VoiceConnection | undefined, settled: false, resuming: false };
    photoFlight.current = flight;
    setPicking(true);
    if (conn && !conn.isClosed()) {
      stopIntent.current = "pause";
      if (conn.pauseForPhoto()) { flight.conn = conn; setStatus("photo-paused"); }
      else { setStatus("ending"); conn.stop(); }
    }
    try {
      // No await before pickPhoto: preserve the browser's camera/gallery user gesture.
      await vm.pickPhoto(key, source, true);
    } catch {
      if (photoFlight.current === flight && current() && !flight.signal.aborted) setMessage("Could not open the photo picker. Try again.");
    } finally {
      if (photoFlight.current === flight && current() && !flight.signal.aborted) {
        flight.settled = true;
        if (document.visibilityState === "visible") void resumePicker();
      }
    }
  };
  const endVoice = () => {
    if (voice.current) { stopIntent.current = "review"; setStatus("ending"); voice.current.stop(); }
    else {
      abort.current.abort(); abort.current = new AbortController(); lock.current = false;
      setStatus("idle"); setBusy(false); setPlaybackBlocked(false); setMessage("Connection cancelled. You can start again.");
    }
  };
  async function prepareObservations(text: string, explicit: boolean) {
    if (extraction.current || !current() || !text.trim()) return;
    if (!explicit && lastPrepared.current === text) return;
    extraction.current = true; lastPrepared.current = text; setPreparing(true); setMarks(null); setUnresolved([]);
    const signal = abort.current.signal;
    const request = new AbortController();
    const cancel = () => request.abort();
    signal.addEventListener("abort", cancel, { once: true });
    const timeout = setTimeout(cancel, 35_000);
    try {
      const res = await apiFetch("/api/inspection/conditions", { method: "POST", signal: request.signal, generation: session.current, body: JSON.stringify({ transcript: text }) });
      if (current() && !signal.aborted && !request.signal.aborted && transcriptRef.current === text) {
        const result = validateInspectionResult(res);
        setMarks(result.marks); setUnresolved(result.unresolved);
        setMessage(result.marks.length ? "Findings ready. Review and apply them to the vehicle." : "No definite entries prepared. Check the transcript and clarifications.");
      }
    } catch {
      if (current() && !signal.aborted) setMessage("Could not prepare the observations. Your transcript is retained. Try again or enter them manually.");
    } finally {
      clearTimeout(timeout); signal.removeEventListener("abort", cancel);
      if (!signal.aborted && current()) { extraction.current = false; setPreparing(false); }
    }
  }
  const extract = () => { void prepareObservations(transcriptRef.current, true); };
  const finishPhotos = () => {
    setPhotoOpen(false);
    if (next) return;
    if (voice.current) { stopIntent.current = "review"; setStatus("ending"); voice.current.stop(); }
    else if (!lock.current && transcriptRef.current.trim()) void prepareObservations(transcriptRef.current, false);
  };
  const changeTranscript = (value: string) => {
    transcriptRef.current = value;
    // Keep edited speaker labels intact; never turn the guide's suggestions into dealer evidence.
    editedPrefix.current = value; fragments.current = [];
    overflow.current = false; setTranscriptLimit(false); setTranscript(value); setMarks(null); setUnresolved([]); setApplied(false);
  };
  const preview = marks ? mergeReviewedInspectionMarks(vm.markedPanels, marks) : null;
  const apply = () => {
    if (!current() || !marks || !preview) return;
    const conflicts = new Set(preview.conflicts);
    const eligible = marks.filter(mark => !conflicts.has(mark.panel));
    if (eligible.length) vm.setMarkedPanels(existing => mergeReviewedInspectionMarks(existing, eligible).marks);
    setMarks(marks.filter(mark => conflicts.has(mark.panel)));
    setApplied(true);
    setMessage(conflicts.size ? "Compatible findings applied. Review the conflicting parts manually; existing values were kept." : "Reviewed findings applied to Body panels, Interior, Wheels, Mechanical and Detailing where applicable.");
  };
  const starting = STARTING.has(status);
  const active = starting || status === "listening" || status === "photo-paused";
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
      <GuideButton primary icon="camera" label={transcript ? "Resume guided inspection" : "Start live guided inspection"} onPress={open} testID="inspection-open" />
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
            : <GuideButton primary icon="chat" label={status === "ended" || status === "unconfirmed" ? "Restart voice session" : "Start voice session"} onPress={() => { void startVoice(); }} disabled={busy || ending || preparing || picking} testID="inspection-start-voice" />}
          {status === "listening" ? <Text style={s.mintText}>Say hello to begin, then describe what you see.</Text> : null}
          {playbackBlocked && active ? <GuideButton primary label="Enable voice audio" onPress={() => { void voice.current?.resumeAudio(); }} disabled={busy} icon="chat" /> : null}
          {status === "unconfirmed" ? <Text style={s.hint}>Voice ended without a confirmed close. Check your transcript.</Text> : null}
        </> : availability === "unavailable" ? <GuideButton label="Retry voice availability" onPress={checkAvailability} icon="refresh" /> : null}
        {!!message ? <View style={s.notice}><NavIcon name="info" size={18} color={C.amber} /><Text testID="inspection-voice-message" accessibilityLiveRegion="polite" style={[s.sub, { flex: 1, color: C.paper }]}>{message}</Text></View> : null}
      </View>
      {(!!transcript || !!guide || (availability === "enabled" && !active && !ending)) ? <View style={s.voicePanel}>
        <Pressable accessibilityRole="button" accessibilityLabel="Captured observations" accessibilityState={{ expanded: transcriptOpen }} testID="inspection-transcript-toggle"
          onPress={() => setTranscriptOpen(value => !value)} style={[s.sectionHead, { minHeight: 44 }]}>
          <View style={{ flex: 1 }}><Text style={s.sectionTitle}>Captured observations</Text>
            <Text style={s.hint}>{transcriptOpen ? "Tap to collapse" : transcript ? "Conversation retained · Tap to view" : "Tap to view or add observations"}</Text>
          </View>
          <Text style={[s.mintText, { fontSize: 21 }]}>{transcriptOpen ? "−" : "+"}</Text>
        </Pressable>
        {transcriptOpen ? active || ending ? <ScrollView style={{ maxHeight: 190 }} nestedScrollEnabled keyboardShouldPersistTaps="handled">
          <Text selectable testID="inspection-live-transcript" style={s.hint}>{transcript || guide || "Listening for observations…"}</Text>
        </ScrollView> : <>
          <Text style={s.hint}>Review or correct your spoken observations.</Text>
          <TextInput accessibilityLabel="Inspection observations" value={transcript} onChangeText={changeTranscript} multiline maxLength={INSPECTION_TRANSCRIPT_MAX}
            editable={!busy && !preparing} placeholder="Describe the condition…" placeholderTextColor="#82938D" style={[s.input, { maxHeight: 190 }]} />
        </> : null}
        {transcriptLimit ? <Text style={[s.hint, { color: C.amber }]}>Review limit reached. End voice to prepare findings.</Text> : null}
      </View> : null}
      {availability === "enabled" && !active && !ending ? <View style={s.voicePanel}>
        <Text style={s.sectionTitle}>Inspection findings</Text>
        <Text style={s.hint}>Review the prepared entries before applying them to your vehicle. Expand Captured observations to check or correct the conversation.</Text>
        {preparing ? <View style={s.sectionHead}><ActivityIndicator size="small" color={MINT} /><Text style={s.mintText}>Preparing all inspection findings…</Text></View> : null}
        <GuideButton primary icon="check" label={preparing ? "Preparing findings…" : "Prepare condition entries"} onPress={extract} disabled={busy || preparing || !transcript.trim()} />
        {unresolved.length ? <View style={s.notice}><View style={{ flex: 1 }}><Text style={s.sectionTitle}>Needs clarification</Text>{unresolved.map((item,i) => <Text key={i} style={s.sub}>{item}</Text>)}</View></View> : null}
        {applied ? <Text style={s.mintText}>Reviewed findings applied to the vehicle form below.</Text> : null}
        {marks !== null ? <>
          <Text style={s.hint}>{marks.length ? "Review every finding. Compatible conditions can be added to an existing part; conflicting values need manual review." : "No further entries to apply."}</Text>
          {marks.map(mark => <Text key={mark.panel} style={[s.sub, preview?.conflicts.includes(mark.panel) && { color: C.amber }]}>{panelText(mark)}{mark.note ? " · " + mark.note : ""}{mark.recon_zar ? " · R" + mark.recon_zar : ""}{preview?.conflicts.includes(mark.panel) ? " · Conflicts with existing assessment" : vm.markedPanels.some(p => p.panel === mark.panel) ? " · Existing part, compatible findings" : ""}</Text>)}
          {preview?.changed.length ? <GuideButton primary label={"Apply " + preview.changed.length + " reviewed findings"} icon="check" onPress={apply} disabled={busy || preparing} /> : null}
        </> : null}
      </View> : null}
      {stage === INSPECTION_STAGES.length - 1 ? <View style={s.voicePanel}>
        <Text style={s.sectionTitle}>Vehicle photographs</Text>
        {next ? <>
          <Text style={s.sub}>{PHOTO_GUIDANCE[next.key]}</Text>
          {nextCheck ? <Text accessibilityLiveRegion="polite" style={[s.hint, { color: nextCheck.status === "rejected" || nextCheck.status === "duplicate" ? C.red : MINT }]}>{nextCheck.message}</Text> : null}
          <GuideButton primary icon="camera" label={nextCheck?.status === "checking" ? "Checking vehicle photo…" : "Open " + next.label + " photo"} onPress={() => setPhotoOpen(true)} disabled={starting || ending || busy || nextCheck?.status === "checking"} />
          {status === "listening" ? <Text style={s.hint}>Voice is muted during the camera or gallery, then resumes when your phone returns if the connection survives.</Text> : null}
        </> : <Text style={s.mintText}>All required photographs captured. Review your report before submitting.</Text>}
        <Text style={s.hint}>Photo checks also appear in the shared slots below. Rejected photos do not fill a required slot.</Text>
      </View> : null}
      <View style={s.footer}>
        {stage > 0 ? <View style={{ flex: 1 }}><GuideButton label="Back" icon="back" onPress={() => setStage(stage - 1)} /></View> : null}
        {stage < INSPECTION_STAGES.length - 1 ? <View style={{ flex: 2 }}><GuideButton primary label="Next section" onPress={() => { setStage(stage + 1); if (stage + 1 === INSPECTION_STAGES.length - 1) setPhotoOpen(true); }} /></View> : null}
      </View>
      <GuideButton label={active ? "End voice and review" : "Close guide"} onPress={close} />
    </>}
    <Modal visible={photoOpen && stage !== null} transparent animationType="none" onRequestClose={() => { if (!photoFlight.current) setPhotoOpen(false); }}>
      <View style={s.photoOverlay}>
        <ScrollView contentContainerStyle={s.photoScroll} keyboardShouldPersistTaps="handled">
          <View style={s.photoSheet} accessibilityLabel="Guided vehicle photographs">
            <View style={s.sectionHead}><View style={s.iconDisc}><NavIcon name="camera" size={24} color={MINT} /></View>
              <View style={{ flex: 1 }}><Text style={s.badgeText}>REQUIRED VEHICLE PHOTOGRAPHS</Text>
              <Text style={s.heroTitle}>{next ? next.label : "All six photos captured"}</Text></View>
            </View>
            <View style={s.progress}>{[0,1,2,3,4,5].map(i => <View key={i} style={[s.track, { backgroundColor: i < Object.values(vm.photos).filter(Boolean).length ? MINT : "#40524F" }]} />)}</View>
            {next ? <>
              <Text style={s.sub}>{PHOTO_GUIDANCE[next.key]}</Text>
              {nextCheck ? <Text accessibilityLiveRegion="polite" style={[s.hint, { color: nextCheck.status === "rejected" || nextCheck.status === "duplicate" ? C.red : MINT }]}>{nextCheck.message}</Text> : null}
              <GuideButton primary icon="camera" label="Take photo" testID="inspection-photo-camera" onPress={() => { void pickGuidedPhoto(next.key, "camera"); }} disabled={picking || busy || nextCheck?.status === "checking"} />
              <GuideButton icon="gallery" label="Choose from gallery" testID="inspection-photo-gallery" onPress={() => { void pickGuidedPhoto(next.key, "gallery"); }} disabled={picking || busy || nextCheck?.status === "checking"} />
              <Text style={s.hint}>Use landscape. A rejected image stays on this view. Voice is muted while the picker is open and resumes on return if the connection survives.</Text>
            </> : <Text style={s.mintText}>All required photographs are present. Return to review your inspection.</Text>}
            {picking ? <Text accessibilityLiveRegion="polite" style={s.mintText}>Camera or gallery open · Voice muted</Text> : status === "photo-paused" ? <Text style={s.mintText}>Resuming your voice guide…</Text> : null}
            {!picking && next && (status === "ended" || status === "unconfirmed") ? <GuideButton primary icon="chat" label="Resume voice guide" onPress={() => { void startVoice(); }} disabled={busy || preparing || ending} testID="inspection-photo-resume-voice" /> : null}
            <GuideButton label={next ? "Continue inspection" : "Finish photos and review"} onPress={finishPhotos} disabled={picking} />
          </View>
        </ScrollView>
      </View>
    </Modal>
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
  photoOverlay: { flex: 1, backgroundColor: "#07100DEB", justifyContent: "flex-end" },
  photoScroll: { flexGrow: 1, justifyContent: "flex-end", padding: 16, paddingBottom: 28 },
  photoSheet: { padding: 18, gap: 14, borderRadius: 24, borderWidth: 1.5, borderColor: "#69CDA1", backgroundColor: "#1D2B2B" },
});
