/**
 * Share this car (#1092, owner 15 Dec 2026): the dealership that loaded a car sends another dealer a link to its
 * valuation details by WhatsApp or email, or copies it. The link opens a read-only page (app/share.tsx) that
 * lasts 24 hours, or until the car leaves the live feed. Wording: we share the "valuation details", never the
 * Trust Report. Sharing is free. The link is made once per opening of the sheet, on the first action.
 */
import * as Clipboard from "expo-clipboard";
import React, { useRef, useState } from "react";
import { Linking, Platform, StyleSheet, Text, View } from "react-native";

import { apiFetch } from "@/src/api";
import { useAuth } from "@/src/context/AuthContext";
import { carName } from "@/src/utils/carName";
import { feedUntil } from "../carStatus";
import { body, heading } from "../fonts";
import { km } from "../format";
import { NavIcon, type IconName } from "../NavIcon";
import { linkEnds, whatsAppInvite } from "../share/invitation";
import { Sheet } from "../Sheet";
import { C, useDesk } from "../tokens";
import { Btn, Callout } from "../ui";
import { ds } from "./desktopStyles";
import type { VehicleScreen } from "./useVehicleScreen";

type Link = { url: string; expires_at: string };

const nameOf = (sub: any) => carName(sub?.year_registered ?? sub?.year, sub?.make_name, sub?.model_name, sub?.derivative_name);

/** The car page's own "Open for covers" rule (VehicleDesktop): only such a car can be shared; the server checks again. */
export function liveInFeed(x: VehicleScreen, now: number): boolean {
  return !x.committed && !x.needsCheck && x.sub.can_place_cover !== false &&
    (x.sub.can_place_cover === true || x.sub.status === "priced") && (feedUntil(x.sub) ?? 0) > now;
}

/** The Share button and its sheet; the sharer's name goes into the message. */
export function ShareButton({ sub, compact = false, tall = false }: { sub: any; compact?: boolean; tall?: boolean }) {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const sharer = [user?.dealer_info?.first_name, user?.dealer_info?.last_name].filter(Boolean).join(" ");
  return <>
    <Btn label={compact ? "" : "Share"} kind="ghost" small icon="share"
      style={compact ? { width: 44, paddingHorizontal: 0, gap: 0 } : tall ? [ds.button, ds.tall] : undefined} textStyle={tall ? ds.buttonText : undefined} onPress={() => setOpen(true)}
      accessibilityLabel="Share this car" testID="share-open" />
    <ShareCar sub={sub} sharer={sharer} open={open} onClose={() => setOpen(false)} />
  </>;
}

export function shareMessage(sub: any, sharer: string, url: string, expiresAt?: string): { subject: string; text: string } {
  const name = nameOf(sub) || "a car";
  const who = sharer ? `${sharer} shared` : "Shared:";
  const ends = linkEnds(expiresAt);
  return {
    subject: `Valuation details: ${name}`,
    text: `${who} the valuation details of a ${name} with you on TradeApp. Read only; the link works ${ends ? `until ${ends}` : "for a limited time"}: ${url}`,
  };
}

const enc = encodeURIComponent;
const LABEL = { whatsapp: "WhatsApp", email: "Email", copy: "Copy link" };

/** Opens WhatsApp. A browser (an iPhone's) may refuse a tab opened after the wait for the link: false then (#1499). */
async function openChat(url: string): Promise<boolean> {
  if (Platform.OS !== "web") { await Linking.openURL(url); return true; }
  const tab = window.open(url, "_blank");
  if (tab) tab.opener = null;
  return !!tab;
}

export function ShareCar({ sub, sharer, open, onClose }: { sub: any; sharer: string; open: boolean; onClose: () => void }) {
  const desk = useDesk();
  const link = useRef<Link | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: "ok" | "amber"; text: string; url?: string } | null>(null);

  const get = async (): Promise<Link | null> => {
    if (link.current) return link.current;
    setBusy(true);
    try {
      link.current = await apiFetch(`/api/submissions/${sub.id}/share`, { method: "POST" });
      return link.current;
    } catch (e: any) {
      setNote({ tone: "amber", text: e?.message || "The link couldn't be made. Try again." });
      return null;
    } finally {
      setBusy(false);
    }
  };

  const act = async (how: "whatsapp" | "email" | "copy") => {
    const waited = !link.current;
    const got = await get();
    if (!got) return;
    let done = true;
    try {
      if (how === "whatsapp") {
        done = await openChat(`https://wa.me/?text=${enc(whatsAppInvite(sub, sharer, got.url, got.expires_at))}`);
      } else if (how === "email") {
        const m = shareMessage(sub, sharer, got.url, got.expires_at);
        await Linking.openURL(`mailto:?subject=${enc(m.subject)}&body=${enc(m.text)}`);
      } else {
        done = await Clipboard.setStringAsync(got.url);
      }
    } catch {
      done = false;
    }
    // The link is made now, so a second press runs straight from the tap, which every browser allows.
    if (!done) setNote({ tone: "amber", text: `The link is ready. Tap ${LABEL[how]} again, or copy it from here:`, url: got.url });
    else if (how === "copy") setNote({ tone: "ok", text: "Link copied." });
    // Nothing tells this page whether the browser let the email open.
    else setNote(how === "email" && waited && Platform.OS === "web" ? { tone: "ok", text: "If your email didn't open, tap Email again." } : null);
  };

  const close = () => { link.current = null; setNote(null); onClose(); };
  const item = (icon: IconName, text: string, off?: boolean) => (
    <View key={text} style={s.li}>
      <NavIcon name={icon} size={14} color={off ? C.sand : C.green} />
      <Text style={[s.liText, off && { color: C.sand }]}>{text}</Text>
    </View>
  );
  return (
    <Sheet open={open} onClose={close} title="Share this car" icon="share" testID="share-car"
      actions={<Btn label="Close" kind="ghost" block onPress={close} testID="share-close" />}>
      <Text style={s.lead}>Send a link to this car&apos;s valuation details. Any dealer can read it on their phone, with no app and no sign-in.</Text>
      <View style={s.car}>
        <Text style={s.carName}>{nameOf(sub)}</Text>
        <Text style={s.meta}>{[sub?.mileage != null ? km(sub.mileage) : null, sub?.reference].filter(Boolean).join(" · ")}</Text>
      </View>
      {/* Fixed rows, no wrapping: on Android a wrapping row with a gap and growing buttons ran past the sheet's edge and
          widened everything in it (#1106). Phone: WhatsApp on its own line, Email and Copy link sharing the next. */}
      <View style={desk ? s.row : s.stack}>
        <Btn label="WhatsApp" kind="primary" icon="chat" onPress={() => act("whatsapp")} disabled={busy} style={desk ? s.goBtn : undefined} testID="share-whatsapp" />
        <View style={[s.row, desk && { flex: 2 }]}>
          <Btn label="Email" kind="ghost" icon="mail" onPress={() => act("email")} disabled={busy} style={s.goBtn} testID="share-email" />
          <Btn label="Copy link" kind="ghost" icon="link" onPress={() => act("copy")} disabled={busy} style={s.goBtn} testID="share-copy" />
        </View>
      </View>
      {note ? <Callout tone={note.tone} style={{ marginTop: 12 }} testID="share-note">
        <Text style={s.meta}>{note.text}</Text>
        {note.url ? <Text selectable style={s.liText} testID="share-link">{note.url}</Text> : null}
      </Callout> : null}
      <View style={[s.cols, desk && { flexDirection: "row" }]}>
        <View style={[s.col, desk && s.colDesk]}>
          <Text style={s.h}>They can read</Text>
          {item("check", "The valuation details, as a web page")}
          {item("check", "Photos, condition, values, service and reports")}
          {item("check", "Your name and dealership, to call or WhatsApp you")}
        </View>
        <View style={[s.col, desk && s.colDesk]}>
          <Text style={s.h}>They can&apos;t</Text>
          {item("x", "Download or print it. Screenshots are discouraged", true)}
          {item("x", "See who owned the car", true)}
          {item("x", "See the covers, who gave them, or your offer", true)}
          {item("lock", "Give cover until they sign up", true)}
        </View>
      </View>
      <Text style={s.hint}>The link expires 24 hours after you make it, or sooner if the car closes for covers.</Text>
    </Sheet>
  );
}

const s = StyleSheet.create({
  lead: { ...body(400), fontSize: 16, lineHeight: 24, color: C.sand },
  car: { marginTop: 14, marginBottom: 14, padding: 12, borderRadius: 14, backgroundColor: C.slate, gap: 2 },
  carName: { ...heading(600), fontSize: 18, lineHeight: 22, color: C.white, textTransform: "uppercase" },
  meta: { ...body(400), fontSize: 14, lineHeight: 20, color: C.sand },
  stack: { gap: 8 },
  row: { flexDirection: "row", gap: 8 },
  goBtn: { flex: 1, flexBasis: 0, minWidth: 0, paddingHorizontal: 12 },
  cols: { gap: 14, marginTop: 18, marginBottom: 6 },
  col: { gap: 6 },
  colDesk: { flex: 1, flexBasis: 0, minWidth: 0 },
  h: { ...heading(600), fontSize: 16, lineHeight: 20, color: C.white, textTransform: "uppercase", marginBottom: 2 },
  li: { flexDirection: "row", gap: 8, alignItems: "flex-start" },
  liText: { ...body(400), fontSize: 14, lineHeight: 20, color: C.white, flexShrink: 1 },
  hint: { ...body(400), fontSize: 13, lineHeight: 19, color: C.sand, marginTop: 10 },
});
