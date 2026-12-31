/**
 * A shared car's valuation details (#1092, owner 15 Dec 2026): the public, read-only page a shared link opens
 * (app/share.tsx). No sign-in. It shows what a covering dealer sees, without ownership details, covers, offers
 * or the plate (the server's allowlist, core/cover_view.for_share), and the dealer who shared it, to call or WhatsApp.
 * Give cover needs a registered dealer: signed in it opens the car's Give cover page; signed out it asks to sign in
 *  (then lands on that page, navigation/returnTo) or sign up. On the web the page discourages saving (deterrents, not a lock): a
 * watermark naming the sharer, hidden while the tab is not in front, no print, copy or context menu.
 * Wording: "valuation details", never the Trust Report.
 */
import { useIsFocused, useRouter } from "expo-router";
import BookOpen from "lucide-react-native/icons/book-open";
import Gauge from "lucide-react-native/icons/gauge";
import MapPin from "lucide-react-native/icons/map-pin";
import Wrench from "lucide-react-native/icons/wrench";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Linking, Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { buildAssetUrl } from "@/src/api";
import { useAuth } from "@/src/context/AuthContext";
import { sharedName } from "./invitation";
import { sastLocaleString } from "@/src/utils/sast";
import { body, heading, TYPE } from "../fonts";
import { km, reconRand } from "../format";
import { NavIcon } from "../NavIcon";
import { PoliceVin } from "../PoliceVin";
import { Sheet } from "../Sheet";
import { PublicBar } from "../support/PublicBar";
import { C, HOME, LAYOUT, useDesk, vehicleColors as V } from "../tokens";
import { Btn, Panel } from "../ui";
import { SharedGallery } from "./SharedGallery";
import { IntroVideo } from "./IntroVideo";
import { conditionLabel, serviceLabel } from "../vehicle/model";
import { fuelOf, transOf } from "../give/filters";
import { reconTotal } from "../give/view";
import { ConditionService, FoldDetails, Identity, MileageIndicator, Recalls, Recon, Reports, TuValues } from "../give/DetailSections";

type By = { name?: string; company?: string; phone?: string };
type Shared = { car: any; shared_by: By; expires_at: string; shared_at: string };

const when = (v: string) => sastLocaleString(v, "en-ZA", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

/** "5h 12m" until the link ends. */
export function leftOf(iso: string, now = Date.now()): string {
  const ms = Math.max(0, Date.parse(iso) - now);
  const h = Math.floor(ms / 3_600_000), m = Math.floor((ms % 3_600_000) / 60_000);
  return h ? `${h}h ${m}m` : `${m}m`;
}

/** A South African number for wa.me: 0821234567 → 27821234567. */
export const waNumber = (phone: string) => phone.replace(/\D/g, "").replace(/^0/, "27");

/** How often the open page asks whether its link still works (a tiny status read, never the car). */
export const RECHECK_MS = 60_000;

/** The longest a read of the link may take before it counts as failed. */
export const ASK_TIMEOUT_MS = 10_000;

/** A read of the link: its answer, "gone" (410: ended for good), or "failed" (anything else, or too slow: try again). */
async function ask<T>(path: string): Promise<T | "gone" | "failed"> {
  const ctl = new AbortController();
  const slow = setTimeout(() => ctl.abort(), ASK_TIMEOUT_MS);
  try {
    const r = await fetch(buildAssetUrl(path), { signal: ctl.signal });
    if (r.status === 410) return "gone";
    return r.ok ? ((await r.json()) as T) : "failed";
  } catch {
    return "failed";
  } finally {
    clearTimeout(slow);
  }
}

type State = "loading" | "ok" | "checking" | "gone" | "failed";

/**
 * The page's data while it is open: the car once, then a check that the link still works every RECHECK_MS while the
 * page is visible, and at once (details covered until it passes) when the page comes back into view. It fails closed:
 * an ended link (sold, withdrawn, out of the feed, expired) shows the expired page for good; a check that can't be
 * answered (offline, slow, server error) clears the car and offers Try again, which shows it again only after a full
 * read succeeds. The link's end wins over everything, a pending retry included. Owned by one token (the caller keys it).
 */
export function useShared(token: string) {
  const [data, setData] = useState<Shared | null>(null);
  const [state, setState] = useState<State>(token ? "loading" : "gone");
  const [end, setEnd] = useState<string | null>(null); // kept after a failed check, so the end still fires
  const [now, setNow] = useState(Date.now);
  const [attempt, setAttempt] = useState(0);
  const over = useRef(!token); // ended for good: no later answer brings the car back
  const busy = useRef(false); // one check at a time
  const q = `token=${encodeURIComponent(token)}`;
  const gone = useCallback(() => { over.current = true; setData(null); setState("gone"); }, []);
  const fail = useCallback(() => { if (!over.current) { setData(null); setState("failed"); } }, []);

  useEffect(() => { // full read: first load and Try again
    if (!token) return;
    let live = true;
    ask<Shared>(`/api/share?${q}`).then((d) => {
      if (!live || over.current) return;
      if (d === "gone") gone();
      else if (d === "failed") fail();
      else { setData(d); setEnd(d.expires_at); setState("ok"); }
    });
    return () => { live = false; };
  }, [token, q, attempt, gone, fail]);

  useEffect(() => { // the link's end
    if (!end) return;
    const t = setTimeout(gone, Math.max(0, Date.parse(end) - Date.now()));
    return () => clearTimeout(t);
  }, [end, gone]);

  const shown = state === "ok" || state === "checking";
  useEffect(() => { // re-checks while the car is shown
    if (!shown) return;
    let live = true;
    const check = (cover: boolean) => {
      setNow(Date.now());
      if (typeof document !== "undefined" && document.hidden) return;
      if (cover) setState("checking"); // before the busy return: a check already on its way settles the cover
      if (busy.current) return;
      busy.current = true;
      ask<{ expires_at: string }>(`/api/share/status?${q}`).then((r) => {
        busy.current = false;
        if (!live || over.current) return;
        if (r === "gone") gone();
        else if (r === "failed") fail();
        else setState("ok");
      });
    };
    const every = setInterval(() => check(false), RECHECK_MS);
    const web = Platform.OS === "web" && typeof document !== "undefined";
    const onShow = () => { if (!document.hidden) check(true); };
    const onFocus = () => check(true);
    if (web) { document.addEventListener("visibilitychange", onShow); window.addEventListener("focus", onFocus); }
    return () => {
      live = false; clearInterval(every);
      if (web) { document.removeEventListener("visibilitychange", onShow); window.removeEventListener("focus", onFocus); }
    };
  }, [shown, q, gone, fail]);

  return { data, state, now, retry: () => { if (!over.current) { setState("loading"); setAttempt((n) => n + 1); } } };
}

export function SharedValuation({ token }: { token: string }) {
  const x = useShared(token);
  const focused = useIsFocused();
  useGuard(x.data, focused); // off while another page (sign-in) is on top of this one
  if (x.state === "gone") return <Expired />;
  if (x.state === "failed") {
    return (
      <View style={s.page}>
        <PublicBar signedOut back={false} />
        <Panel style={{ margin: LAYOUT.gutter, maxWidth: 520 }} testID="share-failed">
          <View style={{ gap: 12 }}>
            <Text style={s.sand}>The valuation details couldn&apos;t load. Check your connection and try again.</Text>
            <Btn label="Try again" kind="primary" block onPress={x.retry} testID="share-retry" />
          </View>
        </Panel>
      </View>
    );
  }
  if (!x.data) return <View style={s.page}><PublicBar signedOut back={false} /><Text style={[s.sand, { padding: LAYOUT.gutter }]}>Loading the valuation details…</Text></View>;
  const checking = x.state === "checking";
  // While checking, the details are taken out of the page (display none: unseen, unreachable by keyboard or screen
  // reader), not covered; they stay mounted so an open sheet or photo position survives the check.
  return (
    <View style={s.page}>
      {checking ? (
        <View style={s.veil} testID="share-checking">
          <Text style={s.sand}>Checking the link is still live…</Text>
        </View>
      ) : null}
      <View style={[s.page, checking && s.gone]} aria-hidden={checking} testID="share-details">
        <Valuation data={x.data} now={x.now} active={focused && !checking} />
      </View>
    </View>
  );
}

function Expired() {
  const router = useRouter();
  return (
    <View style={s.page}>
      <PublicBar signedOut back={false} />
      <Panel style={{ margin: LAYOUT.gutter, maxWidth: 520 }} testID="share-expired">
        <View style={{ gap: 12 }}>
          <Text accessibilityRole="header" style={[TYPE.displayMd, { color: C.white }]}>This link has expired</Text>
          <Text style={s.sand}>Shared links last 24 hours, or until the car closes for covers.</Text>
          <Text style={s.sand}>TradeApp dealers see new cars every day, read their valuation details and give cover from their phone.</Text>
          <Btn label="Sign in" kind="primary" block onPress={() => router.push("/(auth)/login")} />
          <Btn label="Request access" block onPress={() => router.push("/(auth)/register")} />
        </View>
      </Panel>
    </View>
  );
}

function Summary({ car, desk }: { car: Shared["car"]; desk: boolean }) {
  const service = serviceLabel(car);
  const items = [
    ["Condition", conditionLabel(car)],
    ["Service history", service?.startsWith("Full,") ? "Full" : service],
    ["Est. recon", car.reconditioning_total_zar != null || car.reconditioning_items?.length ? reconRand(reconTotal(car)) : null],
  ];
  return (
    <View style={[s.card, s.summary, desk && { paddingVertical: 20 }]} testID="share-summary">
      {items.map(([label, value], i) => (
        <View key={label} style={[s.stat, i > 0 && s.rule, desk && { paddingHorizontal: 22 }]}>
          <View style={[s.row, { gap: 5 }]}>
            {desk && (i === 0 ? <NavIcon name="check" color={V.badge.green} size={17} /> :
              i === 1 ? <BookOpen size={16} color={C.sand} /> : <Wrench size={16} color={C.sand} />)}
            <Text style={[s.muted, { flexShrink: 1 }, desk && { fontSize: 14 }]}>{label}</Text>
          </View>
          <Text style={[s.value, desk && { fontSize: 26, lineHeight: 33 }, i === 0 && !!value && { color: V.badge.green }]}>{value || "—"}</Text>
        </View>
      ))}
    </View>
  );
}

function Dealer({ by, desk }: { by: By; desk: boolean }) {
  const initials = (by.name || by.company || "?").trim().split(/\s+/).map(w => w[0]).join("").slice(0, 2).toUpperCase();
  const number = by.phone && waNumber(by.phone);
  return (
    <View style={[s.dealer, desk && s.dealerDesk]} testID="share-by">
      <View style={[s.row, !desk && { flex: 1 }]}>
        <View style={s.round}><Text style={[body(600), { color: V.badge.green }]}>{initials}</Text></View>
        <View style={{ flex: 1 }}>
          <Text style={[s.muted, !desk && { fontSize: 11, lineHeight: 14 }]}>Shared by</Text>
          <Text style={[s.name, desk && { fontSize: 18 }]}>{by.name || "A TradeApp dealer"}</Text>
          {by.company ? <Text style={s.muted}>{by.company}</Text> : null}
        </View>
      </View>
      {number ? <View style={s.row}>
        <Btn small kind="graphite" style={[s.contact, desk && s.contactDesk]} label={desk ? "Call" : null} icon="phone"
          accessibilityLabel="Call the dealer" onPress={() => Linking.openURL(`tel:${by.phone}`)} testID="share-call" />
        <Btn small kind="graphite" style={[s.contact, desk && s.contactDesk]} label={desk ? "WhatsApp" : null} icon="chat"
          iconColor={C.whatsapp} accessibilityLabel="WhatsApp the dealer" onPress={() => Linking.openURL(`https://wa.me/${number}`)} testID="share-wa" />
      </View> : null}
    </View>
  );
}

function Valuation({ data, now, active }: { data: Shared; now: number; active: boolean }) {
  const desk = useDesk();
  const { width } = useWindowDimensions();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  const [gate, setGate] = useState(false);
  const { car, shared_by: by } = data;
  const { title, trim } = sharedName(car);
  const left = leftOf(data.expires_at, now);
  const cover = () => router.push(`/cover/${car.id}` as never);
  const give = () => (user ? cover() : setGate(true));
  const register = () => router.push("/(auth)/register");
  const first = by.name?.trim().split(/\s+/)[0] || "the dealer";
  const wide = width >= 1120;
  const specs = desk ? [fuelOf(car), transOf(car)].filter(Boolean).join("   ·   ") : "";
  const expiry = (
    <View style={{ alignItems: desk ? "flex-end" : "flex-start", gap: 3 }} testID="share-expiry">
      <View style={s.row}>
        <NavIcon name="clock" size={desk ? 18 : 15} color={C.sand} />
        <Text style={[s.name, !desk && { fontSize: width < 350 ? 12 : 13 }]}>{desk ? `Link expires in ${left}` : `Expires in ${left}`}</Text>
      </View>
      <Text style={[s.muted, !desk && { fontSize: width < 350 ? 10 : 11 }]}>{when(data.expires_at)} SAST</Text>
    </View>
  );
  const button = <Btn kind="success" block testID="share-give-cover" onPress={give} accessibilityLabel="Give cover"
    style={[s.give, !desk && { width: "45%" }]} label={<>
      <Text style={[body(700), { fontSize: 16, color: C.ink }]}>Give cover</Text>
      <NavIcon name="proceed" size={19} color={C.ink} />
    </>} />;
  const contact = <Dealer by={by} desk={desk} />;
  const video = active ? <IntroVideo desk={desk} /> : null;
  const privacy = (
    <View style={s.notice}>
      <NavIcon name="lock" color={C.sand} size={16} />
      <Text style={[s.muted, { flex: 1 }]}>Please don’t forward, save, print or screenshot this page. Owner details are hidden.</Text>
    </View>
  );

  return (
    <View style={s.page}>
      <PublicBar signedOut back={false} right={<>
        <View style={[s.row, { gap: 5 }]}>
          {width >= 350 ? <NavIcon name="lock" size={15} color={C.green} /> : null}<Text style={s.muted}>Read-only</Text>
        </View>
        {!user ? <Btn small kind="graphite" label="Sign in" testID="pubbar-signin" style={[s.signin, width < 350 && { paddingHorizontal: 7 }]}
          onPress={() => router.push("/(auth)/login")} /> : null}
      </>} />
      <ScrollView contentContainerStyle={{ paddingHorizontal: desk ? LAYOUT.gutterDesk : LAYOUT.gutter,
        paddingTop: desk ? 24 : 14, paddingBottom: 30, gap: desk ? 20 : 14 }}>
        <View style={s.row}>
          <View style={{ flex: 1, gap: 6 }}>
            <View style={[s.row, !desk && { justifyContent: "space-between" }]}>
              <Text style={s.eyebrow}>Valuation details</Text>
              {car.reference ? <Text style={[s.muted, { flexShrink: 1 }]}>REF {car.reference}</Text> : null}
            </View>
            <View style={[s.titles, wide && s.wideTitles]}>
              <Text accessibilityRole="header" style={[s.title, desk && { fontSize: 44, lineHeight: 54 },
                !desk && width < 410 && { fontSize: Math.floor(width * 0.073), lineHeight: 33 }]}>{title || "Vehicle"}</Text>
              {trim ? <Text style={[s.trim, wide && s.trimDesk]}>{trim}</Text> : null}
            </View>
            {car.mileage != null || car.dealership_province || specs ? (
              <View style={[s.row, { flexWrap: "wrap", gap: 14 }]}>
                {car.mileage != null ? <View style={s.row}><Gauge size={16} color={C.sand} /><Text style={s.meta}>{km(car.mileage)}</Text></View> : null}
                {car.dealership_province ? <View style={s.row}><MapPin size={16} color={C.sand} /><Text style={s.meta}>{car.dealership_province}</Text></View> : null}
                {specs ? <Text style={s.meta}>{specs}</Text> : null}
              </View>
            ) : null}
          </View>
          {desk ? expiry : null}
        </View>
        <View style={[s.cols, desk && { flexDirection: "row", alignItems: "flex-start" }]}>
          <View style={{ flex: desk ? 1 : undefined, minWidth: 0, gap: desk ? 16 : 12 }}>
            <SharedGallery photos={car.photos} desk={desk} active={active} />
            {!desk ? <><View style={[s.card, { padding: 11 }]}>{contact}</View>{video}</> : null}
            <Summary car={car} desk={desk} />
            <FoldDetails.Provider value>
              <PoliceVin vin={car.vin} style={[s.card, { padding: 14 }]} />
              <Identity sub={car} columns={desk ? 3 : 2} plate={false} />
              <MileageIndicator sub={car} />
              <ConditionService sub={car} />
              <Recon sub={car} />
              <TuValues sub={car} />
              <Recalls sub={car} />
              <Reports reports={car.report_orders || []} />
            </FoldDetails.Provider>
            {!desk ? privacy : null}
          </View>
          {desk ? <View style={{ width: Math.min(420, Math.max(324, width * 0.3)), gap: 15 }}>
            <View style={[s.card, { padding: 20, gap: 18 }]}>
              {contact}
              <View style={s.pitch} testID="share-give">
                <Text accessibilityRole="header" style={s.prompt}>Would you stock this car?</Text>
                <Text style={s.meta}>Give {first} your price. They’ll see your cover and can call you directly to discuss the deal.</Text>
                {button}
                {!user ? <Pressable accessibilityRole="link" onPress={register} style={s.register}>
                  <Text style={s.muted}>New to TradeApp? <Text style={{ color: V.badge.green }}>Request dealer access</Text></Text>
                </Pressable> : null}
              </View>
            </View>
            {video}
            {privacy}
          </View> : null}
        </View>
        <View style={s.foot}>
          <Text style={s.sandSm}>TradeApp · Get cover. Give cover.</Text>
          <Text style={[s.sandSm, { textDecorationLine: "underline" }]} accessibilityRole="link" onPress={() => router.push("/privacy")}>Privacy policy</Text>
        </View>
      </ScrollView>
      {!desk ? <View style={[s.bar, { paddingBottom: 10 + insets.bottom }]} testID="share-bar">
        <View style={{ flex: 1 }}>{expiry}</View>{button}
      </View> : null}
      {active && gate ? (
        <Sheet open onClose={() => setGate(false)} title="Give cover on this car" testID="share-gate"
          actions={<Btn label="Not now" block onPress={() => setGate(false)} />}>
          <View style={{ gap: 10 }}>
            <Text style={s.sand}>Only registered TradeApp dealers can give cover. Sign in to go straight to this car and enter your price.</Text>
            <Btn label="Sign in" kind="success" block onPress={() => { setGate(false); cover(); }} testID="share-gate-signin" />
            <Btn label="Request dealer access" block onPress={() => { setGate(false); register(); }} testID="share-gate-signup" />
            <Text style={s.sandSm}>Our team will help set up your dealership.</Text>
          </View>
        </Sheet>
      ) : null}
    </View>
  );
}

/**
 * On the web, make the page hard to save (the owner's "screenshots restricted"): a watermark naming who shared it and
 * when, the page hidden while its tab is not in front, Print Screen, print and save keys blocked, no copy, selection or
 * context menu, and printing shows a notice instead. ponytail: a deterrent, not a lock; a phone camera still works.
 */
function useGuard(data: Shared | null, focused: boolean) {
  useEffect(() => {
    if (Platform.OS !== "web" || !data || !focused || typeof document === "undefined") return;
    const by = data.shared_by || {};
    const text = `Shared by ${[by.name, by.company].filter(Boolean).join(" · ")} · ${when(data.shared_at)}`.replace(/[<&]/g, "");
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="520" height="220"><text x="0" y="120" transform="rotate(-24 260 110)" fill="white" fill-opacity=".09" font-family="sans-serif" font-size="15">${text}</text></svg>`;
    const style = document.createElement("style");
    style.textContent = `body{user-select:none;-webkit-user-select:none}
.shr-mark{position:fixed;inset:0;pointer-events:none;z-index:1050;background-image:url("data:image/svg+xml,${encodeURIComponent(svg)}")}
.shr-away{position:fixed;inset:0;z-index:1060;display:none;align-items:center;justify-content:center;flex-direction:column;gap:6px;background:#0b0f10;color:#fff;font:16px sans-serif;text-align:center;padding:24px}
body.shr-hidden .shr-away{display:flex}
.shr-noprint{display:none}
@media print{body>*{display:none!important}body>.shr-noprint{display:block!important;font:18px sans-serif;padding:40px}}`;
    const mark = Object.assign(document.createElement("div"), { className: "shr-mark" });
    const away = Object.assign(document.createElement("div"), { className: "shr-away" });
    away.innerHTML = "<b>Hidden while this page isn't in front</b><span>Come back to this tab to keep reading.</span>";
    const noprint = Object.assign(document.createElement("div"), { className: "shr-noprint", textContent: "These valuation details can't be printed." });
    document.head.appendChild(style);
    document.body.append(mark, away, noprint);
    const hide = (v: boolean) => document.body.classList.toggle("shr-hidden", v);
    const onBlur = () => hide(true), onFocus = () => hide(false), onVis = () => hide(document.hidden);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "PrintScreen" || ((e.ctrlKey || e.metaKey) && "ps".includes(e.key.toLowerCase()))) { e.preventDefault(); hide(true); }
    };
    const onKeyUp = (e: KeyboardEvent) => { if (e.key === "PrintScreen") navigator.clipboard?.writeText("").catch(() => undefined); };  // silent-ok: clearing the clipboard is a courtesy; a refusal changes nothing
    const stop = (e: Event) => e.preventDefault();
    addEventListener("blur", onBlur); addEventListener("focus", onFocus); addEventListener("keydown", onKey); addEventListener("keyup", onKeyUp);
    document.addEventListener("visibilitychange", onVis); document.addEventListener("contextmenu", stop); document.addEventListener("copy", stop);
    return () => {
      removeEventListener("blur", onBlur); removeEventListener("focus", onFocus); removeEventListener("keydown", onKey); removeEventListener("keyup", onKeyUp);
      document.removeEventListener("visibilitychange", onVis); document.removeEventListener("contextmenu", stop); document.removeEventListener("copy", stop);
      style.remove(); mark.remove(); away.remove(); noprint.remove(); hide(false);
    };
  }, [data, focused]);
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: C.void },
  veil: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  gone: { display: "none" },
  cols: { gap: 20 },
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  eyebrow: { ...body(700), fontSize: 11, lineHeight: 16, letterSpacing: 1.35, color: V.badge.green, textTransform: "uppercase" },
  titles: { gap: 5 },
  wideTitles: { flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", gap: 14 },
  title: { ...heading(700), textTransform: "none", color: C.white, fontSize: 29, lineHeight: 36, flexShrink: 1 },
  trim: { ...body(500), fontSize: 14, lineHeight: 19, color: HOME.muted, flexShrink: 1 },
  trimDesk: { ...heading(400), textTransform: "none", fontSize: 31, lineHeight: 38 },
  meta: { ...body(), color: HOME.muted, fontSize: 14, lineHeight: 21 },
  muted: { ...body(), fontSize: 12, lineHeight: 17, color: "#b5babe" },
  sand: { ...body(), fontSize: 15, lineHeight: 22, color: C.sand },
  sandSm: { ...body(), fontSize: 13, lineHeight: 19, color: C.sand },
  card: { backgroundColor: V.surface, borderRadius: 15, borderWidth: 1, borderColor: HOME.edge,
    ...(Platform.OS === "web" ? { backgroundImage: V.cardGradient } : {}) },
  dealer: { flexDirection: "row", alignItems: "center", gap: 8 },
  dealerDesk: { flexDirection: "column", alignItems: "stretch", gap: 16 },
  round: { width: 40, height: 40, borderRadius: 20, backgroundColor: "#293c36", borderWidth: 1, borderColor: "#547466",
    alignItems: "center", justifyContent: "center" },
  name: { ...body(600), color: C.white, fontSize: 16, lineHeight: 21 },
  contact: { width: 44, minHeight: 44, paddingHorizontal: 0, borderRadius: 22 },
  contactDesk: { width: "auto", flex: 1, borderRadius: 10 },
  signin: { minHeight: 34, borderRadius: 10, paddingHorizontal: 12 },
  pitch: { borderTopWidth: 1, borderColor: V.divider, paddingTop: 18, gap: 12 },
  prompt: { ...heading(600), textTransform: "none", fontSize: 26, lineHeight: 32, color: C.white },
  register: { alignItems: "center", paddingVertical: 5 },
  summary: { flexDirection: "row", paddingVertical: 13 },
  stat: { flex: 1, paddingHorizontal: 10, gap: 4 },
  rule: { borderLeftWidth: 1, borderColor: V.divider },
  value: { ...heading(600), textTransform: "none", color: C.white, fontSize: 20, lineHeight: 26 },
  notice: { flexDirection: "row", alignItems: "flex-start", gap: 8, padding: 4 },
  foot: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", gap: 10, paddingVertical: 10 },
  bar: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: LAYOUT.gutter, paddingTop: 10,
    backgroundColor: C.slate, borderTopWidth: 1, borderTopColor: HOME.light },
  give: { minHeight: 46, paddingHorizontal: 6, borderRadius: 10, gap: 7 },
});
