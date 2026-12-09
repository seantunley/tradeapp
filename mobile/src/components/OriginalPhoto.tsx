import React, { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Image, Pressable, Text, View, type ImageStyle, type StyleProp } from "react-native";
import { apiFetch } from "@/src/api";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";

/** Explicit inspection. No speculative request, grant, durable storage or shared original cache. */
export function OriginalPhoto({ submissionId, slot, uri, label, style }: { submissionId: string; slot: string; uri: string; label: string; style: StyleProp<ImageStyle> }) {
  const generation = useSyncExternalStore(subscribeAuthGeneration, authGeneration, authGeneration);
  return <Inspection key={JSON.stringify([generation, submissionId, slot, uri])} generation={generation} submissionId={submissionId} slot={slot} uri={uri} label={label} style={style} />;
}
function Inspection({ generation, submissionId, slot, uri, label, style }: { generation: number; submissionId: string; slot: string; uri: string; label: string; style: StyleProp<ImageStyle> }) {
  const [original, setOriginal] = useState<string | null>(null);
  const [status, setStatus] = useState<"idle" | "loading" | "error">("idle");
  const flight = useRef<AbortController | null>(null);
  useEffect(() => () => flight.current?.abort(), []);
  const inspect = async () => {
    if (flight.current || generation !== authGeneration()) return;
    const controller = new AbortController();
    flight.current = controller;
    setStatus("loading");
    try {
      const result = await apiFetch(`/api/submissions/${encodeURIComponent(submissionId)}/original-photo/${encodeURIComponent(slot)}`, { signal: controller.signal, generation });
      if (controller.signal.aborted || generation !== authGeneration()) return;
      if (typeof result?.photo !== "string" || result.photo.length > 11184900 || !/^data:image\/(jpeg|png|webp);base64,/.test(result.photo)) throw new Error("Photo unavailable");
      setOriginal(result.photo);
      setStatus("idle");
    } catch {
      if (!controller.signal.aborted && generation === authGeneration()) setStatus("error");
    } finally {
      if (flight.current === controller) flight.current = null;
    }
  };
  return <View style={{ alignItems: "center", gap: 6 }}>
    <Image source={{ uri: original ?? uri }} style={style} resizeMode="contain" accessibilityLabel={label} />
    <Pressable accessibilityRole="button" disabled={status === "loading"} onPress={original ? () => setOriginal(null) : inspect} testID="inspect-original">
      <Text style={{ color: "#fff", padding: 6 }}>{original ? "Return to preview" : status === "loading" ? "Loading original…" : "Inspect original"}</Text>
    </Pressable>
    {status === "error" ? <Text accessibilityLiveRegion="polite" style={{ color: "#fff" }}>Original unavailable — preview retained.</Text> : null}
  </View>;
}
