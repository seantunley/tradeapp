/**
 * Get cover, desktop (app.js vScan `.gc-desk`): Read the disc four ways (this computer's camera, My phone by default,
 * a handheld scanner, a photo), Enter it yourself, and Current valuations with activity. No R50: billing is
 * removed (#209). The scan link, the lists and the hand-over to Submit are the ones the app already had.
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import * as ImagePicker from "expo-image-picker";
import FileText from "lucide-react-native/icons/file-text";
import Play from "lucide-react-native/icons/play";
import ShieldCheck from "lucide-react-native/icons/shield-check";
import Send from "lucide-react-native/icons/send";
import { coverList } from "../CoverList";

import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { useAuth } from "@/src/context/AuthContext";
import { useActingDealership } from "@/src/features/groups/DealershipSwitcher";
import { decodePhoto, decodeRaw, stashScan, usableDisc } from "@/src/features/scan/discScan";
import { VIN_RULE, vinProblem } from "@/src/utils/vin";
import { body, TYPE } from "../fonts";
import { newCar } from "../nav";
import { NavIcon } from "../NavIcon";
import { Page, PageControls, PageHead } from "../Page";
import { C, HOME, vehicleColors } from "../tokens";
import { Btn, Field, Labelled, Panel } from "../ui";
import { useScopedLoad } from "../useScopedLoad";
import { CurrentCovers } from "./CurrentCovers";
import { DiscMethodArt, type DiscMethod } from "./DiscMethodArt";
import { maskPhone, vinCheck } from "./model";
import { fullUrl } from "./scanLinkUrl";
import { draftLabel, loadDrafts } from "./SavedDrafts";

export const POLL_MS = 3000;

/** waiting: polled while the screen has focus; used / expired: terminal, polling stopped, send a new one. */
type Link = { id: string; url: string; sent: boolean; to: string; expires_at?: string; phase: "waiting" | "used" | "expired"; reconnecting?: boolean };

/**
 * The scan link (review of #223): one send at a time; a send that answers after the screen unmounted does nothing;
 * one poll at a time (each poll schedules the next), only while focused and only for the current link, so a late
 * answer for a replaced link or an unmounted screen is ignored. Scanned routes once; used or expired stop with a
 * message; a network error keeps polling (the link may still be live) and says it is reconnecting.
 */
function useScanLink() {
  const router = useRouter();
  const [link, setLink] = useState<Link | null>(null);
  const [sending, setSending] = useState(false);
  const busy = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const send = async () => {
    if (busy.current) return;
    busy.current = true;
    setSending(true);
    try {
      const l = await apiFetch("/api/scan-links", { method: "POST" });
      if (mounted.current) setLink({ ...l, phase: "waiting" });
    } catch (e: any) {
      if (mounted.current) toast.error("Couldn't send the scan link", e);
    } finally {
      busy.current = false;
      if (mounted.current) setSending(false);
    }
  };

  const live = link?.phase === "waiting" ? link.id : null;
  useFocusEffect(useCallback(() => {
    if (!live) return;
    let on = true;
    let timer: ReturnType<typeof setTimeout>;
    const mine = (patch: Partial<Link> | null) => setLink((l) => (l?.id !== live ? l : patch ? { ...l, ...patch } : null));
    const poll = async () => {
      try {
        const s = await apiFetch(`/api/scan-links/${live}`);
        if (!on) return;
        if (s?.status === "scanned") {
          on = false;
          mine(null); // the Submit form takes the disc; the card is ready for the next car
          router.push(`/submit?link=${live}` as never);
          return;
        }
        if (s?.status === "consumed") return mine({ phase: "used" });
        mine({ reconnecting: false });
      } catch (e: any) {
        if (!on) return;
        if (e?.status === 404 || e?.status === 410) return mine({ phase: "expired" });
        mine({ reconnecting: true });
      }
      if (on) timer = setTimeout(poll, POLL_MS);
    };
    timer = setTimeout(poll, POLL_MS);
    return () => { on = false; clearTimeout(timer); };
  }, [live, router]));
  return { link, send, sending };
}

/**
 * A disc read on this computer (handheld scanner or a photo) goes to Submit the way the phone's scan screen hands it
 * over (#240): stashed for this user, taken by Submit when it opens. `busy` keeps it to one read at a time.
 */
function useDeskRead() {
  const router = useRouter();
  const owner = useAuth().user?.id;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reading = useRef(false);
  const read = async (get: () => Promise<Awaited<ReturnType<typeof decodeRaw>> | null>) => {
    if (reading.current) return;
    reading.current = true;
    setBusy(true); setError(null);
    try {
      const disc = await get();
      if (!disc) return; // cancelled
      if (!usableDisc(disc)) throw new Error("No VIN or registration could be read. Try again, or type them in.");
      if (await stashScan(disc, { owner, target: "submit" })) router.push(newCar("scan"));
    } catch (e: any) {
      setError(e?.message || "That disc couldn't be read. Try again, or type the details in.");
    } finally {
      reading.current = false;
      setBusy(false);
    }
  };
  const fromScanner = (raw: string) => read(async () => (raw.trim() ? decodeRaw(raw.trim(), null) : null));
  const fromPhoto = () => read(async () => {
    const res = await ImagePicker.launchImageLibraryAsync({ base64: true, quality: 0.8, mediaTypes: ["images"] });
    if (res.canceled || !res.assets?.[0]?.base64) return null;
    return decodePhoto(`data:image/jpeg;base64,${res.assets[0].base64}`);
  });
  return { busy, error, fromScanner, fromPhoto, clear: () => setError(null) };
}

const MODES: [DiscMethod, string][] = [
  ["phone", "My phone"], ["cam", "Camera"], ["wedge", "Scanner"], ["upload", "Upload photo"],
];
const minutesLeft = (iso?: string) => { const m = iso ? Math.round((Date.parse(iso) - Date.now()) / 60000) : NaN; return m > 0 ? m : null; };

/** Keyed by user and acting dealership: another one starts a fresh screen (no link, typing or lists carried over). */
export function GetCoverDesktop() {
  const { user } = useAuth();
  const acting = useActingDealership();
  return <GetCover key={`${user?.id ?? ""}|${acting ?? ""}`} />;
}

/** `.gs-in b` and its sand line. */
function StageText({ title, text, labelFor }: { title: string; text?: string; labelFor?: string }) {
  return (
    <>
      <Text nativeID={labelFor} accessibilityRole="header" style={s.stageTitle}>{title}</Text>
      {text ? <Text style={s.scanCaption}>{text}</Text> : null}
    </>
  );
}

function GetCover() {
  const router = useRouter();
  const compact = useWindowDimensions().width < 1160;
  const { user } = useAuth();
  const { link, send, sending } = useScanLink();
  const { data: drafts } = useScopedLoad(loadDrafts);
  const latest = drafts?.rows[0];
  const draftsLabel = drafts ? `Saved drafts (${drafts.rows.length}${drafts.next ? "+" : ""})` : "Saved drafts";
  const deskRead = useDeskRead();
  const [mode, setMode] = useState<DiscMethod>("phone");
  const [reg, setReg] = useState("");
  const [vinText, setVin] = useState("");
  const [wedge, setWedge] = useState("");
  const check = vinCheck(reg, vinText);
  const phone = maskPhone(user?.dealer_info?.phone ?? "") || "your phone";
  const go = () => {
    const bad = vinProblem(vinText); // a VIN typed wrong doesn't move forward (#456): Enter in a field says why
    if (bad) { toast.warning("Check the VIN", bad); return; }
    if (check.ok) router.push(`${newCar()}&reg=${encodeURIComponent(reg.trim())}&vin=${encodeURIComponent(check.vin)}` as never);
  };

  const stage = (() => {
    if (mode === "cam") {
      return (
        <View style={s.actionRow}>
          <View style={{ flex: 1 }}>
            <StageText title="Hold the disc up to your camera" text="Fit it inside the circle. A laptop's built-in camera or a USB webcam both work." />
          </View>
          <Btn kind="success" small icon="camera" label="Start camera" onPress={() => router.push("/scan" as never)} style={s.actionButton} testID="start-camera" />
        </View>
      );
    }
    if (mode === "wedge") {
      return (
        <View style={s.gsIn}>
          <StageText title="Scan the barcode on the disc" labelFor="wedge-label"
            text="Any USB or Bluetooth 2D barcode scanner that types into the page works. Click the box, then scan." />
          <View style={{ alignSelf: "stretch", marginTop: 8 }}>
            <Field value={wedge} onChangeText={(v) => { setWedge(v); deskRead.clear(); }} autoFocus autoCapitalize="none" autoCorrect={false}
              placeholder="Waiting for the scanner…" accessibilityLabel="Scan the barcode on the disc"
              onSubmitEditing={() => deskRead.fromScanner(wedge)} editable={!deskRead.busy} testID="wedge-input" />
          </View>
          {deskRead.busy ? <Text style={[TYPE.textSm, { color: C.sand }]}>Reading the disc…</Text> : null}
          {deskRead.error ? <Text role="alert" style={[TYPE.textSm, { color: C.red }]} testID="desk-read-error">{deskRead.error}</Text> : null}
        </View>
      );
    }
    if (mode === "upload") {
      return (
        <Pressable onPress={deskRead.fromPhoto} disabled={deskRead.busy} accessibilityRole="button" accessibilityLabel="Choose a photo of the disc"
          testID="upload-disc" style={({ hovered }) => [s.drop, hovered && s.dropHover]}>
          <NavIcon name="upload" size={24} color={C.green} />
          <StageText title={deskRead.busy ? "Reading the disc…" : "Choose a photo of the disc"} text="Click to pick one from this computer" />
          {deskRead.error ? <Text role="alert" style={[TYPE.textSm, { color: C.red }]} testID="desk-read-error">{deskRead.error}</Text> : null}
        </Pressable>
      );
    }
    // My phone: the SMS scan link (BulkSMS); the details land here.
    if (!link) return (
      <View style={s.actionRow}>
        <View style={s.secure}><ShieldCheck color={C.green} size={22} aria-hidden /></View>
        <View style={{ flex: 1 }}>
          <StageText title="Send a secure scan link" text={`SMS to ${phone}`} />
        </View>
        <Btn kind="success" small onPress={() => void send()} disabled={sending} style={s.actionButton} testID="send-scan-link" accessibilityLabel="Send link"
          label={<><Send size={15} color={C.void} aria-hidden /><Text style={[s.draftLabel, { color: C.void }]}>{sending ? "Sending…" : "Send link"}</Text></>} />
      </View>
    );
    const mins = minutesLeft(link.expires_at);
    return (
      <View style={s.gsIn}>
        {link.phase === "used" ? (
          <StageText title="Scan with your phone" text="This link was used. Send a new one to scan another car." />
        ) : link?.phase === "expired" ? (
          <StageText title="Scan with your phone" text="This link expired. Send a new one." />
        ) : link.sent ? (
            <StageText title="SMS scan link sent"
              text={`Sent to ${link.to}. Open it on your phone and scan the disc; the details land here.${mins ? ` The link works for ${mins} minutes.` : ""}`} />
          ) : (
            <>
              <StageText title="Waiting for the scan…" text="No SMS was sent. Open this link on your phone, signed in:" />
              <Text selectable style={[TYPE.textSm, { color: C.white }]}>{fullUrl(link.url)}</Text>
            </>
        )}
        {link?.reconnecting ? <Text style={[TYPE.textSm, { color: C.sand }]}>Reconnecting…</Text> : null}
        <Btn kind="success" small block onPress={() => void send()} disabled={sending}
          label={sending ? "Sending…" : "Send a new link"} testID="send-scan-link" style={s.scanButton} />
      </View>
    );
  })();

  return (
    <Page fit testID="get-cover" style={coverList.page}>
      <PageControls fraction={0.59} gap={16} testID="get-cover-controls">
        <PageHead style={{ alignItems: "center" }} title="Get cover" sub="Scan the licence disc or start with a registration or VIN." right={
        <View style={s.draftActions} role="group" accessibilityLabel="Draft actions">
          <Btn small kind="graphite" style={s.draftButton} testID="saved-drafts-link" accessibilityLabel={draftsLabel}
            onPress={() => router.push("/saved-drafts" as never)}
            label={<><FileText size={16} color={C.paper} aria-hidden /><Text style={s.draftLabel}>{draftsLabel}</Text></>} />
          <Btn small kind="primary" style={s.draftButton} testID="resume-draft"
            accessibilityLabel={latest ? `Resume draft: ${draftLabel(latest)}` : "Resume draft"}
            disabled={!latest} onPress={() => {
              if (latest) router.push({ pathname: "/submit", params: { draft: latest.id } });
            }}
            label={<><Play size={16} color={C.void} aria-hidden /><Text style={[s.draftLabel, { color: C.void }]}>Resume draft</Text></>} />
        </View>
        } />
        <View style={s.top}>
          <Panel style={[s.entryPanel, { flex: 1.27 }, compact && s.compactPanel]} testID="read-disc">
            <View style={s.scanLayout}>
              <View style={s.methodArea}>
                <View style={s.scanHeading}>
                  <NavIcon name="getCover" size={23} color={C.green} />
                  <Text accessibilityRole="header" style={s.scanTitle}>Read the disc</Text>
                </View>
                <View role="group" accessibilityLabel="How to read the disc" style={[s.methods, compact && s.compactMethods]}>
                  {MODES.map(([key, label]) => {
                    const active = mode === key;
                    return (
                      <Pressable key={key} role="button" accessibilityLabel={key === "phone" ? "My phone (recommended)" : label}
                        accessibilityState={{ selected: active }} aria-pressed={active} testID={`mode-${key}`}
                        onPress={() => { setMode(key); deskRead.clear(); }}
                        style={({ hovered, pressed }) => [s.method, compact && s.compactMethod, compact && key === "upload" && s.compactUpload,
                          hovered && s.methodHover, active && s.methodOn, pressed && s.methodPressed]}>
                        <View style={[s.art, compact && s.compactArt]}><DiscMethodArt method={key} /></View>
                        <Text style={[s.methodLabel, compact && s.compactLabel, active && s.activeLabel]}>{label}</Text>
                        {active && <View style={s.selected}><NavIcon name="check" size={14} color={C.void} /></View>}
                      </Pressable>
                    );
                  })}
                </View>
              </View>
              <View style={s.stage} testID={`stage-${mode}`}>{stage}</View>
            </View>
          </Panel>
          <Panel style={[s.entryPanel, { flex: 1 }]} testID="enter-it">
            <View>
              <Text accessibilityRole="header" style={s.scanTitle}>Enter it yourself</Text>
              <Text style={s.scanCaption}>Either field is enough to start.</Text>
            </View>
            <View style={s.manualFields}>
              <Labelled label="Registration" style={s.regField} labelStyle={s.manualLabel}>
                <Field value={reg} onChangeText={setReg} placeholder="CA 123 456" placeholderTextColor={C.dusk} autoCapitalize="characters" autoCorrect={false}
                  style={s.manualInput} onSubmitEditing={go} testID="enter-reg" />
              </Labelled>
              <Labelled label="VIN" style={s.vinField} labelStyle={s.manualLabel}
                hint={check.error || check.ok ? undefined : check.hint || undefined} error={check.error ? check.hint || VIN_RULE : undefined}>
                <Field value={vinText} onChangeText={setVin} placeholder="17 characters" placeholderTextColor={C.dusk} autoCapitalize="characters" autoCorrect={false}
                  style={s.manualInput} onSubmitEditing={go} testID="enter-vin" />
              </Labelled>
            </View>
            <Btn kind="primary" small block icon="proceed" iconColor={check.ok ? C.void : C.paper} label="Continue to vehicle details" onPress={go} disabled={!check.ok}
              style={[s.scanButton, !check.ok && s.continueDisabled]} textStyle={!check.ok ? s.disabledText : undefined} testID="enter-continue" />
          </Panel>
        </View>
      </PageControls>
      <CurrentCovers />
    </Page>
  );
}

const gradient = (backgroundImage: string) => Platform.OS === "web" ? { backgroundImage } : {};

const s = StyleSheet.create({
  top: { flexDirection: "row", gap: 14, alignItems: "stretch" },
  draftActions: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 },
  draftButton: { borderRadius: 7, minHeight: 36, paddingHorizontal: 12 },
  draftLabel: { ...body(600), fontSize: 13, lineHeight: 17, color: C.white },
  entryPanel: { minWidth: 0, padding: 14, gap: 14, justifyContent: "space-between", backgroundColor: C.ink, borderColor: C.mist },
  compactPanel: { paddingHorizontal: 14 },
  scanLayout: { flexGrow: 1, justifyContent: "space-between", gap: 14 },
  scanHeading: { flexDirection: "row", alignItems: "center", gap: 7 },
  methodArea: { minWidth: 0 },
  scanTitle: { ...body(700), fontSize: 18, lineHeight: 24, color: C.white },
  stageTitle: { ...body(700), fontSize: 14, lineHeight: 20, color: C.white },
  scanCaption: { ...body(400), fontSize: 14, lineHeight: 19, color: C.paper },
  methods: { flexDirection: "row", gap: 8, marginTop: 12 },
  compactMethods: { gap: 6 },
  method: { flex: 1, minWidth: 0, minHeight: 98, alignItems: "center", gap: 6, paddingVertical: 10, paddingHorizontal: 3,
    borderRadius: 10, borderWidth: 1, borderColor: vehicleColors.cardBorder, backgroundColor: C.slate,
    ...gradient("linear-gradient(160deg, #2a2e33, #1c1f23 64%, #191b1f)"), boxShadow: "inset 0 1px 0 #ffffff0d, 0 2px 4px #0003" },
  compactMethod: { paddingTop: 16, paddingHorizontal: 0, gap: 2 },
  compactUpload: { flex: 1.22 },
  methodHover: { ...gradient(vehicleColors.headGradient), borderColor: HOME.hint },
  methodOn: { backgroundColor: HOME.tiles.get.inset, borderColor: C.green,
    ...gradient("linear-gradient(155deg, #284c40, #18332c 63%, #142924)"),
    boxShadow: "inset 0 1px 0 #baffd823, 0 0 12px #61efac15" },
  methodPressed: { transform: [{ scale: 0.98 }] },
  art: { filter: "drop-shadow(0 3px 3px #0008)" },
  compactArt: { transform: [{ scale: 0.88 }] },
  selected: { position: "absolute", top: 5, right: 5, width: 17, height: 17, borderRadius: 9, alignItems: "center",
    justifyContent: "center", backgroundColor: C.green },
  methodLabel: { ...body(600), fontSize: 14, lineHeight: 18, maxWidth: "100%", color: C.white, textAlign: "center" },
  compactLabel: { fontSize: 12 },
  activeLabel: { color: HOME.tiles.get.light },
  actionRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  secure: { width: 36, height: 36, borderRadius: 10, backgroundColor: C.greenTint, justifyContent: "center", alignItems: "center" },
  actionButton: { minHeight: 38, borderRadius: 8, paddingHorizontal: 15 },
  stage: { minWidth: 0, borderTopWidth: 1, borderTopColor: HOME.divider, paddingTop: 12 },
  gsIn: { gap: 6, alignItems: "flex-start" },
  scanButton: { minHeight: 36, borderRadius: 7, marginTop: 3, paddingHorizontal: 9 },
  continueDisabled: { opacity: 1, backgroundColor: C.mist, borderColor: C.fog },
  disabledText: { color: C.paper },
  manualFields: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  regField: { flex: 1 },
  vinField: { flex: 1.65 },
  manualLabel: { ...body(600), color: C.paper },
  manualInput: { backgroundColor: C.ink, color: C.white, minHeight: 38, borderRadius: 7, paddingHorizontal: 10, fontSize: 14 },
  drop: { alignSelf: "stretch", alignItems: "center", gap: 4, paddingVertical: 12, paddingHorizontal: 16, borderWidth: 1,
    borderStyle: "dashed", borderColor: C.fog, borderRadius: 10 },
  dropHover: { backgroundColor: C.greenTint, borderColor: C.green },
});
