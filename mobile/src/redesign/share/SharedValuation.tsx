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
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Linking, Platform, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { buildAssetUrl } from "@/src/api";
import { useAuth } from "@/src/context/AuthContext";
import { carName } from "@/src/utils/carName";
import { sastLocaleString } from "@/src/utils/sast";
import { body, TYPE } from "../fonts";
import { km } from "../format";
import { NavIcon } from "../NavIcon";
import { Sheet } from "../Sheet";
import { PublicBar } from "../support/PublicBar";
import { C, LAYOUT, useDesk } from "../tokens";
import { Btn, Panel } from "../ui";
import { Photos } from "../give/CarDetailView";
import { ConditionService, Identity, MileageIndicator, Recalls, Recon, Reports, TuValues } from "../give/DetailSections";

type By = { name?: string; company?: string; phone?: string };
type Shared = { car: any; shared_by: By; expires_at: string; shared_at: string };

const when = (v: string) => sastLocaleString(v, "en-ZA", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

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
  useGuard(x.data, useIsFocused()); // off while another page (sign-in) is on top of this one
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
        <Valuation data={x.data} now={x.now} />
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
          <Text style={s.sand}>Shared links last 24 hours, or until the car leaves the live feed.</Text>
          <Text style={s.sand}>TradeAPP dealers see new cars every day, read their valuation details and give cover from their phone.</Text>
          <Btn label="Sign in" kind="primary" block onPress={() => router.push("/(auth)/login")} />
          <Btn label="Request access" block onPress={() => router.push("/(auth)/register")} />
        </View>
      </Panel>
    </View>
  );
}

function Valuation({ data, now }: { data: Shared; now: number }) {
  const desk = useDesk();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  const [gate, setGate] = useState(false);
  const { car, shared_by: by } = data;
  const name = carName(car.year_registered ?? car.year, car.make_name, car.model_name, car.derivative_name);
  const left = leftOf(data.expires_at, now);
  const cover = () => router.push(`/cover/${car.id}` as never); // signed out, the root layout remembers it and asks to sign in
  const give = () => (user ? cover() : setGate(true));
  const pad = desk ? LAYOUT.gutterDesk : LAYOUT.gutter;

  const expiry = (
    <Panel testID="share-expiry">
      <View style={s.exp}>
        <NavIcon name="clock" size={16} color={C.sand} />
        <View style={{ flex: 1 }}>
          <Text style={[TYPE.textMd, { color: C.white, fontWeight: "600" }]}>{`Read-only · expires in ${left}`}</Text>
          <Text style={s.sandSm}>{`Until ${when(data.expires_at)} SAST. No downloads or printing, and please don't screenshot. Ownership details aren't shared.`}</Text>
        </View>
      </View>
    </Panel>
  );
  const initials = (by.name || "?").split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
  const sharedBy = (
    <Panel testID="share-by">
      <View style={s.by}>
        <View style={s.round}><Text style={[TYPE.textSm, { color: C.white, fontWeight: "600" }]}>{initials}</Text></View>
        <View style={{ flex: 1 }}>
          <Text style={s.sandSm}>Shared by</Text>
          <Text style={[TYPE.textMd, { color: C.white, fontWeight: "600" }]}>{by.name || "A TradeAPP dealer"}</Text>
          {by.company ? <Text style={s.sandSm}>{by.company}</Text> : null}
        </View>
      </View>
      {by.phone ? (
        <View style={{ gap: 8, marginTop: 12 }}>
          <Btn small block label="Call" icon="phone" onPress={() => Linking.openURL(`tel:${by.phone}`)} testID="share-call" />
          <Btn small block label="WhatsApp" icon="chat" onPress={() => Linking.openURL(`https://wa.me/${waNumber(by.phone!)}`)} testID="share-wa" />
        </View>
      ) : null}
    </Panel>
  );
  const first = (by.name || "The dealer").split(/\s+/)[0];
  const givePanel = (
    <Panel testID="share-give">
      <View style={{ gap: 12 }}>
        <Text accessibilityRole="header" style={[TYPE.displaySm, { color: C.white }]}>Give cover on this car</Text>
        <Text style={s.sand}>{`Put your price on it. ${first} sees your cover and your number, and can sell to you.`}</Text>
        <Btn label="Give cover" kind="primary" block onPress={give} testID="share-give-cover" />
        <Text style={s.hint}>For registered TradeAPP dealers. Not registered? Sign up and our team sets up your dealership.</Text>
      </View>
    </Panel>
  );

  return (
    <View style={s.page}>
      <PublicBar signedOut back={false} />
      <ScrollView contentContainerStyle={{ padding: pad, paddingBottom: desk ? 40 : 110, gap: 18 }}>
        <View style={[s.cols, desk && { flexDirection: "row", alignItems: "flex-start" }]}>
          <View style={{ flex: desk ? 1 : undefined, gap: 14 }}>
            {desk ? null : expiry}
            <View style={s.head}>
              <View style={{ flex: 1, minWidth: 220 }}>
                <Text style={s.eyebrow}>Valuation details</Text>
                <Text accessibilityRole="header" style={[TYPE.displayMd, { color: C.white }, desk && { fontSize: 44, lineHeight: 48 }]}>{name}</Text>
                <Text style={[s.sand, s.meta]}>{[car.year_registered ?? car.year, car.mileage != null ? km(car.mileage) : null, car.dealership_province].filter(Boolean).join(" · ")}</Text>
              </View>
              {car.reference ? (
                <View>
                  <Text style={s.sandSm}>Reference</Text>
                  <Text style={[TYPE.textLg, { color: C.white, fontWeight: "600" }]}>{car.reference}</Text>
                </View>
              ) : null}
            </View>
            <View style={s.gallery}><Photos sub={car} height={desk ? 520 : 260} /></View>
            <Identity sub={car} columns={desk ? 3 : 2} plate={false} />
            <MileageIndicator sub={car} />
            <ConditionService sub={car} />
            <Recon sub={car} />
            <TuValues sub={car} />
            <Recalls sub={car} />
            <Reports reports={car.report_orders || []} />
          </View>
          <View style={[{ gap: 14 }, desk && { width: 400 }]}>
            {desk ? expiry : null}
            {sharedBy}
            {givePanel}
          </View>
        </View>
        <View style={s.foot}>
          <Text style={s.sandSm}>TradeAPP · Get cover. Give cover.</Text>
          <Text style={[s.sandSm, { textDecorationLine: "underline" }]} accessibilityRole="link" onPress={() => router.push("/privacy")}>Privacy policy</Text>
        </View>
      </ScrollView>
      {desk ? null : (
        <View style={[s.bar, { paddingBottom: 10 + insets.bottom }]} testID="share-bar">
          <View style={{ flex: 1 }}>
            <Text numberOfLines={1} style={[TYPE.textMd, { color: C.white }]}>{name}</Text>
            <Text style={s.sandSm}>{`Link expires in ${left}`}</Text>
          </View>
          <Btn small kind="primary" label="Give cover" onPress={give} testID="share-bar-give" />
        </View>
      )}
      <Sheet open={gate} onClose={() => setGate(false)} title="Give cover on this car" testID="share-gate"
        actions={<Btn label="Not now" block onPress={() => setGate(false)} />}>
        <View style={{ gap: 10 }}>
          <Text style={s.sand}>Only registered TradeAPP dealers can give cover. Sign in and you go straight to this car, ready for your price.</Text>
          <Btn label="Sign in" kind="primary" block onPress={() => { setGate(false); cover(); }} testID="share-gate-signin" />
          <Btn label="Sign up" block onPress={() => { setGate(false); router.push("/(auth)/register"); }} testID="share-gate-signup" />
          <Text style={s.hint}>Not registered yet? Sign up and our team sets up your dealership.</Text>
        </View>
      </Sheet>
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
.shr-mark{position:fixed;inset:0;pointer-events:none;z-index:50;background-image:url("data:image/svg+xml,${encodeURIComponent(svg)}")}
.shr-away{position:fixed;inset:0;z-index:60;display:none;align-items:center;justify-content:center;flex-direction:column;gap:6px;background:#0b0f10;color:#fff;font:16px sans-serif;text-align:center;padding:24px}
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
    const onKeyUp = (e: KeyboardEvent) => { if (e.key === "PrintScreen") navigator.clipboard?.writeText("").catch(() => undefined); };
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
  cols: { gap: 18 },
  gallery: { borderRadius: 14, overflow: "hidden" },
  head: { flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start", justifyContent: "space-between", gap: 12 },
  eyebrow: { ...body(600), fontSize: 13, lineHeight: 18, letterSpacing: 1.2, color: C.green, textTransform: "uppercase" },
  meta: { marginTop: 6 },
  exp: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  sand: { ...body(400), fontSize: 15, lineHeight: 22, color: C.sand },
  sandSm: { ...body(400), fontSize: 13, lineHeight: 19, color: C.sand },
  hint: { ...body(400), fontSize: 13, lineHeight: 19, color: C.sand },
  by: { flexDirection: "row", alignItems: "center", gap: 12 },
  round: { width: 40, height: 40, borderRadius: 20, borderWidth: 1, borderColor: C.mist, alignItems: "center", justifyContent: "center" },
  foot: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", gap: 10, paddingTop: 8 },
  bar: { position: "absolute", left: 0, right: 0, bottom: 0, flexDirection: "row", alignItems: "center", gap: 12,
    paddingHorizontal: LAYOUT.gutter, paddingTop: 10, backgroundColor: C.slate, borderTopWidth: 1, borderTopColor: C.mist },
});
