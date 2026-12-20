import React, { useLayoutEffect, useRef, useState } from "react";
import { Image, Platform, Text, View } from "react-native";
import { File } from "expo-file-system";
import { manipulateAsync, SaveFormat } from "expo-image-manipulator";

import { apiFetch } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";
import { smallInspectionPhoto } from "@/src/features/submit/standardPhotoChecks";
import type { ReconSuggestions } from "@/src/features/submit/useReconSuggestions";
import { TYPE } from "../fonts";
import { C } from "../tokens";
import { Btn } from "../ui";

const copy = { maxEdge: 768, maxBytes: 1024 * 1024, quality: 0.65 };

/** Web uses the canvas blob directly, without fetching a blob URL. Native releases the
 * temporary JPEG even if the user leaves this form before the upload. */
async function jpegCopy(image: string, live: () => boolean) {
  if (Platform.OS === "web") return smallInspectionPhoto(image, copy);
  const { width, height } = await new Promise<{ width: number; height: number }>((resolve, reject) =>
    Image.getSize(image, (width, height) => resolve({ width, height }), reject));
  if (!live()) return;
  const { uri } = await manipulateAsync(image, Math.max(width, height) > copy.maxEdge
    ? [{ resize: width > height ? { width: copy.maxEdge } : { height: copy.maxEdge } }] : [],
    { format: SaveFormat.JPEG, compress: copy.quality });
  if (!uri.startsWith("file://")) throw new Error("Photo unavailable");
  const file = new File(uri);
  try {
    if (!live()) return;
    if (!file.size || file.size > copy.maxBytes) throw new Error("Photo unavailable");
    return await file.arrayBuffer();
  } finally {
    file.delete();
  }
}

/** A separate, voluntary second opinion. No upload is inspected automatically,
 * blocked, modified or included with a pricing request. */
export function ReconPhotoHint({ image, panel, quote }: { image: string; panel: string; quote: ReconSuggestions }) {
  const { generation, dealership, vm } = quote;
  const [result, setResult] = useState<{ image: string; hint?: string }>();
  if (result && result.image !== image) setResult(undefined);
  const hint = result?.hint;
  const busy = !!result && !hint;
  const request = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    return () => { request.current?.abort(); request.current = null; };
  }, [image, panel, generation, dealership]);
  const ask = async () => {
    if (request.current || generation !== authGeneration()) return;
    const controller = new AbortController();
    const epoch = vm.formEpoch.current;
    const live = () => !controller.signal.aborted && generation === authGeneration() && epoch === vm.formEpoch.current;
    request.current = controller;
    setResult({ image });
    try {
      const body = await jpegCopy(image, live);
      if (!body || !live()) return;
      const answer = await apiFetch("/api/recon/photo?panel=" + encodeURIComponent(panel), {
        method: "POST", generation, signal: controller.signal, body,
        headers: { "Content-Type": "image/jpeg", ...(dealership ? { "X-Dealership-Id": dealership } : {}) },
      });
      if (live()) setResult({ image, hint: answer.hint || "No repair suggestion available." });
    } catch {
      if (live()) setResult({ image, hint: "No photo suggestion available. Continue with your own assessment." });
    } finally {
      if (request.current === controller) request.current = null;
    }
  };
  return <View style={{ gap: 6 }}>
    <Text style={[TYPE.textSm, { color: C.sand }]} accessibilityLiveRegion="polite">
      {hint || "Optional · Send a small copy of the first attached photo for an external repair suggestion. Leave out people and documents."}
    </Text>
    {!hint ? <Btn small kind="graphite" style={{ minHeight: 44 }} testID={"recon-photo-hint-" + panel}
      label={busy ? "Reviewing photo…" : "Suggest repair from photo"} disabled={busy} onPress={ask} /> : null}
  </View>;
}
