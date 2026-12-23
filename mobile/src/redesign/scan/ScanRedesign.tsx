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
 * light or Capture); the light toggles the torch (native, or a web camera that has one); a read buzzes. Zoom (#268)
 * steps 1x, 2x and, where the camera can, 3x. The app's camera focuses continuously.
 *
 * Photos for the server (#269): the app's Capture, and the still kept with a live read, are taken at full quality and
 * cropped to the square around the circle; every photo sent (Upload, the photo fallbacks too) is at most 2400 px on
 * its long edge (what the server reads at) at JPEG 0.9. In the app, Take photo (#334) opens the phone's own camera
 * (camera access asked first); a photo that can't be opened, or a Capture that took none, says so.
 *
 * A VIN the server read from the printed text, not the barcode (#266), is shown for the dealer to check against the
 * disc: Continue waits for "VIN is correct" (after an edit, if need be), and a VIN that doesn't fit the make says so.
 *
 * Each visit's outcome is measured once (#261, scanEvents, see endScan): the first disc read and how, or Enter details
 * manually, or left without one; the time from opening (or Re-scan) and, on the web, the camera's stream size. Never
 * the disc itself. A visit belongs to the session it began under (authGeneration: account and acting dealership):
 * any change starts a new one, and nothing is sent for the last.
 *
 * Losing focus unmounts the camera (its stream stopped) and, like leaving, drops any read or send in flight: a result
 * arriving while hidden is never shown. Scanning starts afresh on return.
 */
import React, { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useIsFocused, useLocalSearchParams, useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { CameraView, useCameraPermissions } from "expo-camera";
import * as ImageManipulator from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";
import Svg, { Circle, Path } from "react-native-svg";

import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { useAuth } from "@/src/context/AuthContext";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";
import { clearScan, decodePhoto, decodeRaw, type DiscScan, scanReturnTarget, scanTarget, stashScan, usableDisc } from "@/src/features/scan/discScan";
import { recordScan, type ScanResult } from "@/src/features/scan/scanEvents";
import { body, heading, mono, TYPE } from "../fonts";
import { Hatch } from "../Hatch";
import { NavIcon } from "../NavIcon";
import { takeDiscPhotoRequest, wantsDiscPhoto } from "./galleryRequest";
import { C, nativeApp, useTokens } from "../tokens";
import { advanceCapture, newCar } from "../nav";
import { PhoneMark } from "../PhoneMark";
import { phoneMotion } from "../phoneMotion";
import { Btn, Tag } from "../ui";
import { hapticSuccess } from "@/src/utils/haptics";
import { discCrop } from "./discCrop";
import { type DiscCircle, WebDiscCamera } from "./WebDiscCamera";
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
const VIN_RE = /^[A-HJ-NPR-Z0-9]{17}$/i; // the server's own check for a VIN read from text
// ponytail: expo-camera takes zoom as 0..1 of the device's most and doesn't say what that is (Android: linear in the
// ratio, often 8x; iOS: exponential in videoMaxZoomFactor, often 16x), so the app's 2x and 3x are about that. A
// per-device table if it matters.
const NATIVE_ZOOM: Record<number, number> = { 1: 0, 2: 0.25, 3: 0.4 };
const MAX_EDGE = 2400; // the server reads at most this, and refuses a photo over 50 MP
const CAMERA_RELEASE_MS = 300; // after the live camera's unmount, for its capture session to stop (useCameraRelease)

/** A photo for the server, as base64 (#269): cropped to `crop` when given, at most MAX_EDGE on its long edge, JPEG 0.9.
 * One already small enough and not cropped goes as it is (a photo without a file, e.g. the web camera's frame, too).
 * Size: a 12 MP app photo was ~3 MB at quality 0.8; the circle's square of it (about 2200 px across) at 0.9 is ~1.5 MB,
 * and a 50 MP phone's ~10 MB photo (which the server refused) becomes 2400 px across, ~2 MB. */
export async function sendable(p: { uri?: string; width?: number; height?: number; base64?: string | null } | null | undefined,
  crop?: { x: number; y: number; w: number; h: number }) {
  if (!p) return null;
  const w = crop?.w ?? p.width ?? 0, h = crop?.h ?? p.height ?? 0;
  const k = Math.min(1, MAX_EDGE / Math.max(w, h, 1));
  if (!p.uri || (!crop && k === 1 && p.base64)) return p.base64;
  const actions: ImageManipulator.Action[] = [];
  if (crop) actions.push({ crop: { originX: Math.round(crop.x), originY: Math.round(crop.y), width: Math.round(w), height: Math.round(h) } });
  if (k < 1) actions.push({ resize: { width: Math.round(w * k), height: Math.round(h * k) } });
  const out = await ImageManipulator.manipulateAsync(p.uri, actions, { compress: 0.9, format: ImageManipulator.SaveFormat.JPEG, base64: true });
  return out.base64;
}
/** For opening the phone's camera over a live CameraView (#334): the returned function resolves once `live` has gone
 * false in a committed render (the CameraView removed: expo-camera then stops its capture session) and
 * CAMERA_RELEASE_MS more have passed; at once (after the same wait) when nothing is live, or when the screen unmounts.
 * ponytail: expo-camera tells JS nothing when its session has actually stopped, so the last step is a fixed wait; a
 * native "stopped" event if a real iPhone still shows the camera failing to open. */
export function useCameraRelease(live: boolean) {
  const shown = useRef(false); // `live` as last committed
  const waiting = useRef<(() => void) | null>(null);
  useEffect(() => {
    shown.current = live;
    if (live) return;
    waiting.current?.();
    waiting.current = null;
  }, [live]);
  useEffect(() => { // leaving: a wait ends (the caller finds its scan no longer current and opens nothing)
    const w = waiting;
    return () => { w.current?.(); };
  }, []);
  return () => new Promise<void>((resolve) => {
    const settle = () => { setTimeout(resolve, CAMERA_RELEASE_MS); };
    if (!shown.current) settle();
    else waiting.current = settle;
  });
}
const NO_PHOTO = "That photo couldn't be opened. Take or choose another photo of the disc.";
/** A picked or taken photo for the server, or null when the dealer cancelled. One that can't be opened says so
 * (#334): never a silent nothing. */
async function photoFrom(res: ImagePicker.ImagePickerResult) {
  if (res.canceled) return null;
  const b64 = await sendable(res.assets?.[0]);
  if (!b64) throw new Error(NO_PHOTO);
  return b64;
}

/** A visit to the scan screen, for the measurement (#261): the session generation it began under (authGeneration:
 * it changes with every sign-in, sign-out, lost session and acting-dealership switch, and never goes back, so A → B
 * → A is a change too), whether someone was signed in, and whether it has ended. */
type Session = { ended: boolean; generation: number; signedIn: boolean; stream: string | null };
/** Measure how this visit's scan ended, once: the FIRST usable disc shown (live, photo, upload, ocr), Enter details
 * manually, or leaving without a disc. A success is the scan reading the disc, not the dealer accepting its VIN:
 * Continue, the VIN check, Re-scan and a later disc in the same visit record nothing more. Sent only under the session
 * the visit began in: checked against the live generation here, and again by apiFetch when it reads the credentials
 * (`generation`), so nothing goes out for one account under another's. Nothing about the disc is sent. */
function endScan(s: Session, ms: number, result: ScanResult) {
  if (s.ended) return;
  s.ended = true;
  if (!s.signedIn || s.generation !== authGeneration()) return;
  recordScan({ result, ms_to_result: ms, stream: s.stream }, { generation: s.generation });
}

type CameraProps = {
  onBarcode?: (raw: string) => void; onReady?: () => void; onFail?: () => void; cameraRef: React.MutableRefObject<any>; live: boolean;
  torch: boolean; onTorchAvailable: (available: boolean) => void; onTorchFailed: () => void; hint: string;
  zoom: number; onZoomMax: (max: number) => void; box: Box; onBox: (box: Box) => void; onStream: (size: string) => void;
};
type Box = { w: number; h: number };
/** The circle the disc is fitted into, in the camera area w×h. */
const circleIn = (box: Box): DiscCircle => ({ x: box.w / 2, y: box.h * 0.42, r: 125 });
function CameraArea({ onBarcode, onReady, onFail, cameraRef, live, torch, onTorchAvailable, onTorchFailed, hint, zoom, onZoomMax, box, onBox, onStream }: CameraProps) {
  const t = useTokens();
  const circle = circleIn(box), { x: cx, y: cy, r } = circle;
  const setRef = (c: any) => { cameraRef.current = c; };
  const scanned = onBarcode ? ({ data }: { data: string }) => onBarcode(data) : undefined;
  return (
    <View style={{ flex: 1, overflow: "hidden" }} testID="scan-camera-area"
      onLayout={(e) => onBox({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}>
      {live && Platform.OS === "web" ? (
        <WebDiscCamera ref={setRef} circle={circle} torch={torch} zoom={zoom} onZoomMax={onZoomMax} onTorchAvailable={onTorchAvailable}
          onStream={onStream} onTorchFailed={onTorchFailed} onCameraReady={onReady} onMountError={onFail} onBarcodeScanned={scanned} />
      ) : live ? (
        // autofocus "off" is expo-camera's continuous autofocus ("on" focuses once and locks). It has no tap-to-focus.
        <CameraView ref={setRef} style={StyleSheet.absoluteFill} facing="back" enableTorch={torch} zoom={NATIVE_ZOOM[zoom] ?? 0} autofocus="off"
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
  const params = useLocalSearchParams<{ gallery?: string; link?: string; returnPath?: string; submissionId?: string }>();
  const owner = useAuth().user?.id;
  const session_ = useSyncExternalStore(subscribeAuthGeneration, authGeneration); // the session now (#261)
  const [permission, requestPermission] = useCameraPermissions();
  const [busy, setBusy] = useState(false);
  const [disc, setDisc] = useState<DiscScan | null>(null);
  const [sent, setSent] = useState(false);
  const cameraRef = useRef<any>(null);
  const openedAt = useRef(0);
  const session = useRef<Session>({ ended: false, generation: -1, signedIn: false, stream: null }); // this visit (#261)
  const leaving = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const reading = useRef(false); // single flight: a read is running, or its disc is on screen
  const sending = useRef(false);
  const generation = useRef(0); // bumped by Re-scan and on leaving: older results are dropped
  const asked = useRef(false);
  const [cam, setCam] = useState<"starting" | "ready" | "failed">("starting"); // the web camera's state
  const focused = useIsFocused();
  const web = Platform.OS === "web";
  const [reader, setReader] = useState<"loading" | "ok" | "failed">(web ? "loading" : "ok"); // the web barcode reader
  const [galleryVisit, setGalleryVisit] = useState<string | null>(null);
  const request = !params.link && !params.returnPath && !params.submissionId ? params.gallery : undefined;
  const gallery = !!request && (request === galleryVisit || wantsDiscPhoto(request));
  const possible = !gallery && cameraPossible();
  const [picking, setPicking] = useState(false); // the web's photo picker is open: the live camera is let go meanwhile
  const live = possible && !!permission?.granted && focused && cam !== "failed" && reader === "ok" && !picking;
  const ready = live && (!web || cam === "ready");
  const cameraReleased = useCameraRelease(live);
  const note = !web || live || gallery ? null
    : cam === "failed" ? "The camera couldn't start (it may be in use or missing). Capture takes a photo of the disc instead."
    : reader === "failed" ? "The barcode reader couldn't load. Capture takes a photo of the disc instead."
    // Plain words, and the real reason: camera access refused, or no camera on this page (#417).
    : possible && String(permission?.status) === "denied" ? "Camera access is off for this site. Turn it on in your browser's settings, or Capture takes a photo of the disc instead."
    : !possible ? "Your camera isn't available here. Capture takes a photo of the disc instead."
    : null;
  const onReady = web ? () => setCam((c) => (c === "failed" ? c : "ready")) : undefined; // a failure stays
  const onFail = web ? () => setCam("failed") : undefined;
  const [torch, setTorch] = useState(false);
  const [webTorch, setWebTorch] = useState(false); // the web camera has a torch (native: assumed, a no-op without)
  const [slow, setSlow] = useState(0); // 5 s steps of scanning without a read: the hint asks for more each step
  const [zoom, setZoom] = useState(1);
  const [webZoomMax, setWebZoomMax] = useState(0); // what the web camera offers (native: 3x)
  const zoomSteps = [1, 2, 3].filter((z) => z <= (web ? webZoomMax : 3));
  const nextZoom = zoomSteps[(zoomSteps.indexOf(zoom) + 1) % zoomSteps.length] ?? 1;
  const [box, setBox] = useState<Box>({ w: 0, h: 0 });
  const [vinOk, setVinOk] = useState(false); // the dealer checked a text-read VIN against the disc (#266)
  const [editVin, setEditVin] = useState(false);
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
  const hint = gallery ? (busy ? "Reading the disc…" : "Upload a photo or switch to the camera") : !ready ? "Fit the disc inside the circle"
    : busy ? "Reading the disc…"
    : slow === 0 ? "Fit the disc inside the circle and hold steady"
    : slow === 1 ? "Move closer: the disc should fill the circle"
    : canTorch && !torch ? "Still nothing? Turn on the light, or tap Capture" : "Still nothing? Tap Capture for a photo";

  useEffect(() => {
    clearScan();
    const gen = generation, visit = session, opened = openedAt, timer = leaving;
    clearTimeout(timer.current); // StrictMode's second run: the unmount just before wasn't a real one
    return () => {
      gen.current += 1;
      // Left (Close, back) without a disc: measured a tick later, so StrictMode's rehearsal unmount isn't counted.
      // endScan checks the live session then: a sign-out or switch in between and nothing is sent.
      timer.current = setTimeout(() => endScan(visit.current, Date.now() - opened.current, "cancelled"), 0);
    };
  }, []);
  // Another session (sign-in, sign-out, another account, another acting dealership): a new visit; the last one is
  // dropped, never sent.
  useEffect(() => {
    session.current = { ended: false, generation: session_, signedIn: !!owner, stream: session.current.stream };
    openedAt.current = Date.now();
  }, [session_, owner]);
  // Another session (account, sign-in, acting dealership): a read or send started under the last one is dropped, and
  // a disc read or sent for it is cleared. Reads and sends also check the session themselves (moment), so one that
  // finishes before this runs lands nowhere either.
  useEffect(() => () => {
    generation.current += 1;
    reading.current = false;
    sending.current = false;
    setBusy(false);
    setDisc(null);
    setGalleryVisit(null);
    setSent(false);
  }, [session_, owner]);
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
      setGalleryVisit(null);
      setBusy(false);
      setDisc(null);
      setCam((c) => (c === "failed" ? c : "starting"));
      setSlow(0);
      setTorch(false); // the camera is let go, its light and zoom with it
      setWebTorch(false);
      setZoom(1);
      setWebZoomMax(0);
    }
  }
  useEffect(() => {
    if (focused) session.current.ended = false; // opened, or back: a new scan to measure
    else endScan(session.current, Date.now() - openedAt.current, "cancelled"); // hidden without a disc
    openedAt.current = Date.now(); // opened, or back: the settle window starts again with the camera
    if (focused) return;
    generation.current += 1; // hidden: a read or send in flight is dropped (the hand-over queue is left alone)
    reading.current = false;
    sending.current = false;
  }, [focused]);
  useEffect(() => {
    if (!focused || !possible || !permission || permission.granted || !permission.canAskAgain) return;
    if (web) { // a browser always says it can ask again: ask once per visit, never in a loop after a refusal
      if (asked.current) return;
      asked.current = true;
    }
    requestPermission();
  }, [possible, web, permission, requestPermission, focused]);

  /** Now, for a read or send that awaits: `auth` is the session it began in (its requests go out only under it), and
   * `current()` stays true only while neither this scan (Re-scan, leaving) nor the session (account, sign-in, acting
   * dealership) has changed. A result from an earlier moment never shows, is never sent on, and never ends the visit
   * that came after. */
  const moment = () => {
    const gen = generation.current, auth = authGeneration();
    return { auth, current: () => gen === generation.current && auth === authGeneration() };
  };
  /** `how`: the camera's own barcode reads ("live"), which repeat many times a second, retry without a message. */
  const read = async (how: "live" | "photo" | "upload", work: (current: () => boolean, auth: number) => Promise<DiscScan | null>) => {
    const quiet = how === "live";
    if (reading.current) return;
    reading.current = true;
    const { auth, current } = moment();
    let shown = false;
    setBusy(true);
    try {
      const d = await work(current, auth);
      if (!current()) return;
      if (usableDisc(d)) {
        shown = true;
        hapticSuccess(); // native; the web vibrates where it can (Android)
        if (web) navigator.vibrate?.(80);
        setVinOk(false);
        setEditVin(false);
        setDisc(d);
        endScan(session.current, Date.now() - openedAt.current, d.source === "ocr" ? "ocr" : how);
        if (d.vinCheck) toast.info("Check the VIN", "It was read from the printed text, not the barcode. Compare it with the disc before you carry on.");
      } else if (d && !quiet) {
        toast.warning("Couldn't read the disc", "No VIN or registration was found. Try again closer to the disc, or enter the details yourself.");
      }
    } catch (e: any) {
      if (current()) toast.error("Couldn't read the disc", e, "Try again closer to the disc, or enter the details yourself.");
    } finally {
      if (current()) {
        reading.current = shown;
        setBusy(false);
      }
    }
  };
  const rescan = () => {
    generation.current += 1;
    setGalleryVisit(null);
    clearScan(); // after any hand-over already queued: nothing from the old scan is left behind
    reading.current = false;
    sending.current = false;
    openedAt.current = Date.now();
    setBusy(false);
    setDisc(null);
    setSlow(0);
  };
  /** A still from the live camera, as base64. The app's (#269): full quality, cropped to the circle's square (the
   * preview fills the camera area like object-fit: cover), see sendable. The web camera gives its own JPEG frame. */
  const still = async () => {
    if (web) return (await cameraRef.current?.takePictureAsync?.({ ...SHOT, quality: 0.7 }))?.base64 as string | undefined;
    const shot = await cameraRef.current?.takePictureAsync?.({ quality: 1 });
    return sendable(shot, shot?.width && box.w ? discCrop(shot.width, shot.height, box.w, box.h, circleIn(box)) : undefined);
  };
  const onBarcode = (raw: string) => {
    if (reading.current || !raw?.trim() || Date.now() - openedAt.current < SETTLE_MS) return;
    read("live", async (current, auth) => {
      const shot = await still().catch(() => null);  // silent-ok: no still frame: the code read is sent without its photo
      // Re-scan, the screen hidden or left, or another session while the still was taken: nothing is sent.
      return current() ? decodeRaw(raw, dataUrl(shot ?? undefined), auth) : null;
    });
  };
  /** Send the photo for reading, unless it is gone (cancelled) or this scan isn't current any more: Re-scan, the
   * screen hidden or left, or another session (account, acting dealership) while the camera or picker was open. */
  const decodeIfCurrent = (b64: string | null | undefined, current: () => boolean, auth: number) => {
    const photo = dataUrl(b64 ?? undefined);
    return photo && current() ? decodePhoto(photo, auth) : Promise.resolve(null);
  };
  const capture = () => read("photo", async (current, auth) => {
    if (live && !web) {
      const shot = await still();
      if (!shot) throw new Error("The camera didn't take the photo. Try Capture again, or Take photo.");
      return decodeIfCurrent(shot, current, auth);
    }
    // On the web Capture always takes a real photo with the phone's camera (a file picker on a computer): a still
    // from the browser's video is too coarse to decode. Native without camera access falls back to the library.
    const pick = Platform.OS === "web" ? ImagePicker.launchCameraAsync : ImagePicker.launchImageLibraryAsync;
    const res = await pickPhoto(() => pick({ mediaTypes: ImagePicker.MediaTypeOptions.Images, base64: true, quality: 0.8,
      cameraType: ImagePicker.CameraType.back }));
    return decodeIfCurrent(await photoFrom(res), current, auth);
  });
  /** A photo of the disc already on the phone (or computer). The system photo picker (iOS PHPicker, Android's photo
   * picker) and the browser's file picker show only what the dealer chooses, so no photos permission is asked for. */
  const upload = (selected?: ImagePicker.ImagePickerResult) => read("upload", async (current, auth) => {
    const res = selected ?? await pickPhoto(() => ImagePicker.launchImageLibraryAsync({ mediaTypes: ImagePicker.MediaTypeOptions.Images, base64: true, quality: 0.9 }));
    return decodeIfCurrent(await photoFrom(res), current, auth);
  });
  /** The app (#334): a photo taken there and then with the phone's own camera, sent like an upload. The live camera
   * is let go while it is open: the phone's camera needs it. */
  const takePhoto = () => read("photo", async (current, auth) => {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!current()) return null; // Re-scan, left, or another session while iOS asked
    if (!perm.granted) throw new Error("Allow camera access in Settings to take a photo, or use Upload photo.");
    // Checked again just before the camera opens: the live camera's release is waited for first.
    const res = await pickPhoto(() => (current()
      ? ImagePicker.launchCameraAsync({ mediaTypes: ImagePicker.MediaTypeOptions.Images, base64: true, quality: 0.9,
        cameraType: ImagePicker.CameraType.back })
      : Promise.resolve<ImagePicker.ImagePickerResult>({ canceled: true, assets: null })), true);
    return decodeIfCurrent(await photoFrom(res), current, auth);
  });
  /** Open a photo picker. On the web (and for the app's camera) the live camera is let go first (the phone's camera
   * app needs it) and starts again when the picker closes, chosen or cancelled. On the web the picker opens in this
   * same tick: a browser opens one only straight from a tap. In the app it opens once the live camera is gone
   * (useCameraRelease). */
  const pickPhoto = async <T,>(open: () => Promise<T>, letGo = web): Promise<T> => {
    if (!letGo) return open();
    setPicking(true);
    setCam((c) => (c === "failed" ? c : "starting"));
    setTorch(false);
    setWebTorch(false);
    setZoom(1);
    setWebZoomMax(0);
    try {
      if (!web) await cameraReleased();
      return await open();
    } finally {
      setPicking(false);
    }
  };
  const close = () => (router.canGoBack() ? router.back() : router.replace("/" as never));
  // From Get cover or Home: a form of its own for this car (#1499), never the one left unfinished.
  const enterWizard = (how: "scan" | "new") => nativeApp() ? advanceCapture(router, newCar(how)) : router.replace(newCar(how));
  // Opened from a form (Submit's Re-scan, a VIN report, the TransUnion value lookup, a car's disc): Type it goes back to
  // it (#1231).
  const caller = !!params.returnPath && (params.returnPath !== "submit" || router.canGoBack());
  // Defer until focus settles, including StrictMode's setup/cleanup rehearsal. Use the
  // normal scan pipeline so printed VIN review, photo resizing and session checks still apply.
  useEffect(() => {
    if (!focused || !request || !wantsDiscPhoto(request)) return;
    const timer = setTimeout(() => {
      const visit = takeDiscPhotoRequest(request);
      if (!visit || (web && !visit.photo)) return;
      setGalleryVisit(request);
      void upload(visit.photo);
    }, 0);
    return () => clearTimeout(timer);
  }, [focused, request, web]);
  const checkVin = !!disc?.vinCheck && !vinOk;
  const carryOn = async () => {
    if (!usableDisc(disc) || sending.current || checkVin) return;
    sending.current = true;
    const { auth, current } = moment(); // sent and handed over only under the session the disc was read in
    const p: any = disc.parsed ?? {};
    if (params.link) {
      setBusy(true);
      try {
        await apiFetch(`/api/scan-links/${params.link}/disc`, { method: "POST", generation: auth, body: JSON.stringify({
          license_number: p.licenseNumber || p.licenceNo, vin: p.vin, engine_number: p.engineNo,
          register_number: p.registerNumber || p.vehicleRegisterNo || p.registration, disc_expiry: p.expiryDate,
          make: p.make, model: p.model, colour: p.colour, license_disk_data: disc.raw?.slice(0, 4000) || undefined,
        }) });
        if (current()) setSent(true);
      } catch (e: any) {
        if (current()) toast.error("Couldn't send the disc", e, "The link may have expired. Send a new one from your computer.");
      } finally {
        if (current()) {
          sending.current = false;
          setBusy(false);
        }
      }
      return;
    }
    // Written only if this scan is still current when its turn in the storage queue comes (#240).
    try {
      const kept = await stashScan(disc, { owner, target: scanTarget(params), current });
      if (kept && current()) {
        const target = scanReturnTarget(params);
        // The lookup is a sheet on Home, and Submit's Re-scan came from a form: still open underneath, so back to it, and
        // it takes the disc (#1231, #1499). A report form is still open too, with what was typed on it; after a reload
        // there is none, and the scan opens a new one.
        if (params.returnPath === "tuLookup" || (params.returnPath === "submit" && caller)
          || (params.returnPath === "vinReports" && router.canGoBack())) close();
        else if (target && params.returnPath !== "submit") router.replace(target);
        else enterWizard("scan");
      }
    } catch (e: any) {
      if (current()) toast.error("Couldn't hand the disc over", e, "Try Continue again, or enter the details yourself.");
    } finally {
      if (current()) sending.current = false;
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
        {live && zoomSteps.length > 1 ? (
          <Pressable onPress={() => setZoom(nextZoom)} accessibilityRole="button" accessibilityLabel={`Zoom ${zoom}x. Tap for ${nextZoom}x`}
            testID="scan-zoom" style={[s.x, zoom > 1 && { backgroundColor: t.accent, borderColor: t.accent }]}>
            <Text style={[body(600), { fontSize: 13, color: zoom > 1 ? "#050505" : INK }]}>{zoom}x</Text>
          </Pressable>
        ) : null}
        {canTorch ? (
          <Pressable onPress={() => setTorch((on) => !on)} accessibilityRole="switch" accessibilityState={{ checked: torch }}
            accessibilityLabel="Light" testID="scan-torch" style={[s.x, torch && { backgroundColor: t.accent, borderColor: t.accent }]}>
            <NavIcon name="zap" size={18} color={torch ? "#050505" : INK} />
          </Pressable>
        ) : null}
      </View>
      <CameraArea live={live} cameraRef={cameraRef} onBarcode={disc ? undefined : onBarcode} onReady={onReady} onFail={onFail}
        torch={torch} onTorchAvailable={setWebTorch} onTorchFailed={torchFailed} hint={hint} zoom={zoom} onZoomMax={setWebZoomMax} box={box} onBox={setBox}
        onStream={(size) => { session.current.stream = size; }} />
      {disc ? null : (
        <View style={s.actions}>
          {note ? <Text style={[body(400), s.note]} testID="scan-note">{note}</Text> : null}
          {/* `.cam .ctl`: Upload photo, the shutter (Capture) and Type it (app.js vScan). */}
          <View style={s.ctl}>
            <Side icon="upload" label="Upload photo" onPress={() => { void upload(); }} disabled={busy}
              a11y="Upload a photo of the licence disc from your gallery" testID="scan-upload" />
            <Pressable onPress={gallery ? rescan : capture} disabled={busy} accessibilityRole="button" accessibilityLabel={busy ? "Reading…" : gallery ? "Use camera" : "Capture"}
              accessibilityState={{ disabled: busy }} testID="scan-capture" style={[s.side, { opacity: busy ? 0.6 : 1 }]}>
              {({ pressed }: any) => (
                <>
                  <View style={s.shutter}><View style={[s.shutterIn, pressed && { transform: [{ scale: 0.9 }] }]} /></View>
                  <Text style={[TYPE.textXs, { color: C.sand }]}>{busy ? "Reading…" : gallery ? "Use camera" : "Capture"}</Text>
                </>
              )}
            </Pressable>
            <Side icon="type" label="Type it" a11y="Enter details manually" testID="scan-manual" onPress={() => {
              endScan(session.current, Date.now() - openedAt.current, "manual");
              if (caller) close();
              else enterWizard("new");
            }} />
          </View>
          {web ? null : (
            <Btn kind="link" label="Take photo" onPress={() => { void takePhoto(); }} disabled={busy} style={{ alignSelf: "center" }}
              accessibilityLabel="Take a photo of the licence disc with the camera" testID="scan-take-photo" />
          )}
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
              {!checkVin && VIN_RE.test(p.vin ?? "") && phoneMotion() ? (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <Tag label="Disc decoded" />
                  <PhoneMark kind="vin" size={22} />
                </View>
              ) : <Tag label="Disc decoded" />}
              <Text style={[heading(600), s.title, { color: t.text }]}>{titleCase([p.make, p.model].filter(Boolean).join(" ")) || "Licence disc"}</Text>
              <View style={{ gap: 8 }}>
                <View style={{ flexDirection: "row", gap: 12 }}>
                  {kv("Registration", p.licenseNumber || p.licenceNo, true)}
                  {kv("Disc expiry", monthYear(p.expiryDate))}
                </View>
                {checkVin ? (
                  <View style={{ gap: 6 }} testID="vin-check">
                    <Text style={[body(600), s.k, { color: t.text }]}>Check this VIN against the disc</Text>
                    {editVin ? (
                      <TextInput value={p.vin ?? ""} autoCapitalize="characters" autoCorrect={false} maxLength={17} autoFocus
                        onChangeText={(v) => setDisc((d) => d && { ...d, parsed: { ...(d.parsed as any), vin: v.toUpperCase().trim() } })}
                        accessibilityLabel="VIN, as printed on the disc" testID="vin-input"
                        style={[mono, s.vin, { color: t.text, borderColor: t.divider, borderWidth: 1, borderRadius: 8, paddingHorizontal: 8 }]} />
                    ) : (
                      <Text style={[mono, s.vin, { color: t.text }]} testID="vin-value">{p.vin}</Text>
                    )}
                    {disc.vinCheck?.wmiMatchesMake === false && p.make ? (
                      <Text style={[body(600), { fontSize: 13, color: t.danger }]} testID="vin-make-warning">
                        {`The VIN doesn't look like a ${titleCase(p.make)} — check it`}
                      </Text>
                    ) : null}
                    <View style={{ flexDirection: "row", gap: 8 }}>
                      <Btn kind="primary" label="VIN is correct" onPress={() => { setEditVin(false); setVinOk(true); }} disabled={!VIN_RE.test(p.vin ?? "")}
                        accessibilityLabel="The VIN matches the disc" style={{ flex: 1, minHeight: 44 }} testID="vin-ok" />
                      <Btn label={editVin ? "Done" : "Edit"} onPress={() => setEditVin((e) => !e)}
                        accessibilityLabel={editVin ? "Done editing the VIN" : "Edit the VIN"} style={{ flex: 1, minHeight: 44 }} testID="vin-edit" />
                    </View>
                  </View>
                ) : kv("VIN", p.vin, true)}
              </View>
              <Btn kind="primary" size={17} label={params.link ? "Send to my computer" : caller ? "Use these details" : "Continue · step 1 of 4"} onPress={() => { void carryOn(); }} disabled={busy || checkVin}
                accessibilityLabel={checkVin ? "Check the VIN first, then carry on" : undefined} style={{ minHeight: 52 }} testID="scan-continue" />
              <Btn label="Re-scan" onPress={rescan} style={{ minHeight: 44 }} testID="scan-rescan" />
            </>
          )}
        </View>
      ) : null}
    </SafeAreaView>
  );
}

/** `.cam .side`: a 44 round icon over its 12px sand caption. */
function Side({ icon, label, a11y, onPress, disabled, testID }: { icon: "upload" | "type"; label: string; a11y: string; onPress: () => void; disabled?: boolean; testID: string }) {
  return (
    <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={a11y} accessibilityState={{ disabled: !!disabled }}
      testID={testID} style={[s.side, { opacity: disabled ? 0.4 : 1 }]}>
      <View style={s.round}><NavIcon name={icon} size={22} color={C.white} /></View>
      <Text style={[TYPE.textXs, { color: C.sand }]}>{label}</Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  ctl: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 6 },
  side: { flex: 1, alignItems: "center", gap: 6 },
  round: { width: 44, height: 44, borderRadius: 22, borderWidth: 1.5, borderColor: "rgba(255,255,255,0.4)", alignItems: "center", justifyContent: "center" },
  shutter: { width: 78, height: 78, borderRadius: 39, borderWidth: 3, borderColor: C.white, alignItems: "center", justifyContent: "center" },
  shutterIn: { width: 62, height: 62, borderRadius: 31, backgroundColor: C.white },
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
  vin: { fontSize: 20, letterSpacing: 1, minHeight: 36 },
});
