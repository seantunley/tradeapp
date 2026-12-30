/** Optional phone-only guide. All changes are reviewable form edits; never submits a vehicle. */
import React, { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import Svg, { Defs, Ellipse, G, LinearGradient as ArtGradient, Path, Rect, Stop } from "react-native-svg";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import { INSPECTION_STAGES, validateInspectionResult, mergeReviewedInspectionMarks, formatInspectionConversation, INSPECTION_TRANSCRIPT_MAX, type InspectionFragment, emptyInspectionCoverage, inspectionResumeContext, inspectionPartName, readInspectionCues, updateSpokenFindings, type InspectionSectionState, type InspectionMode } from "@/src/features/submit/guidedInspection";
import { panelText, panelCostTotal, needsDescription, type MarkedPanel } from "@/src/features/submit/options";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";
import { useAuth } from "@/src/context/AuthContext";
import { useInspectionMode } from "@/src/features/submit/inspectionModePreference";
import { useAvaFeatures } from "@/src/features/ava/settings";
import type { CameraState } from "@/src/features/submit/inspectionCamera";
import { InspectionModeOptions, INSPECTION_MODE_LABELS } from "./InspectionModeOptions";
import { correctionItems, type Correction } from "@/src/features/submit/avaLearning";
import { AvaCorrections } from "./AvaCorrections";
import { readAppConfig } from "@/src/utils/appConfig";
import { apiFetch } from "@/src/api";
import { connectInspectionVoice, voiceFailureMessage, type VoiceConnection, type VoiceStatus } from "@/src/features/submit/inspectionVoice";
import { DECORATIVE } from "../InfoIcon";
import { C, HOME, radius } from "../tokens";
import { TYPE, body } from "../fonts";
import { NavIcon, type IconName } from "../NavIcon";
import { rand } from "../format";

const MINT = HOME.surfaces.mint[0];
type Status = VoiceStatus | "idle" | "ending" | "paused";
const STARTING = new Set<Status>(["permission", "connecting", "waiting"]);
/** Notes typed or kept, or something the dealer said: the guide's own words are no observation. */
const dealerSpoke = (typed: string, said: InspectionFragment[]) => !!typed.trim() || said.some(f => f.speaker === "dealer" && !!f.delta.trim());
const NOTES_HERE = "Your notes are still here. Resume or finish to fill the form.";
const STATUS_TEXT: Record<Status,string> = {
  paused: "Voice paused · Microphone muted",
  idle: "Ready when you are", permission: "Waiting for microphone permission…",
  connecting: "Connecting voice guidance…", waiting: "Recording · Connecting to Ava…",
  listening: "Microphone on · Listening", ending: "Ending voice session…",
  ended: "Session ended", unconfirmed: "Voice session interrupted",
};

/** Lightweight vector artwork, based on the approved mint/gunmetal scan-phone mockup.
 * No remote image, animation loop, camera stream or extra bundle dependency.
 */
function ScanArt() {
  return <Svg width={108} height={116} viewBox="0 0 108 116" {...DECORATIVE}>
    <Defs>
      <ArtGradient id="inspect-metal" x1="0" y1="0" x2="1" y2="1">
        <Stop offset="0" stopColor="#C2EDE0" /><Stop offset="0.22" stopColor="#536E6B" /><Stop offset="0.55" stopColor="#142524" /><Stop offset="1" stopColor="#567B6F" />
      </ArtGradient>
      <ArtGradient id="inspect-screen" x1="0" y1="0" x2="1" y2="1"><Stop offset="0" stopColor="#243F39" /><Stop offset="1" stopColor="#0A1719" /></ArtGradient>
      <ArtGradient id="inspect-orbit" x1="0" y1="0" x2="1" y2="0"><Stop offset="0" stopColor="#37D89C" stopOpacity=".18" /><Stop offset="0.55" stopColor="#ACFFE0" /><Stop offset="1" stopColor="#30BE85" stopOpacity=".45" /></ArtGradient>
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
  const generation = useSyncExternalStore(subscribeAuthGeneration, authGeneration, authGeneration);
  return <InspectionSession key={generation} generation={generation} vm={vm} />;
}

function CameraPreview({ stream }: { stream: MediaStream }) {
  const preview = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = preview.current;
    if (!video) return;
    video.srcObject = stream;
    return () => { video.srcObject = null; };
  }, [stream]);
  // Only mounted for a negotiated browser stream, never on a native screen.
  return <video ref={preview} autoPlay playsInline muted aria-label="Live camera preview"
    style={{ width: "100%", height: 164, objectFit: "contain", backgroundColor: "#101517", borderRadius: 10 }} />;
}

function InspectionSession({ vm, generation }: { vm: SubmitVehicleVM; generation: number }) {
  const { user } = useAuth();
  const features = useAvaFeatures();
  const [camera, setCamera] = useState<CameraState>("off");
  const [permitVideo, allowVideo] = useState(false);
  const [tools, setTools] = useState({ camera: false, recon: false });
  const [availability, setAvailability] = useState<"loading" | "enabled" | "unavailable">("loading");
  const preference = useInspectionMode(availability === "enabled" ? user?.id : undefined);
  const [sessionMode, setSessionMode] = useState<InspectionMode | null>(null);
  const mode = sessionMode ?? preference.mode;
  const isGuided = mode === "guided";
  const [kept] = useState(() => vm.inspectionNotes?.get() ?? null); // left on this step before, not in the form yet
  const [open, setOpen] = useState(!!kept);
  // A retry or restored form can open the notice before a mode is available.
  if (open && sessionMode === null && availability === "enabled" && preference.ready) {
    setSessionMode(preference.mode);
  }
  const [stage, setStage] = useState(kept?.stage ?? 0);
  const [coverage, setCoverage] = useState<InspectionSectionState[]>(kept?.coverage ?? emptyInspectionCoverage);
  const [coverageOpen, setCoverageOpen] = useState(false);
  const [spokenMarks, setSpokenMarks] = useState<MarkedPanel[]>(kept?.marks ?? []);
  const [findingsOpen, setFindingsOpen] = useState(false);
  const [status, setStatus] = useState<Status>("idle");
  const [transcript, setTranscript] = useState(kept?.text ?? "");
  const [transcriptOpen, setTranscriptOpen] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [applied, setApplied] = useState<{ changed: number; skipped: number; descriptions: number; conflicts: MarkedPanel[]; corrections: Correction[] } | null>(null);
  const [message, setMessage] = useState(kept ? NOTES_HERE : "");
  const [playbackBlocked, setPlaybackBlocked] = useState(false);
  const voice = useRef<VoiceConnection | null>(null);
  useEffect(() => {
    if (!features.live_video) voice.current?.camera?.stop();
  }, [features.live_video]);
  const abort = useRef(new AbortController());
  const form = useRef(vm.formEpoch.current);
  const latest = useRef(vm);
  useLayoutEffect(() => { latest.current = vm; }, [vm]);
  const connecting = useRef(false);
  const extraction = useRef(false);
  const fragments = useRef<InspectionFragment[]>([]);
  const transcriptRef = useRef(kept?.text ?? "");
  const editedPrefix = useRef(kept?.text ?? "");
  const voiceSequence = useRef(0);
  const overflow = useRef(false);
  const [atLimit, setAtLimit] = useState(false);
  const intent = useRef<"finish" | "pause" | null>(null);
  const stageRef = useRef(kept?.stage ?? 0);
  const coverageRef = useRef(coverage);
  const cueTail = useRef("");
  const cueStart = useRef<number | undefined>(undefined);
  const resuming = useRef(false);
  const current = () => !abort.current.signal.aborted && generation === authGeneration() && form.current === vm.formEpoch.current;
  const audio = vm.inspectionAudio;
  // The recording may upload before the voice connection delivers its final words.
  // Keep the same form in place through both the closing handshake and extraction.
  const filling = preparing || status === "ending";
  const setFilling = audio?.setFilling;
  useLayoutEffect(() => {
    if (!filling) return;
    setFilling?.(true);
    return () => setFilling?.(false);
  }, [filling, setFilling]);

  useEffect(() => {
    if (abort.current.signal.aborted) abort.current = new AbortController();
    const release = () => {
      abort.current.abort();
      voice.current?.close();
      voice.current = null;
    };
    const hidden = () => {
      if (document.visibilityState !== "hidden") return;
      if (voice.current) {
        if (intent.current !== "finish") intent.current = "pause";
        setStatus("ending"); voice.current.stop();
      } else if (connecting.current) {
        release(); abort.current = new AbortController(); connecting.current = false;
        setStatus("idle"); setMessage("Voice stopped when you left the app. Start again when ready.");
      }
    };
    const unsub = subscribeAuthGeneration(release);
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", hidden);
    return () => { release(); unsub(); if (typeof document !== "undefined") document.removeEventListener("visibilitychange", hidden); };
  }, []);
  // Every word so far stays with the form, whichever step the dealer moves to, until it has filled the form (#1499).
  const notes = vm.inspectionNotes;
  useEffect(() => {
    const waiting = transcript.trim() && dealerSpoke(editedPrefix.current, fragments.current);
    notes?.set(waiting && !applied ? { text: transcript, stage, coverage, marks: spokenMarks } : null);
  }, [notes, transcript, applied, stage, coverage, spokenMarks]);
  const askAvailability = () => {
    const signal = abort.current.signal;
    void readAppConfig().then(c => {
      if (current() && !signal.aborted) setAvailability(c.features?.guided_inspection === true ? "enabled" : "unavailable");
    }).catch(() => {
      if (current() && !signal.aborted) setAvailability("unavailable");
    });
  };
  const checkAvailability = () => { setAvailability("loading"); askAvailability(); };
  // The closed card already offers a mode choice. Check the feature before enabling those controls.
  const askFirst = useRef(askAvailability);
  useEffect(() => { askFirst.current(); }, []);
  const noteCoverage = (index: number, outcome: InspectionSectionState) => {
    const updated = coverageRef.current.map((item, i) => i === index ? outcome : item);
    coverageRef.current = updated; setCoverage(updated);
  };
  const goSection = (index: number, outcome?: "reviewed" | "skipped", fromVoice = false) => {
    if (!current() || !INSPECTION_STAGES[index]) return;
    if (outcome) noteCoverage(stageRef.current, outcome);
    stageRef.current = index; setStage(index);
    if (!fromVoice) voice.current?.photoUpdate("The dealer selected " + INSPECTION_STAGES[index].title + ". " +
      (outcome ? "The previous section was " + outcome + ". " : "") + "Continue with this section.");
  };
  const changeTranscript = (value: string) => {
    transcriptRef.current = editedPrefix.current = value;
    fragments.current = [];
    overflow.current = false; setAtLimit(false);
    setTranscript(value); setSpokenMarks([]);
  };
  const openAssistant = () => {
    if (applied) {
      changeTranscript(""); setApplied(null);
      stageRef.current = 0; setStage(0);
      coverageRef.current = emptyInspectionCoverage(); setCoverage(coverageRef.current);
      setCoverageOpen(false); setFindingsOpen(false);
    }
    // A late refresh must not change the mode named on the button the dealer tapped.
    setOpen(true); setStatus("idle"); setSessionMode(availability === "enabled" ? mode : null); setMessage(""); setTranscriptOpen(false);
    if (availability === "unavailable") checkAvailability();
  };

  // One extraction per finish. Always merge against current form values, including
  // changes made after the microphone started or while the request was in flight.
  async function fillForm() {
    if (extraction.current || !current()) return;
    const text = transcriptRef.current;
    if (!text.trim() || !dealerSpoke(editedPrefix.current, fragments.current)) {
      setMessage("No observations captured. Start again or use the form below.");
      return;
    }
    extraction.current = true; setPreparing(true); setMessage("");
    const signal = abort.current.signal;
    const request = new AbortController();
    const cancel = () => request.abort();
    signal.addEventListener("abort", cancel, { once: true });
    const timeout = setTimeout(() => request.abort(), 35_000);
    try {
      const res = await apiFetch("/api/inspection/conditions", { method: "POST", signal: request.signal,
        generation, body: JSON.stringify({ transcript: text }) });
      if (!current() || signal.aborted || transcriptRef.current !== text) return;
      if (request.signal.aborted) throw new Error("Inspection timed out");
      const result = validateInspectionResult(res);
      const merged = mergeReviewedInspectionMarks(latest.current.markedPanels, result.marks, latest.current.panelPhotos);
      if (merged.changed.length) latest.current.setMarkedPanels(existing =>
        current() && !signal.aborted ? mergeReviewedInspectionMarks(existing, result.marks, latest.current.panelPhotos).marks : existing);
      setApplied({ changed: merged.changed.length, skipped: result.skipped,
        corrections: correctionItems(latest.current.markedPanels, merged.marks),
        descriptions: merged.marks.filter(m => merged.changed.includes(m.panel) && needsDescription(m)).length,
        conflicts: result.marks.filter(m => merged.conflicts.includes(m.panel)) });
      setTranscriptOpen(false); setOpen(false); setSessionMode(null);
    } catch {
      if (current() && !signal.aborted) setMessage("Couldn’t fill the form. Your notes are still here. Try again or enter them below.");
    } finally {
      clearTimeout(timeout); signal.removeEventListener("abort", cancel);
      if (!signal.aborted) { extraction.current = false; setPreparing(false); }
    }
  }
  const finish = () => {
    if (intent.current === "finish" || extraction.current || !current()) return;
    if (!voice.current && !connecting.current) { void fillForm(); return; }
    intent.current = "finish"; setStatus("ending");
    voice.current?.stop();
  };
  const startVoice = async () => {
    if (connecting.current || voice.current || extraction.current || !current() || overflow.current ||
        availability !== "enabled" || !preference.ready || !audio.capture) return;
    const selectedMode = mode;
    setSessionMode(selectedMode);
    connecting.current = true; setStatus("permission"); setMessage(""); setPlaybackBlocked(false);
    setTools({ camera: false, recon: false }); setCamera("off");
    allowVideo(false);
    const sequence = ++voiceSequence.current;
    cueTail.current = ""; cueStart.current = undefined; intent.current = null;
    const signal = abort.current.signal;
    let closed = false;
    // Exclude advice only during the relevant reply or camera share. Retain
    // subsequent guided questions so a short dealer answer keeps its context.
    let estimate: { answering: boolean; startMs?: number } | undefined;
    let sharing = false, skippedGuide = false;
    const valid = () => current() && !signal.aborted && voiceSequence.current === sequence;
    try {
      const conn = await connectInspectionVoice(generation, signal, (speaker, delta, timing, cues) => {
        if (!valid() || closed || overflow.current) return;
        // The last words of the price question may arrive after delegation.
        if (estimate && delta.trim()) {
          if (speaker === "guide" && !estimate.answering) {
            estimate = { answering: true, startMs: timing?.startMs };
          } else if (speaker === "dealer" && estimate.answering &&
              (estimate.startMs === undefined || timing?.startMs === undefined || timing.startMs >= estimate.startMs)) {
            estimate = undefined;
          }
        }
        const advice = speaker === "guide" && (!!estimate || sharing);
        if (advice) skippedGuide = true;
        else {
          const fragment: InspectionFragment = { speaker, delta, ...timing, session: sequence, newTurn: skippedGuide };
          if (skippedGuide) { cueTail.current = ""; cueStart.current = undefined; skippedGuide = false; }
          fragments.current.push(fragment);
          const full = [editedPrefix.current, formatInspectionConversation(fragments.current)].filter(Boolean).join("\n");
          if (full.length > INSPECTION_TRANSCRIPT_MAX || fragments.current.length > 2000) {
            fragments.current.pop(); overflow.current = true; setAtLimit(true); finish(); return;
          }
          transcriptRef.current = full; setTranscript(full);
        }
        if (speaker !== "guide") {
          // Transcript streams can arrive interleaved. An older dealer turn
          // cannot interrupt a sentence Ava started after that turn.
          if (cueStart.current === undefined || timing?.startMs === undefined || timing.startMs >= cueStart.current) {
            cueTail.current = ""; cueStart.current = undefined;
          }
          return;
        }
        const parsed = readInspectionCues(cueTail.current, delta, cues);
        if (!parsed.tail.trim()) cueStart.current = undefined;
        else if (!cueTail.current.trim() || parsed.tail.length <= delta.length) cueStart.current = timing?.startMs;
        cueTail.current = parsed.tail;
        for (const cue of parsed.cues) {
          if (cue.kind === "finish" && !intent.current) { finish(); return; }
          if (selectedMode !== "guided") continue;
          if (cue.kind === "stage") goSection(cue.stage, undefined, true);
          else if (cue.kind === "coverage" && cue.stage === stageRef.current) noteCoverage(cue.stage, cue.outcome);
          else if (!advice && (cue.kind === "finding" || cue.kind === "withdraw")) setSpokenMarks(existing => updateSpokenFindings(existing, cue));
        }
      }, (state, detail) => {
        if (!valid() || closed) return;
        setStatus(state);
        if (detail) setMessage(detail);
        if (state !== "ended" && state !== "unconfirmed") return;
        closed = true;
        voice.current = null; setPlaybackBlocked(false);
        const action = intent.current;
        intent.current = null;
        if (action === "finish") void fillForm();
        else if (!detail && transcriptRef.current.trim()) setMessage(NOTES_HERE);
      }, blocked => { if (valid() && !closed) setPlaybackBlocked(blocked); },
      transcriptRef.current.trim() ? inspectionResumeContext(transcriptRef.current, stageRef.current, coverageRef.current) : undefined,
      selectedMode, audio.capture, {
        vehicle: { year: vm.yearRegistered, make: vm.make, model: vm.model },
        onCamera: features.live_video && permitVideo ? state => {
          sharing = typeof state !== "string";
          if (valid() && !closed) setCamera(state);
        } : undefined,
        onEstimate: () => { estimate = { answering: false }; },
        reconVehicle: features.recon_voice && !vm.unseen && vm.make && vm.model ? {
          make: vm.make, model: vm.model, derivative: vm.derivative, body_type: vm.bodyType,
          year: vm.yearOfProduction ?? vm.yearRegistered, warranty: vm.factoryWarrantyStatus,
        } : undefined,
      });
      if (!valid() || closed) conn.close();
      else if (!conn.isClosed()) {
        voice.current = conn;
        setTools({ camera: !!conn.camera, recon: !!conn.reconVoice });
        if (intent.current === "finish") conn.stop();
      }
    } catch (error) {
      if (valid() && !closed) { setStatus("idle"); setMessage(voiceFailureMessage(error)); setPlaybackBlocked(false); }
    } finally { if (valid()) connecting.current = false; }
  };
  const cancelConnection = () => {
    abort.current.abort(); abort.current = new AbortController();
    voice.current?.close(); voice.current = null; connecting.current = false;
    setStatus("idle"); setPlaybackBlocked(false); setMessage("Connection cancelled.");
  };
  const pauseVoice = () => {
    if (!voice.current || !current()) return;
    if (voice.current.pauseForPhoto("break")) {
      intent.current = "pause"; setStatus("paused"); setMessage("Paused for up to one minute.");
    }
  };
  const resumeVoice = async () => {
    const conn = voice.current;
    if (!conn || resuming.current || !current()) return;
    resuming.current = true;
    try {
      const ok = await conn.resumeAfterPhoto();
      if (!current() || conn !== voice.current || intent.current !== "pause") return;
      if (ok && document.visibilityState === "visible" && !conn.isClosed()) {
        intent.current = null; setStatus("listening"); setMessage("");
        if (isGuided) conn.photoUpdate("The dealer resumed the inspection. Continue " + INSPECTION_STAGES[stageRef.current].title + ".");
      } else { setStatus("ending"); conn.stop(); }
    } finally { resuming.current = false; }
  };
  const starting = STARTING.has(status);
  const live = status === "listening" || status === "paused";
  const busy = starting || live || status === "ending" || preparing;
  const ready = availability === "enabled" && !busy;
  const conversation = <View style={s.voicePanel}>
    <Pressable accessibilityRole="button" accessibilityLabel="Captured observations" accessibilityState={{ expanded: transcriptOpen }}
      testID="inspection-transcript-toggle" onPress={() => setTranscriptOpen(value => !value)} style={[s.sectionHead, { minHeight: 44 }]}>
      <Text style={[s.sectionTitle, { flex: 1 }]}>Captured observations</Text>
      <Text style={s.mintText}>{transcriptOpen ? "−" : "+"}</Text>
    </Pressable>
    {transcriptOpen ? <>
      {applied?.conflicts.map(mark => <Text key={mark.panel} style={[s.sub, { color: C.amber }]}>
        {panelText(mark)}{mark.note ? " · " + mark.note : ""}{mark.recon_zar !== undefined ? " · " + rand(mark.recon_zar) : ""} · Existing value kept
      </Text>)}
      {busy || applied ? <ScrollView style={{ maxHeight: 190 }} nestedScrollEnabled keyboardShouldPersistTaps="handled">
        <Text selectable testID="inspection-live-transcript" style={s.hint}>{transcript || "Listening for observations…"}</Text>
      </ScrollView> : <TextInput accessibilityLabel="Inspection observations" value={transcript} onChangeText={changeTranscript}
        multiline maxLength={INSPECTION_TRANSCRIPT_MAX} placeholder="Describe the condition…" placeholderTextColor="#82938D"
        style={[s.input, { maxHeight: 190 }]} />}
    </> : null}
  </View>;
  return <View style={s.card} testID="guided-inspection">
    <LinearGradient colors={["#29473F", "#1E2C2D", "#141C20"]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={StyleSheet.absoluteFill} pointerEvents="none" />
    <View style={s.accent} pointerEvents="none" />
    {!open ? <>
      {applied ? <>
        <Text accessibilityLiveRegion="polite" testID="inspection-applied" style={s.sectionTitle}>
          {applied.changed ? "Ava updated " + applied.changed + (applied.changed === 1 ? " item" : " items") : "No new entries"} · Check the form below
        </Text>
        {applied.conflicts.length ? <Text style={[s.sub, { color: C.amber }]}>
          {applied.conflicts.length === 1 ? "Your entry for " + inspectionPartName(applied.conflicts[0].panel) + " was kept." :
            "Kept " + applied.conflicts.length + " existing entries."} See captured observations for details.
        </Text> : null}
        {applied.descriptions ? <Text style={[s.sub, { color: C.amber }]}>
          {applied.descriptions} {applied.descriptions === 1 ? "entry needs" : "entries need"} an English description. See captured observations.
        </Text> : null}
        {applied.skipped ? <Text style={[s.sub, { color: C.amber }]}>
          {applied.skipped} {applied.skipped === 1 ? "observation wasn’t" : "observations weren’t"} added. See captured observations.
        </Text> : null}
        {atLimit ? <Text style={[s.sub, { color: C.amber }]}>The session reached its limit. Check the last observation in the form.</Text> : null}
        {audio.error && !audio.retry ? <Text accessibilityLiveRegion="polite" style={[s.sub, { color: C.amber }]}>{audio.error}</Text> : null}
        {features.learning && applied.corrections.length ?
          <AvaCorrections vm={vm} items={applied.corrections} generation={generation} /> : null}
        {conversation}
      </> : <>
        <View style={s.hero}>
          <ScanArt />
          <View style={s.heroCopy}>
            <View style={s.badge}><View style={s.dot} /><Text style={s.badgeText}>AVA · AUTOMOTIVE VALUATION ASSISTANT</Text></View>
            <Text style={s.heroTitle}>{isGuided ? "Walk it. Check it." : "You talk. I take notes."}</Text>
            <Text style={s.sub}>Describe the vehicle’s condition and any repair costs. Ava fills in the form when you finish.</Text>
          </View>
        </View>
        {preference.loadError ? <Text style={s.hint}>Couldn’t load your usual mode. Choose one below for this inspection.</Text> : null}
        <InspectionModeOptions mode={mode} onChange={preference.select} disabled={availability !== "enabled" || !preference.ready}
          saving={preference.saving} saveError={preference.saveError} />
      </>}
      {availability === "loading" ? <Text accessibilityLiveRegion="polite" style={s.hint}>Checking availability…</Text> : null}
      <GuideButton primary={!applied} icon="chat" label={applied ? "Add more observations" : transcript ? "Resume inspection" : isGuided ? "Start guided inspection" : "Start note-taking"}
        onPress={openAssistant} disabled={availability === "loading" || !preference.ready} testID="inspection-open" />
    </> : <>
      <Text style={s.badgeText}>AVA · {INSPECTION_MODE_LABELS[mode].toUpperCase()}</Text>
      {isGuided && live ? <>
        <View style={s.sectionHead}>
          <Text style={[s.heroTitle, { flex: 1 }]}>{INSPECTION_STAGES[stage].title}</Text>
          <Text style={s.hint}>{stage + 1} of {INSPECTION_STAGES.length}</Text>
        </View>
        <View style={s.progress} accessibilityElementsHidden>
          {INSPECTION_STAGES.map((item, i) => <View key={item.title} style={[s.track, { backgroundColor: coverage[i] === "reviewed" ? MINT : i === stage ? "#599F83" : coverage[i] === "skipped" ? C.amber : "#40524F" }]} />)}
        </View>
        <Text style={s.sub}>{INSPECTION_STAGES[stage].instruction}</Text>
      </> : !isGuided && live ? <Text testID="inspection-note-taker" style={s.sub}>Describe what you see in any order. Take your time.</Text> : null}
      <View style={s.voicePanel}>
        <View style={s.sectionHead}>
          {starting || status === "ending" || preparing || availability === "loading" ? <ActivityIndicator size="small" color={MINT} /> :
            <View style={[s.dot, { backgroundColor: audio.recording && status === "listening" ? C.red : "#839B94" }]} />}
          <Text testID="inspection-voice-status" accessibilityLiveRegion="polite" style={[s.sub, { flex: 1 }]}>
            {availability === "loading" ? "Checking availability…" : availability === "unavailable" ? "Voice unavailable · Continue manually"
              : preparing ? "Filling in the form…" : status === "listening" && audio.recording ? "Recording · Ava is listening" : STATUS_TEXT[status]}
          </Text>
        </View>
        {status === "listening" && !transcript.trim() ? <Text style={s.sub}>Say “Hi” to Ava or start describing the vehicle.</Text> : null}
        {ready ? <>
          <Text style={s.sub}>Your voice and Ava’s are recorded and saved privately with this vehicle. Audio is processed externally for up to 10 minutes.</Text>
          <Text style={s.hint}>Your greeting name and vehicle year, make and model may also be shared for this call. Change your name setting in Profile. Get everyone’s permission before recording. Keep personal details out of the conversation.</Text>
          {features.live_video && !atLimit ? <View style={{ flexDirection: "row", alignItems: "center", gap: 12, minHeight: 48 }}>
            <View style={{ flex: 1 }}>
              <Text style={s.sub}>Allow rear camera for this session</Text>
              <Text style={s.hint}>Only Share camera sends video for external processing. Keep faces and documents out of view.</Text>
            </View>
            <Switch accessibilityLabel="Allow rear camera for this session" testID="inspection-allow-video"
              value={permitVideo} onValueChange={allowVideo} />
          </View> : null}
          {transcript.trim() ? <GuideButton primary label="Finish and fill form" onPress={finish} testID="inspection-finish-retained" /> : null}
          {!atLimit ? <GuideButton primary={!transcript.trim()} icon="chat" label={transcript.trim() ? "Agree and resume recording" : "Agree and start recording"}
            onPress={() => { void startVoice(); }} disabled={!audio.capture || !preference.ready || audio.saving || !!audio.retry} testID="inspection-start-voice" /> : null}
        </> : null}
        {starting ? <GuideButton icon="x" label="Cancel connection" onPress={cancelConnection} testID="inspection-stop-voice" /> : null}
        {live ? <>
          <Text style={s.hint}>Say “I’m done” or tap Finish to fill in the form below.</Text>
          <GuideButton primary icon="check" label="Finish" onPress={finish} testID="inspection-stop-voice" />
          {status === "listening" ? <GuideButton label="Pause" onPress={pauseVoice} testID="inspection-pause-voice" /> :
            <GuideButton label="Resume" onPress={() => { void resumeVoice(); }} testID="inspection-resume-paused" />}
          {status === "listening" && tools.camera && features.live_video ? <>
            {typeof camera !== "string" ? <>
              <Text style={s.sub} accessibilityLiveRegion="polite">Sharing camera · Ask Ava what she sees. Say your own findings to add them.</Text>
              <CameraPreview stream={camera} />
            </> : camera === "failed" ? <Text style={s.hint} accessibilityLiveRegion="polite">Couldn’t share the rear camera. You can keep talking.</Text> :
              <Text style={s.hint}>Optional live video is processed externally. TradeApp saves no video. Keep people and personal details out of view.</Text>}
            {camera === "off" || camera === "failed" ?
              <GuideButton icon="camera" label="Share camera with Ava" testID="inspection-share-video" onPress={() => { void voice.current?.camera?.start(); }} /> :
              <GuideButton icon="x" label={camera === "starting" ? "Cancel camera" : "Stop sharing camera"} testID="inspection-stop-video" onPress={() => voice.current?.camera?.stop()} />}
          </> : null}
          {status === "listening" && tools.recon && features.recon_voice ?
            <Text style={s.hint}>Ask “How much to respray the bonnet?” Ava checks saved estimates only. Say your own cost to enter it.</Text> : null}
          {playbackBlocked && status === "listening" ? <GuideButton label="Enable voice audio" onPress={() => { void voice.current?.resumeAudio(); }} icon="chat" /> : null}
        </> : null}
        {audio.saving ? <Text accessibilityLiveRegion="polite" style={s.hint}>Saving recording…</Text> : null}
        {audio.error ? <Text accessibilityLiveRegion="polite" style={[s.hint, { color: C.amber }]}>{audio.error}{audio.retry ? " Check the recording below." : ""}</Text> : null}
        {availability === "unavailable" ? <GuideButton label="Retry voice availability" onPress={checkAvailability} icon="refresh" /> : null}
        {!!message ? <View style={s.notice}><NavIcon name="info" size={18} color={C.amber} /><Text testID="inspection-voice-message" accessibilityLiveRegion="polite" style={[s.sub, { flex: 1, color: C.paper }]}>{message}</Text></View> : null}
      </View>
      {isGuided && live ? <>
        <Pressable accessibilityRole="button" accessibilityLabel="Inspection progress" accessibilityState={{ expanded: coverageOpen }} testID="inspection-coverage-toggle"
          onPress={() => setCoverageOpen(value => !value)} style={[s.sectionHead, { minHeight: 44 }]}>
          <Text style={[s.sectionTitle, { flex: 1 }]}>Inspection progress</Text>
          <Text style={s.mintText}>{coverageOpen ? "−" : "+"}</Text>
        </Pressable>
        {coverageOpen ? <View style={s.voicePanel}>
          {INSPECTION_STAGES.map((item, index) => <Pressable key={item.title} accessibilityRole="button" testID={"inspection-section-" + index}
            onPress={() => goSection(index)} style={[s.sectionHead, { minHeight: 44 }]}>
            <Text style={[s.sub, { flex: 1 }]}>{item.title}</Text>
            <Text style={s.hint}>{coverage[index] === "reviewed" ? "Checked" : coverage[index] === "skipped" ? "Skipped" : "Pending"}</Text>
          </Pressable>)}
          {stage > 0 ? <GuideButton label="Back" icon="back" onPress={() => goSection(stage - 1)} /> : null}
          {stage < INSPECTION_STAGES.length - 1 ? <>
            <GuideButton label="Next section" onPress={() => goSection(stage + 1, "reviewed")} />
            <GuideButton label="Skip section" onPress={() => goSection(stage + 1, "skipped")} />
          </> : null}
        </View> : null}
        {spokenMarks.length ? <View style={s.voicePanel}>
          <Pressable accessibilityRole="button" accessibilityLabel="Spoken findings" accessibilityState={{ expanded: findingsOpen }}
            testID="inspection-spoken-findings" onPress={() => setFindingsOpen(value => !value)} style={[s.sectionHead, { minHeight: 44 }]}>
            <Text style={[s.sectionTitle, { flex: 1 }]}>Spoken recon so far</Text>
            <Text style={s.mintText} testID="inspection-spoken-total">{spokenMarks.some(m => m.recon_zar !== undefined) ? rand(panelCostTotal(spokenMarks)) : "No cost yet"}</Text>
          </Pressable>
          {findingsOpen ? spokenMarks.map(mark => <Text key={mark.panel} style={s.sub}>{panelText(mark)}{mark.recon_zar !== undefined ? " · " + rand(mark.recon_zar) : ""}</Text>) : null}
        </View> : null}
      </> : null}
      {!!transcript || live || ready ? conversation : null}
      {!busy ? <GuideButton label="Close assistant" onPress={() => { setOpen(false); setSessionMode(null); }} /> : null}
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
  progress: { flexDirection: "row", gap: 5 },
  track: { flex: 1, height: 5, borderRadius: 3 },
  voicePanel: { padding: 12, gap: 10, borderRadius: 16, backgroundColor: "#152321", borderWidth: 1, borderColor: "#3D5F55" },
  notice: { flexDirection: "row", alignItems: "flex-start", gap: 8, backgroundColor: "#3D3025", padding: 10, borderRadius: 10 },
  input: { ...TYPE.textMd, color: C.white, borderColor: "#607E73", borderWidth: 1, padding: 12, minHeight: 90, borderRadius: radius.field, backgroundColor: "#172421" },
});
