/** One optional screenshot per message. Always decode and resize locally. Never send the original file or its metadata. */
import React, { useRef, useState, useSyncExternalStore } from "react";
import { Image, Platform, StyleSheet, Text, View } from "react-native";
import * as fs from "expo-file-system/legacy";
import { launchImageLibraryAsync } from "expo-image-picker";
import { manipulateAsync, SaveFormat } from "expo-image-manipulator";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";
import { TYPE } from "@/src/redesign/fonts";
import { C } from "@/src/redesign/tokens";
import { Btn } from "@/src/redesign/ui";
import { type Attachment, screenshotBlob } from "./api";

export function ScreenshotPicker({ value, onChange, disabled, onProcessing }: {
  value: Attachment | null; onChange: (image: Attachment | null) => void; disabled: boolean; onProcessing?: (value: boolean) => void;
}) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const attempt = useRef(0);
  React.useEffect(() => () => { attempt.current++; }, []);
  const choose = async () => {
    const mine = ++attempt.current;
    const generation = authGeneration();
    const current = () => mine === attempt.current && generation === authGeneration();
    setError("");
    try {
      const picked = await launchImageLibraryAsync({ mediaTypes: ["images"], quality: 1 });
      if (!current() || picked.canceled) return;
      onProcessing?.(true);
      setBusy(true);
      const { uri, width, height } = picked.assets[0];
      const resize = width >= height ? { width: 1600 } : { height: 1600 };
      const image = await manipulateAsync(uri, Math.max(width, height) > 1600 ? [{ resize }] : [],
        { compress: 0.8, format: SaveFormat.JPEG });
      const { uri: resized } = image;
      if (Platform.OS === "web") {
        const blob = await (await fetch(resized)).blob();
        if (!current()) return;
        if (blob.size > 2 * 1024 * 1024) setError("Choose a smaller screenshot, under 2 MB.");
        else onChange({ uri: resized, blob });
      } else {
        if (resized === uri) throw new Error("No resized copy");
        let keep = false;
        try {
          const info = await fs.getInfoAsync(resized);
          if (!current()) return;
          if (!info.exists || info.size > 2 * 1024 * 1024) setError("Choose a smaller screenshot, under 2 MB.");
          else {
            onChange({ uri: resized });
            keep = true;
          }
        } finally {
          if (!keep) await fs.deleteAsync(resized, { idempotent: true });
        }
      }
    } catch {
      if (current()) setError("Couldn’t attach this screenshot. Try another image.");
    } finally {
      if (current()) {
        setBusy(false);
        onProcessing?.(false);
      }
    }
  };
  return (
    <View style={s.stack}>
      {value ? <Image source={{ uri: value.uri }} resizeMode="contain"
        accessibilityLabel="Screenshot to share" style={s.preview} /> : null}
      <Btn small disabled={disabled || busy} kind="graphite" icon={value ? "x" : "upload"}
        label={busy ? "Preparing screenshot…" : value ? "Remove screenshot" : "Attach screenshot"} testID="ticket-attach"
        onPress={() => { if (value) { attempt.current++; onChange(null); } else void choose(); }} />
      {error ? <Text role="alert" style={s.error}>{error}</Text> : null}
    </View>
  );
}

// Fetch through the signed-in client on demand. Only an in-memory JPEG is given to the image view.
function ScreenshotView({ ticketId, id }: { ticketId: string; id: string }) {
  const [uri, setUri] = useState("");
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const open = async () => {
    setLoading(true);
    setFailed(false);
    try {
      const blob = await screenshotBlob(ticketId, id);
      if (blob.type !== "image/jpeg") throw new Error("Unexpected image format");
      const source = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(reader.error);
        reader.onload = () => resolve(String(reader.result));
        reader.readAsDataURL(blob);
      });
      setUri(source);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  };
  return (
    <View style={s.stack}>
      <Btn small kind="graphite" disabled={loading} label={loading ? "Loading…" : uri ? "Hide screenshot" : "View screenshot"}
        onPress={() => uri ? setUri("") : void open()} />
      {uri ? <Image source={{ uri }} style={s.image} resizeMode="contain" accessibilityLabel="Support screenshot"
        onError={() => { setUri(""); setFailed(true); }} /> : null}
      {failed ? <Text role="alert" style={s.error}>Couldn’t open the screenshot. Try again.</Text> : null}
    </View>
  );
}

export function Screenshot({ ticketId, id }: { ticketId: string; id: string }) {
  const gen = useSyncExternalStore(subscribeAuthGeneration, authGeneration, authGeneration);
  return <ScreenshotView key={gen + "/" + ticketId + "/" + id} ticketId={ticketId} id={id} />;
}

const s = StyleSheet.create({
  stack: { gap: 8 },
  error: { ...TYPE.textSm, color: C.red },
  image: { height: 440, width: "100%" },
  preview: { height: 120, width: "100%" },
});
