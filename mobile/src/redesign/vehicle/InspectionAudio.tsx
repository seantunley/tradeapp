import React, { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Platform, Text, View } from "react-native";
import { useIsFocused } from "expo-router";
import { apiFetch } from "@/src/api";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";
import { clipId, MAX_AUDIO, type Clip } from "@/src/features/submit/inspectionRecording";
import { readRecording, type Bookmark } from "@/src/features/submit/recordingTopics";
import { RecordingTimeline } from "./RecordingTimeline";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import { dayMonthTime } from "../format";
import { TYPE } from "../fonts";
import { C } from "../tokens";
import { Btn } from "../ui";

type Source = { vehicle?: string; draft?: () => string | undefined; clips: Clip[] };

/** One player and one private browser URL. No preload, URL grants or persistent cache. */
function Player({ vehicle, draft, clips }: Source) {
  const [selected, select] = useState("");
  const [url, setUrl] = useState("");
  const [marks, setMarks] = useState<Bookmark[]>([]);
  const [error, setError] = useState(false);
  const flight = useRef<AbortController | null>(null);
  const resource = useRef("");
  const player = useRef<HTMLAudioElement>(null);
  const stop = () => {
    flight.current?.abort();
    player.current?.pause();
    if (resource.current) URL.revokeObjectURL(resource.current);
    resource.current = "";
  };
  useLayoutEffect(() => stop, []);
  const open = async (id: string) => {
    stop(); setError(false); setUrl(""); setMarks([]);
    if (selected === id && !error) { select(""); return; }
    select(id);
    const generation = authGeneration();
    const controller = new AbortController();
    flight.current = controller;
    const draftId = draft?.();
    const path = vehicle ? `/api/submissions/${encodeURIComponent(vehicle)}/recordings/${id}?indexed=true`
      : `/api/inspection/recordings/${id}?indexed=true` + (draftId ? "&draft_id=" + encodeURIComponent(draftId) : "");
    try {
      const file: Blob = await apiFetch(path, { generation, signal: controller.signal, responseKind: "blob", cache: "no-store" });
      const { audio: blob, marks: bookmarks } = await readRecording(file);
      if (controller.signal.aborted || generation !== authGeneration()) return;
      if (!blob.size || blob.size > MAX_AUDIO || !/^audio\/(webm|mp4|ogg)\b/.test(blob.type)) throw new Error("Invalid recording");
      resource.current = URL.createObjectURL(blob);
      setMarks(bookmarks);
      setUrl(resource.current);
    } catch {
      if (!controller.signal.aborted && generation === authGeneration()) setError(true);
    }
  };
  return <View style={{ gap: 6 }} testID="inspection-recordings">
    <Text accessibilityRole="header" style={[TYPE.textMd, { color: C.white }]}>Inspection audio</Text>
    {clips.map(({ id, mode, created_at }, i) => {
      const active = id === selected;
      const name = mode === "notes" ? "Note-taker" : mode === "guided" ? "Guided inspection" : "Recording";
      const label = name + " " + (i + 1) + (created_at ? " · " + dayMonthTime(created_at) : "");
      return <View key={id} style={{ gap: 4 }}>
        <Btn kind="link" label={(active ? error ? "Retry" : url ? "Close" : "Cancel" : "Play") + " · " + label}
          onPress={() => { void open(id); }} testID={"play-inspection-" + i} />
        {active && error ? <Text role="alert" style={{ color: C.amber }}>Couldn’t play the recording. Check your connection or try another browser.</Text>
          : active && url ? <audio key={url} ref={player} aria-label={label} controls autoPlay controlsList="nodownload"
            src={url} style={{ width: "100%" }} onError={() => setError(true)} /> :
            active ? <Text style={{ color: C.sand }}>Loading recording…</Text> : null}
        {active && !error && url && marks.length ? <RecordingTimeline key={url} marks={marks} player={player} /> : null}
      </View>;
    })}
  </View>;
}

function FocusedPlayer(props: Source) {
  const focused = useIsFocused();
  const generation = useSyncExternalStore(subscribeAuthGeneration, authGeneration, authGeneration);
  return focused ? <Player key={JSON.stringify([generation, props.vehicle, props.clips.map(c => c.id)])} {...props} /> : null;
}

export function InspectionAudio({ clips, ...source }: Source) {
  if (Platform.OS !== "web" || !Array.isArray(clips) || !clips.length) return null;
  const safe = clips.filter(c => clipId(c?.id));
  return safe.length ? <FocusedPlayer clips={safe} {...source} /> : null;
}

export function DraftAudio({ vm }: { vm: SubmitVehicleVM }) {
  const audio = vm.inspectionAudio;
  const [confirm, setConfirm] = useState(false);
  if (!audio) return null;
  return <>
    {audio.saving ? <Text accessibilityLiveRegion="polite" style={{ color: C.sand }}>Saving inspection recording…</Text> : null}
    {audio.retry ? <View style={{ gap: 6 }}>
      <Text role="alert" style={{ color: C.amber }}>{audio.error}</Text>
      <Btn label="Retry upload" onPress={() => { setConfirm(false); void audio.retry?.(); }} />
      {confirm ? <>
        <Text style={{ color: C.sand }}>Discard this unsaved audio? Your form entries will stay.</Text>
        <Btn label="Discard recording" onPress={() => { setConfirm(false); audio.discard(); }} />
        <Btn label="Keep recording" onPress={() => setConfirm(false)} />
      </> : <Btn kind="link" label="Continue without recording" onPress={() => setConfirm(true)} />}
    </View> : null}
    {!audio.recording ? <InspectionAudio clips={vm.recordingIds.map(id => ({ id }))}
      draft={() => vm.writer.snapshot()?.id ?? vm.loadedDraftId ?? undefined} /> : null}
  </>;
}
