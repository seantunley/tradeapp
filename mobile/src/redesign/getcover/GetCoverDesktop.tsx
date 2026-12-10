/**
 * Get cover, desktop (app.js vScan `.gc-desk`): Read the disc four ways (this computer's camera, My phone by default,
 * a handheld scanner, a photo), Enter it yourself, and Current covers with the live feed column. No R50: billing is
 * removed (#209). The scan link, the lists and the hand-over to Submit are the ones the app already had.
 */
import { carName } from "@/src/utils/carName";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Image, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import * as ImagePicker from "expo-image-picker";
import FileText from "lucide-react-native/icons/file-text";
import Play from "lucide-react-native/icons/play";
import Smartphone from "lucide-react-native/icons/smartphone";
import SmartphoneNfc from "lucide-react-native/icons/smartphone-nfc";

import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { useAuth } from "@/src/context/AuthContext";
import { useActingDealership } from "@/src/features/groups/DealershipSwitcher";
import { decodePhoto, decodeRaw, stashScan, usableDisc } from "@/src/features/scan/discScan";
import { ago, rand } from "../format";
import { VIN_RULE, vinProblem } from "@/src/utils/vin";
import { body, heading, TYPE } from "../fonts";
import { NavIcon, type IconName } from "../NavIcon";
import { Page, PageHead } from "../Page";
import { DTable, sortDate, type Col } from "../Table";
import { C, radius } from "../tokens";
import { useNow } from "../useNow";
import { Btn, Empty, Field, Labelled, Panel, Sec, Tag, TextLink } from "../ui";
import { useScopedLoad } from "../useScopedLoad";
import { stageOf } from "../vehicle/model";
import { feedLeft, maskPhone, STATUS, vinCheck } from "./model";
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

/** Current covers and drafts, per user and acting dealership, reloaded on focus (useScopedLoad). */
function useLists() {
  const { data, error, loading, reload } = useScopedLoad(async (signal) => {
    const mine = await apiFetch("/api/submissions/my", { signal });
    return {
      cars: (Array.isArray(mine) ? mine : mine?.submissions ?? []).filter((s: any) => !s.retracted && ["await", "decide"].includes(stageOf(s))),
    };
  }, { watch: true }); // covers arriving show without a refresh (#332)
  return { cars: (data?.cars ?? []) as any[], error, loading, reload };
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
      if (await stashScan(disc, { owner, target: "submit" })) router.push("/submit" as never);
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

type Mode = "cam" | "phone" | "wedge" | "upload";
const MODES: [Mode, string, IconName][] = [["cam", "This computer’s camera", "camera"], ["phone", "My phone", "phone"],
  ["wedge", "Handheld scanner", "barcode"], ["upload", "Upload a photo", "gallery"]];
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
  const { width } = useWindowDimensions();
  const sideBySide = width >= 1440;
  const now = useNow();
  const { user } = useAuth();
  const { link, send, sending } = useScanLink();
  const { cars, error, loading, reload } = useLists();
  const { data: drafts } = useScopedLoad(loadDrafts);
  const latest = drafts?.[0];
  const draftsLabel = drafts ? `Saved drafts (${drafts.length})` : "Saved drafts";
  const deskRead = useDeskRead();
  const [mode, setMode] = useState<Mode>("phone");
  const [reg, setReg] = useState("");
  const [vinText, setVin] = useState("");
  const [wedge, setWedge] = useState("");
  const check = vinCheck(reg, vinText);
  const phone = maskPhone(user?.dealer_info?.phone ?? "") || "your phone";
  const go = () => {
    const bad = vinProblem(vinText); // a VIN typed wrong doesn't move forward (#456): Enter in a field says why
    if (bad) { toast.warning("Check the VIN", bad); return; }
    if (check.ok) router.push(`/submit?reg=${encodeURIComponent(reg.trim())}&vin=${encodeURIComponent(check.vin)}` as never);
  };

  const stage = (() => {
    if (mode === "cam") {
      return (
        <View style={s.gsIn}>
          <StageText title="Hold the disc up to your camera" text="Fit it inside the circle. A laptop's built-in camera or a USB webcam both work." />
          <Btn kind="primary" small icon="camera" label="Start camera" onPress={() => router.push("/scan" as never)} style={s.gsBtn} testID="start-camera" />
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
          testID="upload-disc" style={({ hovered }: any) => [s.drop, { borderColor: hovered ? C.white : C.mist }]}>
          <NavIcon name="upload" size={28} color={C.sand} />
          <StageText title={deskRead.busy ? "Reading the disc…" : "Choose a photo of the disc"} text="Click to pick one from this computer" />
          {deskRead.error ? <Text role="alert" style={[TYPE.textSm, { color: C.red }]} testID="desk-read-error">{deskRead.error}</Text> : null}
        </Pressable>
      );
    }
    // My phone: the SMS scan link (BulkSMS); the details land here.
    const mins = minutesLeft(link?.expires_at);
    return (
      <View style={s.gsIn}>
        <SmartphoneNfc size={31} strokeWidth={1.7} color={C.green} aria-hidden />
        {link?.phase === "used" ? (
          <StageText title="Scan with your phone" text="This link was used. Send a new one to scan another car." />
        ) : link?.phase === "expired" ? (
          <StageText title="Scan with your phone" text="This link expired. Send a new one." />
        ) : link ? (
          link.sent ? (
            <StageText title="SMS scan link sent"
              text={`Sent to ${link.to}. Open it on your phone and scan the disc; the details land here.${mins ? ` The link works for ${mins} minutes.` : ""}`} />
          ) : (
            <>
              <StageText title="Waiting for the scan…" text="No SMS was sent. Open this link on your phone, signed in:" />
              <Text selectable style={[TYPE.textSm, { color: C.white }]}>{fullUrl(link.url)}</Text>
            </>
          )
        ) : (
          <StageText title="Scan with your phone" text={`A secure scan link will be sent to ${phone} to capture the licence disc.`} />
        )}
        {link?.reconnecting ? <Text style={[TYPE.textSm, { color: C.sand }]}>Reconnecting…</Text> : null}
        <Btn kind="primary" small block onPress={send} disabled={sending}
          label={sending ? "Sending…" : link ? "Send a new link" : "Send scan link"} testID="send-scan-link" style={s.scanButton} />
      </View>
    );
  })();

  const columns: Col<any>[] = [
    { key: "car", label: "Vehicle", flex: 2.1, sortValue: c => carName(c.year_registered ?? c.year, c.make_name, c.model_name, c.derivative_name), render: (c) => (
      <View style={s.car}>
      {sideBySide ? <View style={s.thumb}>{c.thumbnail || c.front_photo ? <Image source={{ uri: c.thumbnail || c.front_photo }} style={StyleSheet.absoluteFill} resizeMode="cover" /> : null}</View> : null}
      <View style={{ gap: 2 }}>
        <Text style={[heading(600), { fontSize: 16, lineHeight: 18, color: C.white }]}>{carName(c.year_registered ?? c.year, c.make_name, c.model_name, c.derivative_name)}</Text>
        <Text style={[TYPE.textSm, { color: C.sand }]}>{[c.license_number, c.reference].filter(Boolean).join(" · ")}</Text>
      </View>
      </View>
    ) },
    { key: "n", label: "Covers", flex: 0.7, align: "right", sortValue: c => c.open_cover_count ?? c.cover_count ?? 0, render: (c) => String(c.open_cover_count ?? c.cover_count ?? 0) },
    { key: "hi", label: "Highest cover", flex: 1, align: "right", sortValue: c => c.top_cover_zar ?? (c.open_cover_count == null ? c.highest_cover_zar : null), render: (c) => (
      <Text style={[heading(600), { fontSize: 18, lineHeight: 27, color: C.white }]}>
        {rand(c.top_cover_zar ?? (c.open_cover_count == null ? c.highest_cover_zar : null))}
      </Text>
    ) },
    ...(sideBySide ? [{ key: "last", label: "Last cover", flex: 1, align: "right" as const, sortValue: (c: any) => sortDate(c.last_cover_at), render: (c: any) => (c.last_cover_at ? ago(c.last_cover_at, now) : "—") }] : []),
    { key: "feed", label: "Live feed", flex: 1, align: "right", sortValue: c => sortDate(c.feed_until), render: (c) => feedLeft(c.feed_until, now) },
    { key: "st", label: "Status", flex: 1.1, align: "right", sortValue: c => (STATUS[stageOf(c) as "await" | "decide"] ?? STATUS.await)[0], render: (c) => { const [l, tone] = STATUS[stageOf(c) as "await" | "decide"] ?? STATUS.await; return <Tag label={l} tone={tone} style={{ alignSelf: "flex-end" }} />; } },
    { key: "open", label: "Action", width: 72, align: "right", render: (c) => (
      <Btn small label="Open" onPress={() => router.push(`/vehicle/${c.id}` as never)} />
    ) },
  ];

  return (
    <Page testID="get-cover">
      <PageHead title="Get cover" sub="Scan the licence disc or enter the registration and VIN to start a submission."
        right={
          <View style={s.draftActions} role="group" accessibilityLabel="Draft actions">
            <Btn small style={s.draftButton} testID="saved-drafts-link" accessibilityLabel={draftsLabel}
              onPress={() => router.push("/saved-drafts" as never)}
              label={<><FileText size={15} color={C.white} aria-hidden /><Text style={s.draftLabel}>{draftsLabel}</Text></>} />
            <Btn small style={s.draftButton} testID="resume-draft"
              accessibilityLabel={latest ? `Resume draft: ${draftLabel(latest)}` : "Resume draft"}
              disabled={!latest} onPress={() => {
                if (latest) router.push({ pathname: "/submit", params: { draft: latest.id } });
              }}
              label={<><Play size={15} color={C.white} aria-hidden /><Text style={s.draftLabel}>Resume draft</Text></>} />
          </View>
        } />
      <View style={[s.top, !sideBySide && { flexDirection: "column" }]}>
        <Panel style={[s.entryPanel, sideBySide && { flex: 1.45 }]} testID="read-disc">
          <View style={s.scanLayout}>
            <View style={s.methodArea}>
              <Text accessibilityRole="header" style={s.scanTitle}>Read the disc</Text>
              <Text style={s.scanCaption}>Choose how to scan the vehicle’s licence disc.</Text>
              <View role="group" accessibilityLabel="How to read the disc" style={s.methods}>
                {MODES.map(([key, label, icon]) => {
                  const active = mode === key;
                  const color = active ? C.green : C.white;
                  return (
                    <Pressable key={key} role="button" accessibilityLabel={key === "phone" ? "My phone (recommended)" : label}
                      accessibilityState={{ selected: active }} aria-pressed={active} testID={`mode-${key}`}
                      onPress={() => { setMode(key); deskRead.clear(); }}
                      style={({ hovered }) => [s.method, hovered && s.methodHover, active && s.methodOn]}>
                      {active ? <View style={s.check} aria-hidden><NavIcon name="check" size={11} color={C.void} /></View> : null}
                      {key === "phone" ? <Smartphone size={24} strokeWidth={1.7} color={color} aria-hidden /> : <NavIcon name={icon} size={24} color={color} />}
                      <Text style={s.methodLabel}>{label}
                        {key === "phone" ? <Text style={s.recommendedLabel}>{"\n(recommended)"}</Text> : null}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
            <View style={s.stage} testID={`stage-${mode}`}>{stage}</View>
          </View>
        </Panel>
        <Panel style={[s.entryPanel, sideBySide && { flex: 1 }]} testID="enter-it">
          <View>
            <Text accessibilityRole="header" style={s.scanTitle}>Enter it yourself</Text>
            <Text style={s.scanCaption}>Already have the details? Enter the registration and VIN below.</Text>
          </View>
          <View style={s.manualFields}>
            <Labelled label="Registration" style={s.regField} labelStyle={s.manualLabel}>
              <Field value={reg} onChangeText={setReg} placeholder="e.g. CA 123 456" placeholderTextColor={C.fog} autoCapitalize="characters" autoCorrect={false}
                style={s.manualInput} onSubmitEditing={go} testID="enter-reg" />
            </Labelled>
            <Labelled label="VIN" style={s.vinField} labelStyle={s.manualLabel}
              hint={check.error || check.ok ? undefined : check.hint || undefined} error={check.error ? check.hint || VIN_RULE : undefined}>
              <Field value={vinText} onChangeText={setVin} placeholder="17 characters" placeholderTextColor={C.fog} autoCapitalize="characters" autoCorrect={false}
                style={s.manualInput} onSubmitEditing={go} testID="enter-vin" />
            </Labelled>
          </View>
          <Btn kind="primary" small block label="Continue to vehicle details" onPress={go} disabled={!check.ok}
            style={[s.scanButton, !check.ok && s.continueDisabled]} textStyle={!check.ok ? s.disabledText : undefined} testID="enter-continue" />
        </Panel>
      </View>
      <View style={s.recent}>
        <Sec title="Current covers" style={{ marginTop: 8 }} right={<TextLink label="All submissions" onPress={() => router.push("/submissions" as never)} />} />
        <DTable label="Current covers" columns={columns} rows={cars} rowKey={(c) => c.id} onOpen={(c) => router.push(`/vehicle/${c.id}` as never)}
          empty={<Empty text={loading ? "Loading current covers…" : error ? "Couldn't load current covers." : "No current covers."}>
            {error ? <Btn small label="Retry" onPress={reload} /> : null}
          </Empty>} testID="current" />
      </View>
    </Page>
  );
}

const s = StyleSheet.create({
  top: { flexDirection: "row", gap: 14, alignItems: "stretch" },
  draftActions: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 },
  draftButton: { minHeight: 30, paddingHorizontal: 10, borderRadius: 7, borderColor: C.fog, backgroundColor: C.ink },
  draftLabel: { ...body(600), fontSize: 12, lineHeight: 16, color: C.white },
  entryPanel: { minWidth: 0, padding: 16, gap: 10, backgroundColor: C.slate, borderColor: C.fog },
  scanLayout: { flexDirection: "row", alignItems: "flex-start", gap: 15 },
  methodArea: { flex: 1, minWidth: 0 },
  scanTitle: { ...body(700), fontSize: 20, lineHeight: 25, color: C.white },
  stageTitle: { ...body(700), fontSize: 16, lineHeight: 21, color: C.white },
  scanCaption: { ...body(400), fontSize: 14, lineHeight: 19, color: C.paper },
  methods: { flexDirection: "row", gap: 8, marginTop: 12 },
  method: { flex: 1, minWidth: 0, minHeight: 88, justifyContent: "center", alignItems: "center", gap: 6, padding: 5,
    borderRadius: radius.nav, borderWidth: 1, borderColor: C.fog, backgroundColor: C.ink },
  methodHover: { backgroundColor: C.mist, borderColor: C.paper },
  methodOn: { backgroundColor: `${C.green}33`, borderColor: C.green, borderWidth: 2 },
  methodLabel: { ...body(600), fontSize: 13, lineHeight: 16, maxWidth: "100%", color: C.white, textAlign: "center" },
  recommendedLabel: { ...body(500), fontSize: 11, lineHeight: 14, color: C.green },
  check: { position: "absolute", top: 4, right: 4, width: 17, height: 17, borderRadius: 9, alignItems: "center", justifyContent: "center", backgroundColor: C.green },
  stage: { width: "31%", minWidth: 148, alignSelf: "stretch", borderLeftWidth: 1, borderColor: C.fog, paddingLeft: 15 },
  gsIn: { gap: 6, alignItems: "flex-start" },
  gsBtn: { marginTop: 8 },
  scanButton: { minHeight: 36, borderRadius: 7, marginTop: 3, paddingHorizontal: 9 },
  continueDisabled: { opacity: 1, backgroundColor: C.mist, borderColor: C.fog },
  disabledText: { color: C.paper },
  manualFields: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  regField: { flex: 1 },
  vinField: { flex: 1.2 },
  manualLabel: { ...body(600), color: C.paper },
  manualInput: { backgroundColor: C.white, color: C.void, minHeight: 38, borderRadius: 7, paddingHorizontal: 10, fontSize: 14 },
  drop: { minHeight: 122, alignSelf: "stretch", justifyContent: "center", gap: 6, paddingVertical: 12, paddingHorizontal: 16, borderWidth: 1,
    borderStyle: "dashed", borderRadius: 14 },
  recent: { gap: 8 },
  car: { flexDirection: "row", alignItems: "center", gap: 10 },
  thumb: { width: 54, height: 36, borderRadius: 6, overflow: "hidden", backgroundColor: C.slate },
});
