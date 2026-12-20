/** Optional phone-only guide. All changes are reviewable form edits; never submits a vehicle. */
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import Svg, { Defs, Ellipse, G, LinearGradient as ArtGradient, Path, Rect, Stop } from "react-native-svg";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import { INSPECTION_STAGES, nextRequiredPhoto, PHOTO_GUIDANCE, validateInspectionResult, mergeReviewedInspectionMarks, formatInspectionConversation, requestsPhoto, INSPECTION_TRANSCRIPT_MAX, type InspectionFragment, emptyInspectionCoverage, inspectionResumeContext, inspectionPartName, readInspectionCues, updateSpokenFindings, type InspectionSectionState, type InspectionMode } from "@/src/features/submit/guidedInspection";
import { panelText, panelCostTotal, photoSlots, statesFor, PHOTO_ORDER, type MarkedPanel, type PhotoKey } from "@/src/features/submit/options";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";
import { useAuth } from "@/src/context/AuthContext";
import { useInspectionMode } from "@/src/features/submit/inspectionModePreference";
import { InspectionModeOptions, INSPECTION_MODE_LABELS } from "./InspectionModeOptions";
import { readAppConfig } from "@/src/utils/appConfig";
import { apiFetch } from "@/src/api";
import { connectInspectionVoice, voiceFailureMessage, type VoiceConnection, type VoiceStatus } from "@/src/features/submit/inspectionVoice";
import { C, HOME, radius } from "../tokens";
import { TYPE, body } from "../fonts";
import { NavIcon, type IconName } from "../NavIcon";
import { rand } from "../format";

const MINT = HOME.surfaces.mint[0];
type Status = VoiceStatus | "idle" | "ending" | "photo-paused" | "paused";
const STARTING = new Set<Status>(["permission", "connecting", "waiting"]);
const STATUS_TEXT: Record<Status,string> = {
  "photo-paused": "Voice muted · Taking photo",
  paused: "Voice paused · Microphone muted",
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
  const { user } = useAuth();
  const preference = useInspectionMode(user?.id);
  // Freeze the selected personality for the lifetime of a connection; preferences never restart voice.
  const [sessionMode, setSessionMode] = useState<InspectionMode | null>(null);
  const mode = sessionMode ?? preference.mode;
  const isGuided = mode === "guided";
  const [stage, setStage] = useState<number | null>(null);
  const [coverage, setCoverage] = useState<InspectionSectionState[]>(emptyInspectionCoverage);
  const [coverageOpen, setCoverageOpen] = useState(false);
  const [spokenMarks, setSpokenMarks] = useState<MarkedPanel[]>([]);
  const [findingsOpen, setFindingsOpen] = useState(false);
  const [damagePanel, setDamagePanel] = useState<string | null>(null);
  const [damageCondition, setDamageCondition] = useState<string | null>(null);
  const [summaryRequested, setSummaryRequested] = useState(false);
  const [summaryReady, setSummaryReady] = useState(false);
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
  const photoAttempt = useRef<PhotoKey | null>(null);
  const overflow = useRef(false);
  const stopIntent = useRef<"review" | "pause" | "none">("none");
  const stageRef = useRef(0);
  const coverageRef = useRef<InspectionSectionState[]>(emptyInspectionCoverage());
  const cueTail = useRef("");
  const offeredDamage = useRef(new Set<string>());
  const manualResume = useRef(false);
  const breakPaused = useRef(false);
  // Only a picker launched by our explicit guided camera/gallery press may keep the muted peer alive.
  const photoFlight = useRef<{ signal: AbortSignal; conn?: VoiceConnection; settled: boolean; resuming: boolean; keepPaused: boolean } | null>(null);
  const current = () => !abort.current.signal.aborted && session.current === authGeneration() && form.current === vm.formEpoch.current;
  const next = nextRequiredPhoto(vm.photos);
  const nextCheck = next ? vm.photoCheckFor?.(next.key) : undefined;
  const capturedCount = PHOTO_ORDER.filter(item => !!vm.photos[item.key]).length;
  const reviewedCount = coverage.filter(item => item === "reviewed").length;
  const remaining = coverage.flatMap((item, i) => item === "reviewed" ? [] : [INSPECTION_STAGES[i].title + (item === "skipped" ? " (skipped)" : "")]);
  const damageExisting = damagePanel ? vm.markedPanels.find(mark => mark.panel === damagePanel && !!mark.state && mark.state !== "No issues found") : undefined;
  const damageSuggestion = damagePanel ? (marks ?? spokenMarks).find(mark => mark.panel === damagePanel) : undefined;
  const damageChoice = damageCondition ?? damageSuggestion?.state ?? null;
  const evidenceCount = damagePanel ? photoSlots(damagePanel).filter(slot => !!vm.panelPhotos?.[slot]).length : 0;
  const nextRef = useRef(next);
  useEffect(() => {
    if (!summaryRequested) return;
    const timer = setTimeout(() => {
      setSummaryRequested(false);
      setMessage("If the guide has not recapped, ask for a summary aloud or end voice to review.");
    }, 20_000);
    return () => clearTimeout(timer);
  }, [summaryRequested]);
  useLayoutEffect(() => { nextRef.current = next; }, [next]);
  const photoKey = next?.key;
  const photoState = nextCheck?.status;
  useEffect(() => {
    if (!isGuided || status !== "listening" || stage !== INSPECTION_STAGES.length - 1 || picking || busy || !voice.current) return;
    const label = next?.label ?? "";
    const signature = (photoKey ?? "complete") + ":" + (photoState ?? "ready");
    if (lastPhotoUpdate.current === signature) return;
    lastPhotoUpdate.current = signature;
    const attempt = photoAttempt.current;
    // The accepted form slot, not the picker return or an utterance, is authoritative.
    if (attempt && vm.photos[attempt] && attempt !== photoKey) {
      const accepted = PHOTO_ORDER.find(item => item.key === attempt)?.label ?? "Vehicle";
      photoAttempt.current = null;
      voice.current.photoUpdate(next
        ? accepted + " photo accepted. Please take the " + label + " photo next."
        : accepted + " photo accepted. All six required photographs are present. You can finish the photo walkthrough.", true);
    } else if (photoState === "checking") {
      voice.current.photoUpdate("The " + label + " photograph is being checked. Wait for the result.");
    } else if (photoState === "rejected" || photoState === "duplicate") {
      photoAttempt.current = null;
      voice.current.photoUpdate("The " + label + " photo was rejected. Please retake that same view.", true);
    } else if (attempt) {
      // Cancelled or rejected by the local quality gate before a candidate was queued.
      photoAttempt.current = null;
      voice.current.photoUpdate(next ? "Ready for the " + label + " photo. Please take that view." : "All six required photographs are present.", true);
    } else {
      voice.current.photoUpdate(next
        ? "The next required photo is " + label + ". Request that view only and wait for app confirmation."
        : "All six required photographs are present. Do not ask for another required photo.");
    }
  }, [isGuided, status, stage, photoKey, photoState, next, picking, busy, vm.photos]);
  async function resumePicker() {
    const flight = photoFlight.current;
    if (!flight || !flight.settled || flight.resuming || flight.signal.aborted || !current() || document.visibilityState !== "visible") return;
    flight.resuming = true;
    const conn = flight.conn;
    try {
      if (conn && conn === voice.current && !conn.isClosed()) {
        if (flight.keepPaused) return; // The finally block clears the picker, but only an explicit Resume unmutes.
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
      cancel(); lock.current = false; setBusy(false); setStage(null); setStatus("idle"); setSessionMode(null);
      photoAttempt.current = null;
      stageRef.current = 0; coverageRef.current = emptyInspectionCoverage(); cueTail.current = ""; offeredDamage.current.clear(); manualResume.current = false; breakPaused.current = false;
      setCoverage(emptyInspectionCoverage()); setCoverageOpen(false); setSpokenMarks([]); setFindingsOpen(false);
      setDamagePanel(null); setDamageCondition(null); setSummaryRequested(false); setSummaryReady(false);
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
        setPicking(false); setBusy(false); setStatus("idle"); setSessionMode(null); setMessage("Voice paused when the app went into the background. Start again when ready.");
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
    setStage(stageRef.current); setStatus("idle"); setMessage(""); setTranscriptOpen(false); setSessionMode(null);
    checkAvailability();
  };
  const close = () => {
    if (voice.current) { stopIntent.current = "review"; setStatus("ending"); voice.current.stop(); return; }
    if (preparing || lock.current) { setMessage("Please finish or cancel the current inspection action first."); return; }
    // Collapse the guide, but retain the observations and proposals for this form.
    setPhotoOpen(false); setDamagePanel(null); setStage(null); setStatus("idle"); setPlaybackBlocked(false); setSessionMode(null);
  };
  const noteCoverage = (index: number, outcome: InspectionSectionState) => {
    if (index < 0 || index >= 5) return;
    const updated = coverageRef.current.map((item, i) => i === index ? outcome : item);
    coverageRef.current = updated; setCoverage(updated);
  };
  const goSection = (index: number, outcome?: "reviewed" | "skipped", fromVoice = false) => {
    if (!current() || photoFlight.current || index < 0 || index >= INSPECTION_STAGES.length) return;
    if (outcome) noteCoverage(stageRef.current, outcome);
    stageRef.current = index; setStage(index); setPhotoOpen(index === INSPECTION_STAGES.length - 1);
    setDamagePanel(null);
    if (!fromVoice) voice.current?.photoUpdate("The dealer selected " + INSPECTION_STAGES[index].title + ". " +
      (outcome ? "The previous section was " + outcome + ". " : "") + "Follow the app section; no safety certification.");
  };
  const openDamage = (panel: string) => {
    if (!current() || photoFlight.current) return;
    setDamageCondition(null); setDamagePanel(panel);
  };
  const startVoice = async () => {
    if (lock.current || photoFlight.current || voice.current || extraction.current) { setMessage("An inspection action is already running. Please wait or cancel it."); return; }
    if (!current()) { setMessage("This inspection changed. Close and reopen the guide."); return; }
    if (availability !== "enabled") { setMessage("Voice assistance is not available. Continue manually."); return; }
    if (!preference.ready || preference.saving) return;
    if (overflow.current) { setMessage("Your observations are at the review limit. Apply or correct them before starting again."); return; }
    const selectedMode = mode;
    const guidedSession = selectedMode === "guided";
    setSessionMode(selectedMode);
    // A guided reconnect from a photo sheet must keep that sheet open.
    if (!guidedSession) { setPhotoOpen(false); setDamagePanel(null); }
    lock.current = true; setBusy(true); setStatus("permission"); setMessage(""); setPlaybackBlocked(false);
    voiceSequence.current += 1; guideTail.current = ""; cueTail.current = ""; lastPhotoUpdate.current = ""; photoCue.current = ""; stopIntent.current = "none";
    offeredDamage.current.clear(); setSummaryRequested(false); setSummaryReady(false);
    const signal = abort.current.signal;
    try {
      const sequence = voiceSequence.current;
      const conn = await connectInspectionVoice(session.current, signal, (speaker, delta, timing) => {
        if (!current() || signal.aborted) return;
        if (speaker === "guide") {
          guideTail.current = (guideTail.current + delta).slice(-1200);
          setGuide(guideTail.current);
          const parsed = guidedSession ? readInspectionCues(cueTail.current, delta) : { tail: "", cues: [] };
          cueTail.current = parsed.tail;
          for (const cue of parsed.cues) {
            if (cue.kind === "stage") goSection(cue.stage, undefined, true);
            else if (cue.kind === "coverage" && cue.stage === stageRef.current) noteCoverage(cue.stage, cue.outcome);
            else if (cue.kind === "finding" || cue.kind === "withdraw") setSpokenMarks(existing => updateSpokenFindings(existing, cue));
            else if (cue.kind === "damage" && stageRef.current < 5 && !offeredDamage.current.has(cue.panel) && !photoFlight.current) {
              offeredDamage.current.add(cue.panel); openDamage(cue.panel);
            } else if (cue.kind === "summary") {
              setSummaryRequested(false); setSummaryReady(true); setCoverageOpen(true);
            }
          }
          const slot = nextRef.current;
          if (guidedSession && slot && photoCue.current !== slot.key && requestsPhoto(guideTail.current, slot.key)) {
            photoCue.current = slot.key; goSection(INSPECTION_STAGES.length - 1, undefined, true);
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
          const wasBreakPaused = breakPaused.current;
          breakPaused.current = false;
          voice.current = null; setPlaybackBlocked(false); setSummaryRequested(false); manualResume.current = false;
          const intent = stopIntent.current;
          stopIntent.current = "none";
          if (intent === "review" && transcriptRef.current.trim() && (editedPrefix.current.trim() || fragments.current.some(f => f.speaker === "dealer" && f.delta.trim())))
            void prepareObservations(transcriptRef.current, false);
          else if (intent === "pause") setMessage(wasBreakPaused ? "Your paused voice session ended. Observations are retained; resume the guide when ready." : photoFlight.current?.conn ? "Your phone closed the voice connection during photo capture. Your inspection is retained; resume voice here if needed." : guidedSession ? "Voice paused for your phone activity. Observations are retained. Continue taking photos, then finish and review." : "Voice paused. Your notes are retained; resume listening or review them when ready.");
          else if (transcriptRef.current.trim()) setMessage("Voice stopped. Your observations are retained; prepare them for review when ready.");
        }
      }, blocked => { if (!signal.aborted && current()) setPlaybackBlocked(blocked); },
      transcriptRef.current.trim() ? inspectionResumeContext(transcriptRef.current, stageRef.current, coverageRef.current, guidedSession ? nextRef.current?.key ?? null : null) : undefined, selectedMode);
      if (!current() || signal.aborted) { conn.stop(); conn.close(); }
      else if (!conn.isClosed()) {
        voice.current = conn;
        if (overflow.current) { setStatus("ending"); conn.stop(); }
        else if (guidedSession) {
          if (nextRef.current) conn.photoUpdate("The next required photograph, when the dealer reaches photos, is " + nextRef.current.label + ".");
          else conn.photoUpdate("All required photo slots already contain photographs.");
        }
      }
    } catch (error) {
      if (current() && !signal.aborted) { setStatus("idle"); setMessage(voiceFailureMessage(error)); setPlaybackBlocked(false); setSessionMode(null); }
    } finally { if (!signal.aborted && current()) { lock.current = false; setBusy(false); } }
  };
  const runGuidedPicker = async (action: () => Promise<void>) => {
    if (photoFlight.current || !current() || lock.current || manualResume.current) return;
    const conn = voice.current;
    const flight = { signal: abort.current.signal, conn: undefined as VoiceConnection | undefined, settled: false, resuming: false, keepPaused: breakPaused.current };
    photoFlight.current = flight;
    setPicking(true);
    if (conn && !conn.isClosed()) {
      stopIntent.current = "pause";
      if (flight.keepPaused) {
        // A manual break already muted both directions. Retain it without extending its deadline.
        flight.conn = conn;
      } else if (conn.pauseForPhoto()) { flight.conn = conn; setStatus("photo-paused"); }
      else { setStatus("ending"); conn.stop(); }
    }
    try {
      // No await before pickPhoto: preserve the browser's camera/gallery user gesture.
      await action();
    } catch {
      if (photoFlight.current === flight && current() && !flight.signal.aborted) setMessage("Could not open the photo picker. Try again.");
    } finally {
      if (photoFlight.current === flight && current() && !flight.signal.aborted) {
        flight.settled = true;
        if (document.visibilityState === "visible") void resumePicker();
      }
    }
  };
  const pickGuidedPhoto = (key: PhotoKey, source: "camera" | "gallery") => {
    if (nextRef.current?.key !== key) return;
    void runGuidedPicker(() => {
      photoAttempt.current = key;
      // A cancelled or locally refused capture leaves the slot's state unchanged. Forget the
      // pre-picker signature so the result is announced once voice is listening again.
      return Promise.resolve(vm.pickPhoto(key, source, true)).finally(() => { lastPhotoUpdate.current = ""; });
    });
  };
  const pickDamagePhoto = (source: "camera" | "gallery") => {
    if (!damagePanel || evidenceCount >= 3 || (!damageExisting && !damageChoice)) return;
    const panel = damagePanel;
    const proposal: MarkedPanel | null = damageExisting ? null
      : damageSuggestion?.state === damageChoice && damageSuggestion ? damageSuggestion
      : { panel, state: damageChoice, microns: null };
    void runGuidedPicker(async () => {
      const added = await vm.pickGuidedPartPhoto(panel, proposal, source);
      if (current() && added) {
        setMessage("Damage photo attached to " + inspectionPartName(panel) + ".");
        voice.current?.photoUpdate("A damage photo was attached to " + inspectionPartName(panel) + ". Continue the inspection.");
      } else if (current()) setMessage("No damage photo added. Check the part or choose a photo again.");
    });
  };
  const pauseVoice = () => {
    const conn = voice.current;
    if (!conn || photoFlight.current || lock.current || !current()) return;
    if (conn.pauseForPhoto("break")) {
      breakPaused.current = true;
      stopIntent.current = "pause"; setStatus("paused"); setMessage("Paused for up to one minute. Resume when ready.");
    }
  };
  const resumeVoice = async () => {
    const conn = voice.current;
    if (!conn || !breakPaused.current || manualResume.current || photoFlight.current || !current()) return;
    manualResume.current = true;
    const signal = abort.current.signal;
    try {
      const ok = await conn.resumeAfterPhoto();
      if (signal.aborted || !current() || conn !== voice.current) return;
      if (ok && document.visibilityState === "visible" && !conn.isClosed()) {
        breakPaused.current = false;
        stopIntent.current = "none"; setStatus("listening"); setMessage("");
        conn.photoUpdate(isGuided ? "The dealer resumed the inspection. Continue " + INSPECTION_STAGES[stageRef.current].title + "." : "The dealer resumed. Listen through breaths and pauses. A brief acknowledgment after 10 seconds of clear silence is fine. At explicit completion, recap stated findings, ask if that is everything, then on confirmation ask them to tap Finish and review notes.");
      } else { stopIntent.current = "pause"; setStatus("ending"); conn.stop(); }
    } finally { if (!signal.aborted) manualResume.current = false; }
  };
  const requestSummary = () => {
    if (!isGuided || !voice.current || !current() || status !== "listening" || summaryRequested) return;
    const outstanding = coverageRef.current.flatMap((item, i) => item === "reviewed" ? [] : [INSPECTION_STAGES[i].title]);
    const photo = nextRef.current;
    voice.current.photoUpdate("Give a brief spoken recap of actual dealer-reported defects, costs and corrections. " +
      "Not reviewed: " + (outstanding.join(", ") || "none") + ". " +
      (photo ? "Required photos remain." : "All required photos present.") + " End with Ready for your review. Do not claim saved.");
    setSummaryRequested(true); setSummaryReady(false); if (isGuided) setCoverageOpen(true);
    setMessage("Listen to the recap, then end voice to prepare the report.");
  };
  const endVoice = () => {
    if (voice.current) { stopIntent.current = "review"; setStatus("ending"); voice.current.stop(); }
    else {
      abort.current.abort(); abort.current = new AbortController(); lock.current = false;
      setStatus("idle"); setBusy(false); setPlaybackBlocked(false); setSessionMode(null); setMessage("Connection cancelled. You can start again.");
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
    if (voice.current && status === "listening") requestSummary();
    else if (voice.current) { stopIntent.current = "review"; setStatus("ending"); voice.current.stop(); }
    else if (!lock.current && transcriptRef.current.trim()) void prepareObservations(transcriptRef.current, false);
  };
  const changeTranscript = (value: string) => {
    transcriptRef.current = value;
    // Keep edited speaker labels intact; never turn the guide's suggestions into dealer evidence.
    editedPrefix.current = value; fragments.current = [];
    overflow.current = false; setTranscriptLimit(false); setTranscript(value); setMarks(null); setUnresolved([]); setApplied(false); setSpokenMarks([]);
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
  const active = starting || status === "listening" || status === "photo-paused" || status === "paused";
  const ending = status === "ending";
  const modeLocked = active || ending || busy || preparing || picking;
  const changeMode = (nextMode: InspectionMode) => {
    if (modeLocked || lock.current || extraction.current || photoFlight.current || voice.current) return;
    preference.select(nextMode); setPhotoOpen(false); setDamagePanel(null);
    setSummaryRequested(false); setSummaryReady(false); setSessionMode(null);
  };
  const modeOptions = <InspectionModeOptions mode={mode} onChange={changeMode} disabled={!preference.ready || modeLocked}
    saving={preference.saving} saveError={preference.saveError} />;
  return <View style={s.card} testID="guided-inspection">
    <LinearGradient colors={["#29473F", "#1E2C2D", "#141C20"]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={StyleSheet.absoluteFill} pointerEvents="none" />
    <View style={s.accent} pointerEvents="none" />
    {stage === null ? <>
      <View style={s.hero}>
        <ScanArt />
        <View style={s.heroCopy}>
          <View style={s.badge}><View style={s.dot} /><Text style={s.badgeText}>AVA · AUTOMOTIVE VALUATION ASSISTANT</Text></View>
          <Text style={s.heroTitle}>{isGuided ? "Walk it. Check it." : "You talk. I take notes."}</Text>
          <Text style={s.sub}>{isGuided ? "A conversational walkthrough of your vehicle’s condition and photos." : "Describe what you notice. Your assistant listens and prepares your findings."}</Text>
        </View>
      </View>
      {modeOptions}
      <GuideButton primary icon="camera" label={transcript ? "Resume inspection" : isGuided ? "Start guided inspection" : "Start note-taking"} onPress={open} disabled={!preference.ready || preference.saving} testID="inspection-open" />
      <Text style={s.hint}>Optional voice assistance · You stay in control</Text>
    </> : <>
      {!modeLocked ? modeOptions : <Text style={s.badgeText}>{INSPECTION_MODE_LABELS[mode].toUpperCase()} · End voice to switch</Text>}
      {isGuided ? <>
      <View style={s.sectionHead}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={s.badgeText}>GUIDED INSPECTION · {stage + 1} OF {INSPECTION_STAGES.length}</Text>
          <Text style={s.heroTitle}>{INSPECTION_STAGES[stage].title}</Text>
        </View>
        <View style={s.iconDisc}><NavIcon name={stage === INSPECTION_STAGES.length - 1 ? "camera" : "getCover"} size={24} color={MINT} /></View>
      </View>
      <View style={s.progress} accessibilityElementsHidden>
        {INSPECTION_STAGES.map((item, i) => <View key={item.title} style={[s.track, { backgroundColor: (i === 5 ? capturedCount === 6 : coverage[i] === "reviewed") ? MINT : i === stage ? "#599F83" : i < 5 && coverage[i] === "skipped" ? C.amber : "#40524F" }]} />)}
      </View>
      <Text style={s.sub}>{INSPECTION_STAGES[stage].instruction}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="Inspection progress" accessibilityState={{ expanded: coverageOpen }} testID="inspection-coverage-toggle"
        onPress={() => setCoverageOpen(value => !value)} style={[s.sectionHead, { minHeight: 44 }]}>
        <View style={{ flex: 1 }}><Text style={s.sectionTitle}>Inspection progress</Text>
          <Text style={s.hint}>{reviewedCount} of 5 sections reviewed · {capturedCount} of 6 photos</Text></View>
        <Text style={s.mintText}>{coverageOpen ? "−" : "+"}</Text>
      </Pressable>
      {coverageOpen ? <View style={s.voicePanel}>
        {INSPECTION_STAGES.map((item, index) => <Pressable key={item.title} accessibilityRole="button" testID={"inspection-section-" + index}
          onPress={() => goSection(index)} disabled={picking || busy} style={[s.sectionHead, { minHeight: 38 }]}>
          <Text style={[s.sub, { flex: 1 }]}>{item.title}</Text>
          <Text style={[s.hint, { color: index === 5 ? capturedCount === 6 ? MINT : C.sand : coverage[index] === "reviewed" ? MINT : coverage[index] === "skipped" ? C.amber : C.sand }]}>
            {index === 5 ? capturedCount + "/6" : coverage[index] === "reviewed" ? "Reviewed" : coverage[index] === "skipped" ? "Skipped" : "Not reviewed"}
          </Text>
        </Pressable>)}
        <Text style={s.hint}>Walkthrough progress only. A reviewed section is not a declaration that the vehicle has no faults.</Text>
      </View> : null}
      </> : <View style={s.sectionHead} testID="inspection-note-taker">
        <View style={s.iconDisc}><NavIcon name="chat" size={24} color={MINT} /></View>
        <View style={{ flex: 1 }}><Text style={s.heroTitle}>Speak freely</Text>
          <Text style={s.sub}>No questions or checklist. Describe the condition in any order. You decide what to inspect.</Text></View>
      </View>}
      <View style={s.voicePanel}>
        <View style={s.sectionHead}>
          <View style={s.iconDisc}><NavIcon name="chat" size={21} color={MINT} /></View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={s.sectionTitle}>{isGuided ? "Ava · Live voice guide" : "Ava · Live note-taker"}</Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              {starting || ending || availability === "loading" ? <ActivityIndicator size="small" color={MINT} /> : <View style={[s.dot, { backgroundColor: status === "listening" ? MINT : "#839B94" }]} />}
              <Text testID="inspection-voice-status" accessibilityLiveRegion="polite" style={s.hint}>{availability === "loading" ? "Checking availability…" : availability === "unavailable" ? "Voice unavailable · Continue manually" : STATUS_TEXT[status]}</Text>
            </View>
          </View>
        </View>
        {availability === "enabled" ? <>
          <Text style={s.hint}>Starting sends microphone audio to an external processing service for up to five minutes. Do not share personal information.</Text>
          {active ? <GuideButton icon="x" label={starting ? "Cancel connection" : isGuided ? "End voice session" : "Finish and review notes"} onPress={endVoice} testID="inspection-stop-voice" />
            : <GuideButton primary icon="chat" label={status === "ended" || status === "unconfirmed" ? "Resume voice session" : isGuided ? "Start voice session" : "Start listening"} onPress={() => { void startVoice(); }} disabled={busy || ending || preparing || picking || !preference.ready || preference.saving} testID="inspection-start-voice" />}
          {status === "listening" ? <>
            <Text style={s.mintText}>{isGuided ? "Speak naturally. Say “go back”, “skip this”, “give me a moment” or correct a finding." : "Listening. Describe what you see at your own pace. Say you’re finished when you’d like a spoken recap."}</Text>
            <GuideButton label={isGuided ? "Pause guide" : "Pause listening"} onPress={pauseVoice} testID="inspection-pause-voice" disabled={busy || picking} />
            {isGuided ? <GuideButton label={summaryRequested ? "Preparing spoken recap…" : "Hear spoken summary"} onPress={requestSummary} disabled={summaryRequested || busy || picking} testID="inspection-spoken-summary" /> : null}
            {isGuided && summaryReady ? <Text style={s.hint}>Recap complete. End voice to prepare and review the form.</Text> : null}
          </> : status === "paused" ? <GuideButton primary label={isGuided ? "Resume guide" : "Resume listening"} onPress={() => { void resumeVoice(); }} testID="inspection-resume-paused" /> : null}
          {playbackBlocked && active ? <GuideButton primary label="Enable voice audio" onPress={() => { void voice.current?.resumeAudio(); }} disabled={busy} icon="chat" /> : null}
          {status === "unconfirmed" ? <Text style={s.hint}>Voice ended without a confirmed close. Check your transcript.</Text> : null}
        </> : availability === "unavailable" ? <GuideButton label="Retry voice availability" onPress={checkAvailability} icon="refresh" /> : null}
        {!!message ? <View style={s.notice}><NavIcon name="info" size={18} color={C.amber} /><Text testID="inspection-voice-message" accessibilityLiveRegion="polite" style={[s.sub, { flex: 1, color: C.paper }]}>{message}</Text></View> : null}
      </View>
      {isGuided && spokenMarks.length > 0 && !applied ? <View style={s.voicePanel}>
        <Pressable accessibilityRole="button" accessibilityLabel="Spoken findings" accessibilityState={{ expanded: findingsOpen }}
          testID="inspection-spoken-findings" onPress={() => setFindingsOpen(value => !value)} style={[s.sectionHead, { minHeight: 44 }]}>
          <View style={{ flex: 1 }}><Text style={s.sectionTitle}>{spokenMarks.length} spoken findings</Text>
            <Text style={s.hint}>Provisional · review before applying</Text></View>
          <View><Text style={s.mintText} testID="inspection-spoken-total">{spokenMarks.some(mark => mark.recon_zar !== undefined) ? rand(panelCostTotal(spokenMarks)) : "No cost yet"}</Text>
            <Text style={s.hint}>Spoken recon</Text></View>
        </Pressable>
        {findingsOpen ? spokenMarks.map(mark => <View key={mark.panel} style={{ gap: 5 }}>
          <Text style={s.sub}>{panelText(mark)}{mark.recon_zar !== undefined ? " · " + rand(mark.recon_zar) : ""}</Text>
          <GuideButton label={"Add evidence · " + inspectionPartName(mark.panel)} icon="camera" onPress={() => openDamage(mark.panel)} disabled={busy || picking} />
        </View>) : null}
        <Text style={s.hint}>Only recognized spoken confirmations are shown here. All observations are reviewed at the end; amounts are not yet part of the vehicle total.</Text>
      </View> : null}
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
        <Text style={s.mintText}>Recon recorded in form · {rand(vm.reconTotal ?? panelCostTotal(vm.markedPanels))}</Text>
        {isGuided && (remaining.length || capturedCount < 6) ? <Text style={[s.hint, { color: C.amber }]}>Still to review: {[...remaining, ...(capturedCount < 6 ? [(6 - capturedCount) + " required photos"] : [])].join(", ")}.</Text> : null}
        {preparing ? <View style={s.sectionHead}><ActivityIndicator size="small" color={MINT} /><Text style={s.mintText}>Preparing all inspection findings…</Text></View> : null}
        <GuideButton primary icon="check" label={preparing ? "Preparing findings…" : "Prepare condition entries"} onPress={extract} disabled={busy || preparing || !transcript.trim()} />
        {unresolved.length ? <View style={s.notice}><View style={{ flex: 1 }}><Text style={s.sectionTitle}>{isGuided ? "Needs clarification" : "Unclear notes · optional review"}</Text>{unresolved.map((item,i) => <Text key={i} style={s.sub}>{item}</Text>)}</View></View> : null}
        {applied ? <Text style={s.mintText}>Reviewed findings applied to the vehicle form below.</Text> : null}
        {marks !== null ? <>
          <Text style={s.hint}>{marks.length ? "Review every finding. Compatible conditions can be added to an existing part; conflicting values need manual review." : "No further entries to apply."}</Text>
          {marks.map(mark => <View key={mark.panel} style={{ gap: 5 }}>
            <Text style={[s.sub, preview?.conflicts.includes(mark.panel) && { color: C.amber }]}>{panelText(mark)}{mark.note ? " · " + mark.note : ""}{mark.recon_zar ? " · " + rand(mark.recon_zar) : ""}{preview?.conflicts.includes(mark.panel) ? " · Conflicts with existing assessment" : vm.markedPanels.some(p => p.panel === mark.panel) ? " · Existing part, compatible findings" : ""}</Text>
            {isGuided ? <GuideButton label={"Add evidence · " + inspectionPartName(mark.panel)} icon="camera" onPress={() => openDamage(mark.panel)} disabled={busy || picking || preparing} /> : null}
          </View>)}
          {preview?.changed.length ? <GuideButton primary label={"Apply " + preview.changed.length + " reviewed findings"} icon="check" onPress={apply} disabled={busy || preparing} /> : null}
        </> : null}
      </View> : null}
      {isGuided && stage === INSPECTION_STAGES.length - 1 ? <View style={s.voicePanel}>
        <Text style={s.sectionTitle}>Vehicle photographs</Text>
        {next ? <>
          <Text style={s.sub}>{PHOTO_GUIDANCE[next.key]}</Text>
          {nextCheck ? <Text accessibilityLiveRegion="polite" style={[s.hint, { color: nextCheck.status === "rejected" || nextCheck.status === "duplicate" ? C.red : MINT }]}>{nextCheck.message}</Text> : null}
          <GuideButton primary icon="camera" label={nextCheck?.status === "checking" ? "Checking vehicle photo…" : "Open " + next.label + " photo"} onPress={() => setPhotoOpen(true)} disabled={starting || ending || busy || nextCheck?.status === "checking"} />
          {status === "listening" ? <Text style={s.hint}>Voice is muted during the camera or gallery, then resumes when your phone returns if the connection survives.</Text> : null}
        </> : <Text style={s.mintText}>All required photographs captured. Review your report before submitting.</Text>}
        <Text style={s.hint}>Photo checks also appear in the shared slots below. Rejected photos do not fill a required slot.</Text>
      </View> : null}
      {isGuided ? <><View style={s.footer}>
        {stage > 0 ? <View style={{ flex: 1 }}><GuideButton label="Back" icon="back" onPress={() => goSection(stage - 1)} disabled={picking} /></View> : null}
        {stage < INSPECTION_STAGES.length - 1 ? <View style={{ flex: 2 }}><GuideButton primary label="Reviewed · Next" onPress={() => goSection(stage + 1, "reviewed")} disabled={picking} /></View> : null}
      </View>
      {stage < 5 ? <GuideButton label="Skip this section for now" onPress={() => goSection(stage + 1, "skipped")} disabled={picking} /> : null}</> : null}
      <GuideButton label={active ? isGuided ? "End voice and review" : "Finish notes and review" : "Close assistant"} onPress={close} />
    </>}
    <Modal visible={isGuided && photoOpen && stage !== null && !damagePanel} transparent animationType="none" onRequestClose={() => { if (!photoFlight.current) setPhotoOpen(false); }}>
      <View style={s.photoOverlay}>
        <ScrollView contentContainerStyle={s.photoScroll} keyboardShouldPersistTaps="handled">
          <View style={s.photoSheet} accessibilityLabel="Guided vehicle photographs">
            <View style={s.sectionHead}><View style={s.iconDisc}><NavIcon name="camera" size={24} color={MINT} /></View>
              <View style={{ flex: 1 }}><Text style={s.badgeText}>REQUIRED VEHICLE PHOTOGRAPHS</Text>
              <Text style={s.heroTitle}>{next ? next.label : "All six photos captured"}</Text></View>
            </View>
            <View style={s.progress}>{[0,1,2,3,4,5].map(i => <View key={i} style={[s.track, { backgroundColor: i < Object.values(vm.photos).filter(Boolean).length ? MINT : "#40524F" }]} />)}</View>
            <Text testID="inspection-photo-progress" accessibilityLiveRegion="polite" style={s.mintText}>
              {capturedCount} of 6 photos captured{next ? " · Next: " + next.label : " · Complete"}
            </Text>
            {next ? <>
              <Text style={s.sub}>{PHOTO_GUIDANCE[next.key]}</Text>
              {nextCheck ? <Text accessibilityLiveRegion="polite" style={[s.hint, { color: nextCheck.status === "rejected" || nextCheck.status === "duplicate" ? C.red : MINT }]}>{nextCheck.message}</Text> : null}
              <GuideButton primary icon="camera" label={nextCheck?.status === "checking" ? "Checking photograph…" : "Take photo"} testID="inspection-photo-camera" onPress={() => { void pickGuidedPhoto(next.key, "camera"); }} disabled={picking || busy || nextCheck?.status === "checking"} />
              <GuideButton icon="gallery" label="Choose from gallery" testID="inspection-photo-gallery" onPress={() => { void pickGuidedPhoto(next.key, "gallery"); }} disabled={picking || busy || nextCheck?.status === "checking"} />
              <Text style={s.hint}>Use landscape. A rejected image stays on this view. {status === "paused" ? "Your manual voice pause stays in place until you resume." : "The next photo is shown as soon as the current one is accepted. You can continue even if voice is quiet."}</Text>
            </> : <Text style={s.mintText}>All required photographs are present. Return to review your inspection.</Text>}
            {picking ? <Text accessibilityLiveRegion="polite" style={s.mintText}>Camera or gallery open · Voice muted</Text> : status === "photo-paused" ? <Text style={s.mintText}>Resuming your voice guide…</Text> : status === "paused" ? <Text style={s.hint}>Voice paused for up to one minute from your original pause.</Text> : null}
            {!picking && status === "paused" ? <GuideButton primary label="Resume guide" onPress={() => { void resumeVoice(); }} testID="inspection-photo-resume-paused" /> : null}
            {!picking && next && (status === "ended" || status === "unconfirmed") ? <GuideButton primary icon="chat" label="Resume voice guide" onPress={() => { void startVoice(); }} disabled={busy || preparing || ending} testID="inspection-photo-resume-voice" /> : null}
            <GuideButton label={next ? "Continue inspection" : status === "listening" ? "Hear summary and review" : "Finish photos and review"} onPress={finishPhotos} disabled={picking} />
          </View>
        </ScrollView>
      </View>
    </Modal>
    <Modal visible={isGuided && damagePanel !== null && stage !== null} transparent animationType="none" onRequestClose={() => { if (!photoFlight.current) setDamagePanel(null); }}>
      <View style={s.photoOverlay}>
        <ScrollView contentContainerStyle={s.photoScroll} keyboardShouldPersistTaps="handled">
          <View style={s.photoSheet} accessibilityLabel="Guided damage evidence">
            <View style={s.sectionHead}><View style={s.iconDisc}><NavIcon name="camera" size={24} color={MINT} /></View>
              <View style={{ flex: 1 }}><Text style={s.badgeText}>DAMAGE EVIDENCE · {evidenceCount} OF 3</Text>
                <Text style={s.heroTitle}>{damagePanel ? inspectionPartName(damagePanel) : ""}</Text></View>
            </View>
            {damageExisting ? <Text style={s.sub}>Attach evidence to the existing finding: {panelText(damageExisting)}.</Text> : <>
              <Text style={s.sub}>Confirm the exact condition before attaching evidence to this part. This records the condition, not a repair cost.</Text>
              {damagePanel && statesFor(damagePanel).filter(state => state !== "No issues found" && (state !== "Other" || (damageSuggestion?.state === "Other" && !!damageSuggestion.other))).map(state =>
                <Pressable key={state} accessibilityRole="button" accessibilityState={{ selected: state === damageChoice }} testID={"inspection-evidence-state-" + state}
                  onPress={() => setDamageCondition(state)} disabled={picking} style={[s.sectionHead, { minHeight: 44 }]}>
                  <Text style={[s.sub, { flex: 1 }]}>{state}{state === "Other" && damageSuggestion?.other ? " · " + damageSuggestion.other : ""}</Text>
                  {state === damageChoice ? <NavIcon name="check" size={20} color={MINT} /> : null}
                </Pressable>)}
            </>}
            {evidenceCount < 3 ? <>
              <GuideButton primary icon="camera" label={damageExisting ? "Take damage photo" : "Confirm and take damage photo"} testID="inspection-damage-camera"
                onPress={() => pickDamagePhoto("camera")} disabled={picking || busy || (!damageExisting && !damageChoice)} />
              <GuideButton icon="gallery" label={damageExisting ? "Choose damage photo" : "Confirm and choose from gallery"} testID="inspection-damage-gallery"
                onPress={() => pickDamagePhoto("gallery")} disabled={picking || busy || (!damageExisting && !damageChoice)} />
            </> : <Text style={s.hint}>All three evidence slots are filled. Manage them in the condition form.</Text>}
            <Text style={s.hint}>Evidence photographs are optional and separate from the six required vehicle views.</Text>
            {!picking && status === "paused" ? <GuideButton primary label="Resume guide" onPress={() => { void resumeVoice(); }} testID="inspection-damage-resume-paused" /> : null}
            {!picking && (status === "ended" || status === "unconfirmed") ? <GuideButton label="Resume voice guide" onPress={() => { void startVoice(); }} disabled={busy || preparing} /> : null}
            <GuideButton label="Back to inspection" onPress={() => setDamagePanel(null)} disabled={picking} />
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
