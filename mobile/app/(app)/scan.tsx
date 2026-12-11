import { useState, useEffect, useRef } from "react";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, StyleSheet, Platform } from "react-native";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { toast } from "@/src/components/feedback/toast";
import { SafeAreaView } from "react-native-safe-area-context";
import { useIsFocused, useRouter, useLocalSearchParams } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { CameraView, useCameraPermissions } from "expo-camera";
import * as ImagePicker from "expo-image-picker";
import { colors, spacing, radius } from "@/src/theme";
import { decodeLicenseDisk } from "@/src/utils/licenseDisk";
import { apiFetch } from "@/src/api";

import { useAuth } from "@/src/context/AuthContext";
import { authGeneration } from "@/src/context/authGeneration";
import { clearScan, scanReturnTarget, scanTarget, stashScan } from "@/src/features/scan/discScan";
import { ScanRedesign, sendable, useCameraRelease } from "@/src/redesign/scan/ScanRedesign";

/** Dealers get the Car Feed circle scan (#5b; #622: the only dealer UI); an admin (VIN report order) keeps this scan. */
export default function ScanEntry() {
  const { user } = useAuth();
  return user?.role === "dealer" ? <ScanRedesign /> : <ScanScreen />;
}

// Ignore any barcode detection fired within this window after mount —
// avoids the CameraView firing an immediate "phantom" scan on re-entry
// when a barcode is still cached in its native buffer from a previous
// visit. Long enough to swallow the buffer, short enough to feel snappy.
const MOUNT_SETTLE_MS = 900;

/**
 * Scan / upload the SA license disc PDF-417 barcode.
 *
 * Two entry paths — both write to the same AsyncStorage keys so the
 * submit screen behaves identically on return:
 *   1. Live camera scan — expo-camera decodes PDF-417 on-device; we
 *      snap a still frame and persist it alongside the decoded data.
 *   2. Upload from gallery — dealer picks a photo; the backend runs
 *      zxing-cpp on the image and returns the decoded raw + parsed
 *      structured fields.
 */
function ScanScreen() {
  const router = useRouter();
  const owner = useAuth().user?.id;
  const params = useLocalSearchParams<{ returnPath?: string; submissionId?: string }>();
  const [permission, requestPermission] = useCameraPermissions();
  const [scanned, setScanned] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const cameraRef = useRef<any>(null);
  const mountedAtRef = useRef<number>(0); // set by the mount effect below (no clock read during render)
  // Take / Upload photo (#334): one at a time (set before the first await), the live camera let go while the
  // phone's camera is open, and a read started before leaving, losing focus or another session lands nowhere.
  const focused = useIsFocused();
  const photoBusy = useRef(false);
  const visit = useRef(0); // bumped on losing focus and on leaving
  const [picking, setPicking] = useState(false);
  const cameraReleased = useCameraRelease(!!permission?.granted && Platform.OS !== "web" && !picking);
  useEffect(() => { if (!focused) visit.current += 1; }, [focused]);
  useEffect(() => {
    const v = visit;
    return () => { v.current += 1; };
  }, []);

  useEffect(() => {
    // On every fresh mount, wipe any stale scan artefacts from a previous
    // session so this scan starts from a clean slate. This is what the
    // user hits after a "Reset" on the submit form: without the wipe,
    // the old barcode/parsed/photo would still be sitting in storage
    // and could confuse downstream screens.
    clearScan();
    mountedAtRef.current = Date.now();
  }, []);

  useEffect(() => {
    if (permission && !permission.granted && permission.canAskAgain) {
      requestPermission();
    }
  }, [permission, requestPermission]);

  const returnToCaller = () => {
    // `attachDisk` — the caller opened the scanner from a vehicle detail
    // to non-billably attach a licence disc to an existing sub. We route
    // back with `?attach=1` so the vehicle screen knows to consume the
    // stashed scan payload and PATCH /license-disk.
    const target = scanReturnTarget(params);
    if (target) {
      router.replace(target as any);
    } else {
      router.back();
    }
  };

  const persistAndReturn = async (
    raw: string,
    imageDataUrl?: string | null,
    parsedOverride?: any,
    current?: () => boolean, // a photo read: written, and returned from, only while still current
  ) => {
    let parsed: any = null;
    // Prefer a parsed object supplied by the caller (used when the backend
    // OCR-decoded the disc and gave us structured fields directly). Falls
    // back to the client-side PDF-417 string parser for the live-camera
    // scan path.
    try {
      parsed = parsedOverride && Object.keys(parsedOverride).length
        ? parsedOverride
        : decodeLicenseDisk(raw);
    } catch {
      parsed = null; // the disc's details are never logged (#240)
    }
    // One hand-over entry for this user and the screen that asked (#240), read once there.
    try {
      const kept = await stashScan({ raw, parsed, photo: imageDataUrl || null }, { owner, target: scanTarget(params), current });
      if (current && !(kept && current())) return;
    } catch (e: any) {
      if (current && !current()) return;
      toast.error("Couldn't keep the scan", e, "Scan the disc again.");
      return;
    }
    setTimeout(returnToCaller, 500);
  };

  // ------- Live camera scan handler -------
  const handleScanned = async ({ data }: { data: string }) => {
    // Guard 1: swallow anything the CameraView fires from a stale native
    // buffer immediately after mount — this is the "phantom scan" that
    // used to strand the user on "Scanned! Returning…" when they came
    // back to this screen after a Reset.
    if (Date.now() - mountedAtRef.current < MOUNT_SETTLE_MS) return;
    // Guard 2: only accept the first genuine scan per screen visit.
    if (scanned || photoBusy.current) return; // a photo is being taken or read (#334)
    if (!data || !String(data).trim()) return;
    setScanned(data);
    // Best-effort still capture from the live camera view. On web (Expo
    // Go browser preview) `takePictureAsync` isn't supported — we just
    // skip the photo capture there and rely on the decoded data.
    let photoDataUrl: string | null = null;
    try {
      const camera = cameraRef.current;
      if (camera?.takePictureAsync) {
        const shot = await camera.takePictureAsync({ base64: true, quality: 0.7, skipProcessing: true });
        if (shot?.base64) {
          photoDataUrl = `data:image/jpeg;base64,${shot.base64}`;
        }
      }
    } catch (err) {
      console.log("scan still-capture failed", err);
    }
    // Route the raw PDF-417 string through the backend `/decode` endpoint,
    // the authority (`licenseNumber`, `registerNumber`, etc.; the offline
    // decoder returns the same names, #264). Fallback behaviour: if the backend call fails (offline, 5xx, auth
    // expired) we pass `null` to `persistAndReturn`, which then uses the
    // local `decodeLicenseDisk()` so the dealer isn't blocked.
    let backendParsed: any = null;
    try {
      const json: any = await apiFetch("/api/vehicles/license-disk/decode", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ raw: data }),
      });
      if (json && typeof json === "object" && json.parsed) {
        backendParsed = json.parsed;
      }
    } catch (err) {
      console.log("backend decode failed, falling back to client parser", err);
    }
    await persistAndReturn(data, photoDataUrl, backendParsed);
  };

  // Manual reset — used by the "Retake" button when the user wants to
  // rescan (either after a mis-fire or simply to try a different frame).
  const retake = () => {
    setScanned(null);
    mountedAtRef.current = Date.now(); // re-open the settle window
  };

  // ------- Take / upload photo (server-side decode) handler -------
  // "camera": the phone's own camera, a photo taken there and then (#334); "library": one already on the phone.
  // Either is brought down to what the server reads (sendable: at most 2400 px, JPEG): a full-size phone photo sent
  // as it was could be over the server's size cap.
  // The library needs no photos permission: the system picker (iOS PHPicker, Android's photo picker) shows only what
  // the dealer chooses.
  const handlePhoto = async (source: "camera" | "library") => {
    if (photoBusy.current) return; // a second tap while one is under way
    photoBusy.current = true;
    const gen = visit.current, auth = authGeneration();
    const current = () => gen === visit.current && auth === authGeneration();
    const camera = source === "camera";
    setUploading(true);
    try {
      if (camera) {
        const perm = await ImagePicker.requestCameraPermissionsAsync();
        if (!current()) return;
        if (!perm.granted) {
          toast.warning("Camera access needed", "Allow camera access in Settings to take a photo of the licence disc, or upload one instead.");
          return;
        }
        setPicking(true); // the live barcode camera is let go: the phone's camera needs it
        await cameraReleased();
        if (!current()) return;
      }
      const open = camera ? ImagePicker.launchCameraAsync : ImagePicker.launchImageLibraryAsync;
      const result = await open({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        base64: true,
        quality: 0.9,
        allowsEditing: false,
        cameraType: ImagePicker.CameraType.back,
      });
      setPicking(false);
      if (!current() || result.canceled || !result.assets?.[0]) return;
      const photo = await sendable(result.assets[0]);
      if (!current()) return;
      const b64 = photo ? `data:image/jpeg;base64,${photo}` : null;
      if (!b64) {
        toast.error("Couldn't read the photo", undefined, "That photo couldn't be opened. Take or choose another photo of the disc.");
        return;
      }
      // `apiFetch` returns the parsed JSON directly (or throws on non-2xx); refused if the session changed (`generation`).
      let json: any;
      try {
        json = await apiFetch("/api/vehicles/license-disk/decode", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ image_base64: b64 }),
          generation: auth,
        });
      } catch (apiErr: any) {
        if (current()) toast.error("Couldn't read the barcode", apiErr, "Could not read the barcode on that photo. Please try a clearer, close-up shot of the license disc.");
        return;
      }
      if (!current()) return;
      setUploading(false);
      setScanned(json?.raw || "uploaded");
      // Persist BOTH the raw string (may be empty for OCR-only decodes)
      // AND the structured `parsed` object the backend already produced,
      // so submit.tsx picks up VIN/engine/etc. even when the barcode
      // itself couldn't be read and OCR did the extracting.
      await persistAndReturn(json?.raw || "", b64, json?.parsed || {}, current);
    } catch (err: any) {
      if (current()) toast.error("Couldn't read the photo", err);
    } finally {
      photoBusy.current = false;
      setPicking(false);
      setUploading(false);
    }
  };

  if (!permission) {
    return (
      <SafeAreaView style={styles.safe}>
        <TradeAppLoading color={colors.primary} />
      </SafeAreaView>
    );
  }

  // Phase 3.1 (2026-10-06): On web, skip the live PDF-417 camera view
  // entirely and route the dealer straight to the file-picker fallback
  // UI. Browser `getUserMedia` + `expo-camera`'s web shim is unreliable
  // across HTTPS previews and desktops without a rear camera; the
  // upload-photo path is strictly better UX on web and uses the same
  // backend `/api/vehicles/license-disk/decode` endpoint. Native
  // behaviour is unchanged.
  const forceWebFallback = Platform.OS === "web";

  if (forceWebFallback || !permission.granted) {
    return (
      <SafeAreaView style={styles.safe} edges={["top", "bottom"]}>
        <View style={styles.header}>
          <TouchableOpacity testID="scan-back-button" onPress={returnToCaller} style={styles.headerBtn} accessibilityRole="button" accessibilityLabel="Back">
            <Ionicons name="chevron-back" size={24} color="#fff" />
          </TouchableOpacity>
          <Text style={styles.headerTitle}>Scan License Disk</Text>
          <View style={{ width: 32 }} />
        </View>
        <View style={styles.permissionBox}>
          <Ionicons name={forceWebFallback ? "image-outline" : "camera"} size={64} color={colors.textDisabled} />
          <Text style={styles.permissionTitle}>
            {forceWebFallback ? "Upload a photo of the disc" : "Camera access needed"}
          </Text>
          <Text style={styles.permissionText}>
            {forceWebFallback
              ? "Pick a photo of your license disk — we'll decode the barcode on our servers."
              : "Allow camera access to scan license disc barcodes — or upload a photo from your library instead."}
          </Text>
          {forceWebFallback ? null : (
            <TouchableOpacity
              testID="request-permission-button"
              style={styles.permBtn}
              onPress={() => {
                if (permission.canAskAgain) {
                  requestPermission();
                } else {
                  toast.warning("Camera access needed", "Allow camera access in Settings to scan licence discs.");
                }
              }}
            >
              <Text style={styles.permBtnText}>Grant Access</Text>
            </TouchableOpacity>
          )}
          {forceWebFallback ? null : (
            <TouchableOpacity testID="take-photo-fallback" style={styles.uploadBtnAlt} onPress={() => handlePhoto("camera")} disabled={uploading}>
              <Ionicons name="camera-outline" size={20} color={colors.primary} />
              <Text style={styles.uploadBtnAltText}>Take photo of disc</Text>
            </TouchableOpacity>
          )}
          <TouchableOpacity
            testID="upload-photo-fallback"
            style={forceWebFallback ? styles.permBtn : styles.uploadBtnAlt}
            onPress={() => handlePhoto("library")}
            disabled={uploading}
          >
            {uploading ? (
              <TradeAppLoading color={forceWebFallback ? "#000" : colors.primary} />
            ) : forceWebFallback ? (
              <Text style={styles.permBtnText}>Choose photo</Text>
            ) : (
              <>
                <Ionicons name="image-outline" size={20} color={colors.primary} />
                <Text style={styles.uploadBtnAltText}>Upload photo from library</Text>
              </>
            )}
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <View style={styles.container}>
      {picking ? null : (
        <CameraView
          ref={(r) => { cameraRef.current = r; }}
          style={StyleSheet.absoluteFill}
          facing="back"
          barcodeScannerSettings={{
            barcodeTypes: ["pdf417", "qr", "code128", "code39", "ean13", "ean8"],
          }}
          onBarcodeScanned={scanned ? undefined : handleScanned}
        />
      )}
      <SafeAreaView style={styles.overlay} edges={["top", "bottom"]}>
        <View style={styles.topBar}>
          <TouchableOpacity testID="scan-close-button" onPress={returnToCaller} style={styles.headerBtn} accessibilityRole="button" accessibilityLabel="Close">
            <Ionicons name="close" size={26} color="#fff" />
          </TouchableOpacity>
          <Text style={styles.topBarTitle}>Scan License Disk</Text>
          <View style={{ width: 32 }} />
        </View>

        <View style={styles.center}>
          <View style={styles.frame}>
            <View style={[styles.corner, styles.tl]} />
            <View style={[styles.corner, styles.tr]} />
            <View style={[styles.corner, styles.bl]} />
            <View style={[styles.corner, styles.br]} />
          </View>
          <Text style={styles.hint}>
            {scanned ? "Scanned! Returning..." : "Align the barcode within the frame"}
          </Text>
          {scanned ? (
            <TouchableOpacity
              testID="scan-retake-btn"
              onPress={retake}
              style={styles.retakeBtn}
            >
              <Ionicons name="refresh" size={16} color="#fff" />
              <Text style={styles.retakeBtnText}>Retake</Text>
            </TouchableOpacity>
          ) : null}
        </View>

        <View style={styles.bottomBar}>
          <Text style={styles.bottomHint}>
            Supports PDF417 (SA license disk) and standard barcodes
          </Text>
          <TouchableOpacity testID="take-photo-btn" style={styles.uploadBtn} onPress={() => handlePhoto("camera")} disabled={uploading}>
            <Ionicons name="camera-outline" size={20} color="#fff" />
            <Text style={styles.uploadBtnText}>Take photo of disc</Text>
          </TouchableOpacity>
          <TouchableOpacity
            testID="upload-photo-btn"
            style={styles.uploadBtn}
            onPress={() => handlePhoto("library")}
            disabled={uploading}
          >
            {uploading ? (
              <TradeAppLoading color="#fff" />
            ) : (
              <>
                <Ionicons name="image-outline" size={20} color="#fff" />
                <Text style={styles.uploadBtnText}>Upload photo of disc instead</Text>
              </>
            )}
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#000" },
  safe: { flex: 1, backgroundColor: colors.bg, alignItems: "center", justifyContent: "center" },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  headerBtn: { padding: 4 },
  headerTitle: { color: "#fff", fontSize: 17, fontWeight: "700" },
  permissionBox: { flex: 1, alignItems: "center", justifyContent: "center", padding: spacing.xl, gap: spacing.sm },
  permissionTitle: { color: colors.text, fontSize: 20, fontWeight: "800", marginTop: spacing.md },
  permissionText: { color: colors.textSecondary, textAlign: "center", fontSize: 14 },
  permBtn: {
    marginTop: spacing.lg,
    paddingHorizontal: spacing.xl,
    paddingVertical: 12,
    backgroundColor: colors.primary,
    borderRadius: radius.pill,
  },
  permBtnText: { color: "#000", fontWeight: "800", letterSpacing: 1 },
  uploadBtnAlt: {
    marginTop: spacing.md,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: spacing.lg,
    paddingVertical: 10,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.primary,
    backgroundColor: "transparent",
  },
  uploadBtnAltText: { color: colors.primary, fontWeight: "700" },
  overlay: { flex: 1, backgroundColor: "transparent" },
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    padding: spacing.md,
    backgroundColor: "rgba(0,0,0,0.6)",
  },
  topBarTitle: { color: "#fff", fontSize: 17, fontWeight: "700" },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  frame: { width: 280, height: 180, position: "relative" },
  corner: { position: "absolute", width: 30, height: 30, borderColor: colors.primary },
  tl: { top: 0, left: 0, borderTopWidth: 4, borderLeftWidth: 4 },
  tr: { top: 0, right: 0, borderTopWidth: 4, borderRightWidth: 4 },
  bl: { bottom: 0, left: 0, borderBottomWidth: 4, borderLeftWidth: 4 },
  br: { bottom: 0, right: 0, borderBottomWidth: 4, borderRightWidth: 4 },
  hint: { color: "#fff", marginTop: spacing.lg, fontSize: 14, textAlign: "center" },
  retakeBtn: {
    marginTop: spacing.md,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.55)",
    backgroundColor: "rgba(0,0,0,0.55)",
  },
  retakeBtnText: { color: "#fff", fontWeight: "700", fontSize: 13, letterSpacing: 0.5 },
  bottomBar: {
    padding: spacing.md,
    backgroundColor: "rgba(0,0,0,0.7)",
    alignItems: "center",
    gap: spacing.sm,
  },
  bottomHint: { color: "#DDD", fontSize: 12, textAlign: "center" },
  uploadBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: spacing.lg,
    paddingVertical: 10,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.4)",
    backgroundColor: "rgba(255,255,255,0.08)",
    minWidth: 250,
    justifyContent: "center",
  },
  uploadBtnText: { color: "#fff", fontWeight: "600", fontSize: 14 },
});
