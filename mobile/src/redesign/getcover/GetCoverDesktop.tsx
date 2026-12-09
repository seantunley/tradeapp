/**
 * Get cover, desktop (app.js vScan `.gc-desk`): Read the disc four ways (this computer's camera, My phone by default,
 * a handheld scanner, a photo), Enter it yourself, and Current covers with the live feed column. No R50: billing is
 * removed (#209). The scan link, the lists and the hand-over to Submit are the ones the app already had.
 */
import { carName } from "@/src/utils/carName";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Image, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import * as ImagePicker from "expo-image-picker";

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
import { DTable, type Col } from "../Table";
import { C, useDesk } from "../tokens";
import { useNow } from "../useNow";
import { Btn, Chips, Field, Labelled, Panel, Tag, TextLink } from "../ui";
import { useScopedLoad } from "../useScopedLoad";
import { stageOf } from "../vehicle/model";
import { feedLeft, maskPhone, STATUS, vinCheck } from "./model";
import { fullUrl } from "./scanLinkUrl";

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
  const { data } = useScopedLoad(async (signal) => {
    const [mine, drafts] = await Promise.all([apiFetch("/api/submissions/my", { signal }), apiFetch("/api/drafts", { signal })]);
    return {
      cars: (Array.isArray(mine) ? mine : mine?.submissions ?? []).filter((s: any) => !s.retracted && ["await", "decide"].includes(stageOf(s))),
      drafts: (drafts?.drafts ?? []) as any[],
    };
  }, { watch: true }); // covers arriving show without a refresh (#332)
  return { cars: (data?.cars ?? []) as any[], drafts: data?.drafts ?? [] };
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
const MODES: [Mode, string, IconName][] = [["cam", "This computer's camera", "camera"], ["phone", "My phone", "phone"],
  ["wedge", "Handheld scanner", "barcode"], ["upload", "Upload a photo", "upload"]];
const draftTitle = (d: any) => d?.title || [d?.data?.year_registered, d?.data?.make, d?.data?.model].filter(Boolean).join(" ") || "your draft";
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
      <Text nativeID={labelFor} accessibilityRole="header" style={[heading(600), { fontSize: 18, lineHeight: 21, color: C.white }]}>{title}</Text>
      {text ? <Text style={[TYPE.textSm, { color: C.sand }]}>{text}</Text> : null}
    </>
  );
}

function GetCover() {
  const router = useRouter();
  const desk = useDesk();
  const now = useNow();
  const { user } = useAuth();
  const { link, send, sending } = useScanLink();
  const { cars, drafts } = useLists();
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
          <View style={{ alignSelf: "stretch", width: "100%", marginTop: 8 }}>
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
      <View style={s.phoneStage}>
        <NavIcon name="phone" size={24} color={C.green} />
        <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
        {link?.phase === "used" ? (
          <StageText title="Scan with your phone" text="This link was used. Send a new one to scan another car." />
        ) : link?.phase === "expired" ? (
          <StageText title="Scan with your phone" text="This link expired. Send a new one." />
        ) : link ? (
          link.sent ? (
            <StageText title="Waiting for the scan…"
              text={`Sent to ${link.to}. Open it on your phone and scan the disc; the details land here.${mins ? ` The link works for ${mins} minutes.` : ""}`} />
          ) : (
            <>
              <StageText title="Waiting for the scan…" text="No SMS was sent. Open this link on your phone, signed in:" />
              <Text selectable style={[TYPE.textSm, { color: C.white }]}>{fullUrl(link.url)}</Text>
            </>
          )
        ) : (
          <StageText title="Scan with your phone" text={`We'll text a scan link to ${phone}. The details land here as soon as the disc is read.`} />
        )}
        {link?.reconnecting ? <Text style={[TYPE.textSm, { color: C.sand }]}>Reconnecting…</Text> : null}
        </View>
        <View style={s.gsRow}>
          <Btn kind={link?.phase === "waiting" ? "ghost" : "primary"} small icon={link ? undefined : "link"} onPress={send} disabled={sending}
            label={link?.phase === "waiting" ? "Send a new link" : link ? "Send a new link" : "Send scan link"} testID="send-scan-link" />
        </View>
      </View>
    );
  })();

  const columns: Col<any>[] = [
    { key: "th", label: "", width: 72, render: (c) => (
      <View style={s.thumb}>{c.thumbnail || c.front_photo ? <Image source={{ uri: c.thumbnail || c.front_photo }} style={StyleSheet.absoluteFill} /> : null}</View>
    ) },
    { key: "car", label: "Car", flex: 2.2, render: (c) => (
      <View style={{ gap: 2 }}>
        <Text style={[body(700), { fontSize: 15, lineHeight: 19, color: C.white }]}>{carName(c.year_registered ?? c.year, c.make_name, c.model_name, c.derivative_name)}</Text>
        <Text style={[TYPE.textSm, { color: C.sand }]}>{[c.license_number, c.reference].filter(Boolean).join(" · ")}</Text>
      </View>
    ) },
    { key: "n", label: "Covers", flex: 0.7, align: "right", render: (c) => String(c.cover_count ?? 0) },
    { key: "hi", label: "Highest cover", flex: 1, align: "right", render: (c) => (
      c.cover_count ? <Text style={[heading(600), { fontSize: 18, lineHeight: 27, color: C.white }]}>{rand(c.highest_cover_zar)}</Text> : "—"
    ) },
    { key: "last", label: "Last cover", flex: 1, align: "right", render: (c) => (c.last_cover_at ? ago(c.last_cover_at, now) : "—") },
    { key: "feed", label: "Live feed", flex: 1, align: "right", render: (c) => feedLeft(c.feed_until, now) },
    { key: "st", label: "Status", flex: 1.1, align: "right", render: (c) => { const [l, tone] = STATUS[stageOf(c) as "await" | "decide"] ?? STATUS.await; return <Tag label={l} tone={tone} style={{ alignSelf: "flex-end" }} />; } },
    { key: "open", label: "", width: 70, align: "right", render: (c) => <Btn small label="Open" onPress={() => router.push(`/vehicle/${c.id}` as never)} testID={`current-open-${c.id}`} /> },
  ];

  return (
    <Page testID="get-cover">
      <PageHead title="Get cover" sub="Read the licence disc, or type the registration and VIN. The car is valued at its TransUnion trade value and dealers place covers without seeing each other's."
        right={drafts.length ? (
          <Text style={[TYPE.textSm, { color: C.sand }]}>
            {`${drafts.length} draft${drafts.length > 1 ? "s" : ""} saved · `}
            <Text onPress={() => router.push(`/submit?draft=${drafts[0].id}` as never)} accessibilityRole="link" testID="resume-draft"
              style={{ color: C.white, textDecorationLine: "underline" }}>{`Resume ${draftTitle(drafts[0])}`}</Text>
          </Text>
        ) : undefined} />
      <View style={[s.top, !desk && { flexDirection: "column" }]}>
        <Panel title="Read the disc" style={[s.scan, desk && { flex: 1.6 }]} testID="read-disc">
          <Text style={[TYPE.textSm, { color: C.sand, marginTop: -8 }]}>{"Pick how you'll read it. Everything on the disc fills in for you."}</Text>
          <View role="group" accessibilityLabel="How to read the disc">
            <Chips>
              {MODES.map(([k, l, i]) => <Pressable key={k} accessibilityRole="button" accessibilityState={{ selected: mode === k }} onPress={() => { setMode(k); deskRead.clear(); }} testID={`mode-${k}`} style={[s.scanTile, mode === k && { borderColor: C.green, backgroundColor: C.greenTint }]}>
                <NavIcon name={i} size={22} color={mode === k ? C.green : C.white} />
                <Text style={[TYPE.textSm, { color: C.white, textAlign: "center" }]}>{l}</Text>
                {mode === k ? <View style={s.scanCheck}><NavIcon name="check" size={12} color={C.void} /></View> : null}
                {k === "phone" ? <Text style={[TYPE.textXs, { color: C.sand }]}>Recommended</Text> : null}
              </Pressable>)}
            </Chips>
          </View>
          <View style={[s.stage, mode === "phone" && s.stagePhone]} testID={`stage-${mode}`}>
            {mode === "cam" ? <View style={s.vring} aria-hidden importantForAccessibility="no-hide-descendants"><View style={s.vringIn} /></View> : null}
            {stage}
          </View>
        </Panel>
        <Panel title="Enter it yourself" style={[desk && { flex: 1 }]} testID="enter-it">
          <Text style={[TYPE.textSm, { color: C.sand, marginTop: -8 }]}>Type them from the disc or the logbook.</Text>
          <Labelled label="Registration">
            <Field style={s.lightField} placeholderTextColor={C.fog} value={reg} onChangeText={setReg} placeholder="e.g. CA 482-913" autoCapitalize="characters" autoCorrect={false}
              onSubmitEditing={go} testID="enter-reg" />
          </Labelled>
          <Labelled label="VIN" hint={check.error ? undefined : check.hint || undefined} error={check.error ? check.hint || VIN_RULE : undefined}>
            <Field value={vinText} onChangeText={setVin} placeholder="17 characters" autoCapitalize="characters" autoCorrect={false}
              style={[s.lightField, { letterSpacing: 1 }]} placeholderTextColor={C.fog} onSubmitEditing={go} testID="enter-vin" />
          </Labelled>
          <Btn kind="primary" block label="Continue to vehicle details" onPress={go} disabled={!check.ok} style={{ marginTop: 2 }} testID="enter-continue" />
        </Panel>
      </View>
      <Panel title="Current covers" style={[s.recent, !desk && { minHeight: 0 }]} right={<TextLink label="All submissions" onPress={() => router.push("/submissions" as never)} style={{ color: C.green }} />}>
        <DTable compact label="Current covers" columns={columns} rows={cars} rowKey={(c) => c.id} onOpen={(c) => router.push(`/vehicle/${c.id}` as never)}
          empty={<Text style={[TYPE.textSm, { color: C.sand, padding: 22 }]}>No covers yet</Text>} testID="current" />
      </Panel>
    </Page>
  );
}

const s = StyleSheet.create({
  lightField: { backgroundColor: C.white, color: C.void, minHeight: 36, borderRadius: 7 },
  stagePhone: { minHeight: 76, marginBottom: 0, borderWidth: 1, borderColor: C.mist, backgroundColor: C.ink },
  phoneStage: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10, padding: 10 },
  scanCheck: { position: "absolute", right: 6, top: 6, borderRadius: 10, width: 18, height: 18, alignItems: "center", justifyContent: "center", backgroundColor: C.green },
  top: { flexDirection: "row", gap: 16, alignItems: "stretch" },
  scanTile: { flex: 1, minWidth: 90, minHeight: 86, padding: 10, gap: 8, alignItems: "center", justifyContent: "center", borderWidth: 1.5, borderColor: C.mist, borderRadius: 14 },
  scan: { minWidth: 0 },
  stage: { minHeight: 220, borderRadius: 14, overflow: "hidden", justifyContent: "center", backgroundColor: "#17191D", marginBottom: 10,
    ...(Platform.OS === "web" ? ({ backgroundImage: "radial-gradient(80% 90% at 50% 45%,#22262E 0%,#141518 70%)" } as object) : {}) },
  gsIn: { gap: 8, alignItems: "flex-start", paddingVertical: 24, paddingHorizontal: 24, maxWidth: 520, width: "100%" },
  gsBtn: { marginTop: 8 },
  gsRow: { flexDirection: "row", gap: 10, marginTop: 8, flexWrap: "wrap" },
  vring: { position: "absolute", right: 56, top: "50%", width: 200, height: 200, marginTop: -100, borderRadius: 100, borderWidth: 2, borderColor: C.white, opacity: 0.5 },
  vringIn: { position: "absolute", top: 8, left: 8, right: 8, bottom: 8, borderRadius: 100, borderWidth: 1, borderStyle: "dashed", borderColor: "rgba(255,255,255,0.35)" },
  drop: { flex: 1, minHeight: 220, alignSelf: "stretch", justifyContent: "center", gap: 8, paddingVertical: 28, paddingHorizontal: 32, borderWidth: 1.5,
    borderStyle: "dashed", borderRadius: 14 },
  recent: { height: 360, gap: 8, paddingHorizontal: 12, paddingTop: 10, paddingBottom: 10 },
  thumb: { width: 72, height: 48, borderRadius: 8, overflow: "hidden", backgroundColor: C.slate },
});
