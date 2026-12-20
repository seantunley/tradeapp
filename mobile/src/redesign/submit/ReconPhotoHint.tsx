import React, { useLayoutEffect, useRef, useState } from "react";
import { Image, Text, View } from "react-native";
import { manipulateAsync, SaveFormat } from "expo-image-manipulator";

import { apiFetch } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";
import type { ReconSuggestions } from "@/src/features/submit/useReconSuggestions";
import { TYPE } from "../fonts";
import { C } from "../tokens";
import { Btn } from "../ui";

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
      const { width, height } = await new Promise<{ width: number; height: number }>((resolve, reject) =>
        Image.getSize(image, (width, height) => resolve({ width, height }), reject));
      if (!live()) return;
      const small = await manipulateAsync(image, Math.max(width, height) > 768
        ? [{ resize: width > height ? { width: 768 } : { height: 768 } }] : [],
        { base64: true, format: SaveFormat.JPEG, compress: 0.65 });
      if (!live()) return;
      if (!small.base64 || small.base64.length > 1_390_000) throw new Error("Photo unavailable");
      const answer = await apiFetch("/api/recon/photo", {
        method: "POST", generation, signal: controller.signal, headers: dealership ? { "X-Dealership-Id": dealership } : {},
        body: JSON.stringify({ panel, image: "data:image/jpeg;base64," + small.base64 }),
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
