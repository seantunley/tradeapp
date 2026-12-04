/**
 * Scan licence disc (03, prototype #5b): the camera with a circular cut-out, Capture and "Enter details manually", then the
 * "Disc decoded" sheet. The camera reads the barcode by itself; Capture sends a still (on the web, a photo) to the server.
 * Opened from Get cover's text message (?link=ID), Continue sends the disc to the dealer's computer instead.
 *
 * One read at a time (#240): the camera can report the same barcode several times before React re-renders, so the
 * guard is a ref, set synchronously, and it stays held while a disc is on screen. Re-scan or leaving the screen starts
 * a new generation, and a result from an older one is dropped. A disc with neither a VIN nor a registration is not
 * offered: the dealer captures again or enters the details.
 *
 * On the web WebDiscCamera shows the live camera (high resolution) and reads the PDF417 around the circle itself (ZXing,
 * its wasm served by this site and loaded before the camera mounts, after the browser's own detector where there is
 * one): expo-camera's web camera was too coarse to read a disc. Browsers give the camera only over https or on
 * localhost; without it, without access, or when the camera fails to start (missing, in use), a line says why. On the
 * web Capture always takes a real photo with the phone's camera (a file picker on a computer): a frame of the video
 * is too coarse for the server to read.
 *
 * While scanning, the hint under the circle asks for more every 5 s without a read (hold steady, move closer, the
 * light or Capture); the light toggles the torch (native, or a web camera that has one); a read buzzes.
 *
 * Losing focus unmounts the camera (its stream stopped) and, like leaving, drops any read or send in flight: a result
 * arriving while hidden is never shown. Scanning starts afresh on return.
 */
import React, { useEffect, useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useIsFocused, useLocalSearchParams, useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { CameraView, useCameraPermissions } from "expo-camera";
import * as ImagePicker from "expo-image-picker";
import Svg, { Circle, Path } from "react-native-svg";

import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { useAuth } from "@/src/context/AuthContext";
import { clearScan, decodePhoto, decodeRaw, type DiscScan, scanReturnTarget, scanTarget, stashScan, usableDisc } from "@/src/features/scan/discScan";
import { body, heading, mono } from "../fonts";
import { Hatch } from "../Hatch";
import { NavIcon } from "../NavIcon";
import { useTokens } from "../tokens";
import { Btn, Tag } from "../ui";
import { hapticSuccess } from "@/src/utils/haptics";
import { WebDiscCamera } from "./WebDiscCamera";
import { prepareBarcodeReader } from "./zxingWasm";

const INK = "#F4F4F2";
const EDGE = "rgba(255,255,255,0.25)";
const SETTLE_MS = 900; // ignore a barcode the camera still holds from the last visit
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monthYear = (iso?: string) => { const m = /^(\d{4})-(\d{2})/.exec(iso ?? ""); return m ? `${MONTHS[Number(m[2]) - 1]} ${m[1]}` : "—"; };
const titleCase = (s: string) => s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
/** Native always has a camera; a browser only in a secure context (https, localhost) with getUserMedia. */
const cameraPossible = () => Platform.OS !== "web" || (typeof window !== "undefined" && !!window.isSecureContext && !!navigator.mediaDevices?.getUserMedia);
/** A picture's base64: native gives bare base64, the web camera a whole data URL already. */
const dataUrl = (b64?: string) => (!b64 ? null : b64.startsWith("data:") ? b64 : `data:image/jpeg;base64,${b64}`);
const SHOT = { base64: true, imageType: "jpg" } as const; // imageType: the web camera's format (default png)

type CameraProps = {
  onBarcode?: (raw: string) => void; onReady?: () => void; onFail?: () => void; cameraRef: React.MutableRefObject<any>; live: boolean;
  torch: boolean; onTorchAvailable: (available: boolean) => void; onTorchFailed: () => void; hint: string;
};
function CameraArea({ onBarcode, onReady, onFail, cameraRef, live, torch, onTorchAvailable, onTorchFailed, hint }: CameraProps) {
  const t = useTokens();
  const [box, setBox] = useState({ w: 0, h: 0 });
  const cx = box.w / 2, cy = box.h * 0.42, r = 125;
  const setRef = (c: any) => { cameraRef.current = c; };
  const scanned = onBarcode ? ({ data }: { data: string }) => onBarcode(data) : undefined;
  return (
    <View style={{ flex: 1 }} onLayout={(e) => setBox({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}>
      {live && Platform.OS === "web" ? (
        <WebDiscCamera ref={setRef} circle={{ x: cx, y: cy, r }} torch={torch} onTorchAvailable={onTorchAvailable} onTorchFailed={onTorchFailed} onCameraReady={onReady}
          onMountError={onFail} onBarcodeScanned={scanned} />
      ) : live ? (
        <CameraView ref={setRef} style={StyleSheet.absoluteFill} facing="back" enableTorch={torch}
          barcodeScannerSettings={{ barcodeTypes: ["pdf417"] }} onBarcodeScanned={scanned} />
      ) : (
        <Hatch color="rgba(255,255,255,0.05)" size={14.14} />
      )}
      {box.w ? (
        <Svg width={box.w} height={box.h} style={StyleSheet.absoluteFill} pointerEvents="none">
          <Path fillRule="evenodd" fill="rgba(0,0,0,0.55)"
            d={`M0 0H${box.w}V${box.h}H0Z M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`} />
          <Circle cx={cx} cy={cy} r={r - 1} stroke={t.accent} strokeWidth={2} fill="none" />
        </Svg>
      ) : null}
      <Text style={[body(400), s.hint, { top: cy + 150 }]} testID="scan-hint">{hint}</Text>
    </View>
  );
}

export function ScanRedesign() {
  const t = useTokens();
  const router = useRouter();
  const params = useLocalSearchParams<{ link?: string; returnPath?: string; submissionId?: string }>();
  const owner = useAuth().user?.id;
  const [permission, requestPermission] = useCameraPermissions();
  const [busy, setBusy] = useState(false);
  const [disc, setDisc] = useState<DiscScan | null>(null);
  const [sent, setSent] = useState(false);
  const cameraRef = useRef<any>(null);
  const openedAt = useRef(0);
  const reading = useRef(false); // single flight: a read is running, or its disc is on screen
  const sending = useRef(false);
  const generation = useRef(0); // bumped by Re-scan and on leaving: older results are dropped
  const asked = useRef(false);
  const [cam, setCam] = useState<"starting" | "ready" | "failed">("starting"); // the web camera's state
  const focused = useIsFocused();
  const web = Platform.OS === "web";
  const [reader, setReader] = useState<"loading" | "ok" | "failed">(web ? "loading" : "ok"); // the web barcode reader
  const possible = cameraPossible();
  const [picking, setPicking] = useState(false); // the web's photo picker is open: the live camera is let go meanwhile
  const live = possible && !!permission?.granted && focused && cam !== "failed" && reader === "ok" && !picking;
  const ready = live && (!web || cam === "ready");
  const note = !web || live ? null
    : cam === "failed" ? "The camera couldn't start (it may be in use or missing). Capture takes a photo of the disc instead."
    : reader === "failed" ? "The barcode reader couldn't load. Capture takes a photo of the disc instead."
    : !possible || String(permission?.status) === "denied" ? "No live camera here (it needs camera access over https). Capture takes a photo of the disc instead."
    : null;
  const onReady = web ? () => setCam((c) => (c === "failed" ? c : "ready")) : undefined; // a failure stays
  const onFail = web ? () => setCam("failed") : undefined;
  const [torch, setTorch] = useState(false);
  const [webTorch, setWebTorch] = useState(false); // the web camera has a torch (native: assumed, a no-op without)
  const [slow, setSlow] = useState(0); // 5 s steps of scanning without a read: the hint asks for more each step
  useEffect(() => {
    if (!ready || disc) return;
    const id = setInterval(() => setSlow(Math.min(2, Math.floor((Date.now() - openedAt.current) / 5000))), 1000);
    return () => clearInterval(id);
  }, [ready, disc]);
  const canTorch = live && (!web || webTorch);
  const torchFailed = () => {
    setTorch(false);
    toast.warning("The light didn't come on", "This phone's browser won't switch it on. Try more light, or tap Capture.");
  };
  const hint = !ready ? "Fit the disc inside the circle"
    : busy ? "Reading the disc…"
    : slow === 0 ? "Fit the disc inside the circle and hold steady"
    : slow === 1 ? "Move closer: the disc should fill the circle"
    : canTorch && !torch ? "Still nothing? Turn on the light, or tap Capture" : "Still nothing? Tap Capture for a photo";

  useEffect(() => {
    clearScan();
    const gen = generation;
    return () => { gen.current += 1; };
  }, []);
  // Another account: a read or send started for the last one is dropped, and a disc read for it is cleared.
  useEffect(() => () => {
    generation.current += 1;
    reading.current = false;
    sending.current = false;
    setBusy(false);
    setDisc(null);
  }, [owner]);
  // The camera mounts only once the reader is ready, so it never scans with a half-set-up decoder; until then (and if
  // it fails) Capture takes a photo.
  useEffect(() => {
    if (reader !== "loading" || !possible) return;
    let on = true;
    prepareBarcodeReader().then(() => { if (on) setReader("ok"); }, (e) => {
      console.warn("[scan] the barcode reader couldn't load; Capture takes a photo instead", e);
      if (on) setReader("failed");
    });
    return () => { on = false; };
  }, [reader, possible]);
  const [wasFocused, setWasFocused] = useState(focused);
  if (wasFocused !== focused) { // hidden: start afresh on return (state adjusted while rendering, not in an effect)
    setWasFocused(focused);
    if (!focused) {
      setBusy(false);
      setDisc(null);
      setCam((c) => (c === "failed" ? c : "starting"));
      setSlow(0);
      setTorch(false); // the camera is let go, its light with it
      setWebTorch(false);
    }
  }
  useEffect(() => {
    openedAt.current = Date.now(); // opened, or back: the settle window starts again with the camera
    if (focused) return;
    generation.current += 1; // hidden: a read or send in flight is dropped (the hand-over queue is left alone)
    reading.current = false;
    sending.current = false;
  }, [focused]);
  useEffect(() => {
    if (!possible || !permission || permission.granted || !permission.canAskAgain) return;
    if (web) { // a browser always says it can ask again: ask once per visit, never in a loop after a refusal
      if (asked.current) return;
      asked.current = true;
    }
    requestPermission();
  }, [possible, web, permission, requestPermission]);

  /** `quiet`: the camera's own barcode reads, which repeat many times a second, retry without a message. */
  const read = async (work: (current: () => boolean) => Promise<DiscScan | null>, quiet = false) => {
    if (reading.current) return;
    reading.current = true;
    const gen = generation.current;
    let shown = false;
    setBusy(true);
    try {
      const d = await work(() => gen === generation.current);
      if (gen !== generation.current) return;
      if (usableDisc(d)) {
        shown = true;
        hapticSuccess(); // native; the web vibrates where it can (Android)
        if (web) navigator.vibrate?.(80);
        setDisc(d);
      } else if (d && !quiet) {
        toast.warning("Couldn't read the disc", "No VIN or registration was found. Try again closer to the disc, or enter the details yourself.");
      }
    } catch (e: any) {
      if (gen === generation.current) toast.error("Couldn't read the disc", e, "Try again closer to the disc, or enter the details yourself.");
    } finally {
      if (gen === generation.current) {
        reading.current = shown;
        setBusy(false);
      }
    }
  };
  const rescan = () => {
    generation.current += 1;
    clearScan(); // after any hand-over already queued: nothing from the old scan is left behind
    reading.current = false;
    sending.current = false;
    openedAt.current = Date.now();
    setBusy(false);
    setDisc(null);
    setSlow(0);
  };
  const onBarcode = (raw: string) => {
    if (reading.current || !raw?.trim() || Date.now() - openedAt.current < SETTLE_MS) return;
    read(async () => {
      const shot = await cameraRef.current?.takePictureAsync?.({ ...SHOT, quality: 0.7, skipProcessing: true }).catch(() => null);
      return decodeRaw(raw, dataUrl(shot?.base64));
    }, true);
  };
  /** Send the photo for reading, unless it is gone (cancelled) or this scan isn't current any more: Re-scan, the
   * screen hidden or left, or another account signed in while the camera or picker was open. */
  const decodeIfCurrent = (b64: string | null | undefined, current: () => boolean) => {
    const photo = dataUrl(b64 ?? undefined);
    return photo && current() ? decodePhoto(photo) : Promise.resolve(null);
  };
  const capture = () => read(async (current) => {
    if (live && !web) {
      const shot = await cameraRef.current?.takePictureAsync?.({ ...SHOT, quality: 0.8 });
      return decodeIfCurrent(shot?.base64, current);
    }
    // On the web Capture always takes a real photo with the phone's camera (a file picker on a computer): a still
    // from the browser's video is too coarse to decode. Native without camera access falls back to the library.
    const pick = Platform.OS === "web" ? ImagePicker.launchCameraAsync : ImagePicker.launchImageLibraryAsync;
    const res = await pickPhoto(() => pick({ mediaTypes: ImagePicker.MediaTypeOptions.Images, base64: true, quality: 0.8 }));
    return decodeIfCurrent(res.canceled ? null : res.assets?.[0]?.base64, current);
  });
  /** A photo of the disc already on the phone (or computer). The system photo picker (iOS PHPicker, Android's photo
   * picker) and the browser's file picker show only what the dealer chooses, so no photos permission is asked for. */
  const upload = () => read(async (current) => {
    const res = await pickPhoto(() => ImagePicker.launchImageLibraryAsync({ mediaTypes: ImagePicker.MediaTypeOptions.Images, base64: true, quality: 0.9 }));
    return decodeIfCurrent(res.canceled ? null : res.assets?.[0]?.base64, current);
  });
  /** Open a photo picker. On the web the live camera is let go first (the phone's camera app needs it) and starts
   * again when the picker closes, chosen or cancelled. The picker opens in this same tick: a browser opens one only
   * straight from a tap. */
  const pickPhoto = async <T,>(open: () => Promise<T>): Promise<T> => {
    if (!web) return open();
    setPicking(true);
    setCam((c) => (c === "failed" ? c : "starting"));
    setTorch(false);
    setWebTorch(false);
    try {
      return await open();
    } finally {
      setPicking(false);
    }
  };
  const close = () => (router.canGoBack() ? router.back() : router.replace("/" as never));
  const carryOn = async () => {
    if (!usableDisc(disc) || sending.current) return;
    sending.current = true;
    const gen = generation.current;
    const p: any = disc.parsed ?? {};
    if (params.link) {
      setBusy(true);
      try {
        await apiFetch(`/api/scan-links/${params.link}/disc`, { method: "POST", body: JSON.stringify({
          license_number: p.licenseNumber || p.licenceNo, vin: p.vin, engine_number: p.engineNo,
          register_number: p.registerNumber || p.vehicleRegisterNo || p.registration, disc_expiry: p.expiryDate,
          make: p.make, model: p.model, colour: p.colour, license_disk_data: disc.raw?.slice(0, 4000) || undefined,
        }) });
        if (gen === generation.current) setSent(true);
      } catch (e: any) {
        if (gen === generation.current) toast.error("Couldn't send the disc", e, "The link may have expired. Send a new one from your computer.");
      } finally {
        if (gen === generation.current) {
          sending.current = false;
          setBusy(false);
        }
      }
      return;
    }
    // Written only if this scan is still current when its turn in the storage queue comes (#240).
    try {
      const kept = await stashScan(disc, { owner, target: scanTarget(params), current: () => gen === generation.current });
      if (kept && gen === generation.current) router.replace((scanReturnTarget(params) ?? "/submit") as never);
    } catch (e: any) {
      if (gen === generation.current) toast.error("Couldn't hand the disc over", e, "Try Continue again, or enter the details yourself.");
    } finally {
      if (gen === generation.current) sending.current = false;
    }
  };

  const p: any = disc?.parsed ?? {};
  const kv = (k: string, v?: string, isMono?: boolean) => (
    <View style={{ flex: 1, minWidth: 0 }}>
      <Text style={[body(600), s.k, { color: t.mode === "dark" ? "rgba(244,244,242,0.55)" : "rgba(12,12,12,0.55)" }]}>{k}</Text>
      <Text style={[isMono ? mono : body(400), { fontSize: 13, color: t.text }]}>{v || "—"}</Text>
    </View>
  );
  return (
    <SafeAreaView edges={["top", "bottom"]} style={{ flex: 1, backgroundColor: "#050505" }}>
      <View style={s.head}>
        <Pressable onPress={close} accessibilityRole="button" accessibilityLabel="Close" testID="scan-close" style={s.x}>
          <NavIcon name="x" size={18} color={INK} />
        </Pressable>
        <Text style={[heading(600), { flex: 1, fontSize: 20, color: INK }]}>Scan licence disc</Text>
        {canTorch ? (
          <Pressable onPress={() => setTorch((on) => !on)} accessibilityRole="switch" accessibilityState={{ checked: torch }}
            accessibilityLabel="Light" testID="scan-torch" style={[s.x, torch && { backgroundColor: t.accent, borderColor: t.accent }]}>
            <NavIcon name="zap" size={18} color={torch ? "#050505" : INK} />
          </Pressable>
        ) : null}
      </View>
      <CameraArea live={live} cameraRef={cameraRef} onBarcode={disc ? undefined : onBarcode} onReady={onReady} onFail={onFail}
        torch={torch} onTorchAvailable={setWebTorch} onTorchFailed={torchFailed} hint={hint} />
      {disc ? null : (
        <View style={s.actions}>
          {note ? <Text style={[body(400), s.note]} testID="scan-note">{note}</Text> : null}
          <Btn kind="primary" size={17} label={busy ? "Reading…" : "Capture"} onPress={capture} disabled={busy} style={{ minHeight: 52 }} testID="scan-capture" />
          <Btn label="Upload photo" onPress={() => { void upload(); }} disabled={busy}
            accessibilityLabel="Upload a photo of the licence disc from your gallery" style={{ minHeight: 44, borderColor: EDGE }}
            textStyle={{ color: INK }} testID="scan-upload" />
          <Btn label="Enter details manually" onPress={() => router.replace("/submit" as never)} style={{ minHeight: 44, borderColor: EDGE }}
            textStyle={{ color: INK }} testID="scan-manual" />
        </View>
      )}
      {disc ? (
        <View style={[s.sheet, { backgroundColor: t.bg, borderTopColor: t.divider }]} testID="disc-sheet">
          <View style={[s.handle, { backgroundColor: t.divider }]} />
          {sent ? (
            <>
              <Tag label="Sent" />
              <Text style={[heading(600), s.title, { color: t.text }]}>The details are on your computer</Text>
              <Text style={[body(400), { fontSize: 14, color: t.text70 }]}>Carry on with the car there.</Text>
              <Btn kind="primary" size={17} label="Done" onPress={() => router.replace("/" as never)} style={{ minHeight: 52 }} testID="scan-done" />
            </>
          ) : (
            <>
              <Tag label="Disc decoded" />
              <Text style={[heading(600), s.title, { color: t.text }]}>{titleCase([p.make, p.model].filter(Boolean).join(" ")) || "Licence disc"}</Text>
              <View style={{ gap: 8 }}>
                <View style={{ flexDirection: "row", gap: 12 }}>
                  {kv("Registration", p.licenseNumber || p.licenceNo, true)}
                  {kv("Disc expiry", monthYear(p.expiryDate))}
                </View>
                {kv("VIN", p.vin, true)}
              </View>
              <Btn kind="primary" size={17} label={params.link ? "Send to my computer" : "Continue · step 1 of 4"} onPress={() => { void carryOn(); }} disabled={busy}
                style={{ minHeight: 52 }} testID="scan-continue" />
              <Btn label="Re-scan" onPress={rescan} style={{ minHeight: 44 }} testID="scan-rescan" />
            </>
          )}
        </View>
      ) : null}
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "center", gap: 10, paddingTop: 6, paddingHorizontal: 14, paddingBottom: 10 },
  x: { width: 36, height: 36, borderRadius: 18, borderWidth: 1, borderColor: EDGE, alignItems: "center", justifyContent: "center" },
  hint: { position: "absolute", left: 0, right: 0, textAlign: "center", fontSize: 14, lineHeight: 21.7, color: "rgba(244,244,242,0.85)" },
  note: { textAlign: "center", fontSize: 13, color: "rgba(244,244,242,0.7)" },
  actions: { paddingTop: 16, paddingHorizontal: 16, paddingBottom: 30, gap: 10 },
  sheet: { position: "absolute", left: 0, right: 0, bottom: 0, paddingTop: 18, paddingHorizontal: 16, paddingBottom: 28, gap: 10,
    borderTopLeftRadius: 16, borderTopRightRadius: 16, borderTopWidth: 1 },
  handle: { width: 40, height: 4, borderRadius: 2, alignSelf: "center" },
  title: { fontSize: 24, lineHeight: 26.4 },
  k: { fontSize: 10, letterSpacing: 1, textTransform: "uppercase" },
});
