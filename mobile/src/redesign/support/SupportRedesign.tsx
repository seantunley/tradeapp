/**
 * Support: the help centre (HelpCentre, #823) in the Help dialog and at /support. Its Contact support page holds
 * Talk to us (WhatsApp, call, email) and Send feedback (signed-in dealers, emailed to support). Signed-out visitors can also open Why TradeAPP. Public: App Store reviewers open it signed out.
 */
import React, { useCallback, useRef, useState, useSyncExternalStore } from "react";
import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";

import { apiFetch } from "@/src/api";
import { useAuth } from "@/src/context/AuthContext";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";
import { FontGate, TextLink, useWide } from "../auth/parts";
import type { VehicleSupport } from "../dealerDialogContext";
import { body, TYPE } from "../fonts";
import { NavIcon, type IconName } from "../NavIcon";
import { ScrollRegion } from "../ScrollRegion";
import { DESK_TITLE } from "../Page";
import { C, LAYOUT, radius } from "../tokens";
import { Btn, Callout, Field, Toggle } from "../ui";
import { CONTACT } from "./content";
import { HelpCentre } from "./HelpCentre";
import { SupportShell } from "./SupportShell";

const FEEDBACK_LIMIT = 2000;

function useFeedback() {
  const [text, setText] = useState("");
  const [sent, setSent] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false); // single-flight: a second press before the first render can't send twice (#242)
  const send = async (vehicle?: VehicleSupport) => {
    const message = text.trim();
    if (inFlight.current || message.length < 3) return;
    inFlight.current = true;
    setSending(true);
    setError(null);
    try {
      await apiFetch("/api/support/feedback", { method: "POST", body: JSON.stringify({ message,
        page: vehicle?.screen ?? "/support", ...(vehicle ? { vehicle_reference: vehicle.reference } : {}) }) });
      setSent(message);
      setText("");
    } catch (e: unknown) {
      setError(e instanceof Error && e.message ? e.message : "Couldn't send. Please try again.");
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };
  return { text, setText: (v: string) => { setText(v); setError(null); }, sending, error, sent, again: () => setSent(null), send };
}

function ContactRow({ title, detail, icon, onPress, testID }: {
  title: string; detail: string; icon: IconName; onPress: () => void; testID: string;
}) {
  return (
    <Pressable accessibilityRole="link" accessibilityLabel={`${title}: ${detail}`} onPress={onPress} testID={testID}
      style={({ hovered, pressed }) => [s.contact, (hovered || pressed) && s.hover]}>
      <View style={s.contactIcon} aria-hidden><NavIcon name={icon} size={16} color={C.paper} /></View>
      <View style={s.contactCopy}>
        <Text style={s.contactTitle}>{title}</Text>
        <Text style={s.small}>{detail}</Text>
      </View>
      <NavIcon name="chevron" size={15} color={C.sand} />
    </Pressable>
  );
}

function ContactSupport() {
  const [failed, setFailed] = useState(false);
  const contact = async (url: string) => {
    setFailed(false);
    try {
      await Linking.openURL(url);
    } catch {
      setFailed(true);
    }
  };
  return (
    <View style={s.card} testID="support-talk">
      <Text accessibilityRole="header" style={s.sectionTitle}>Talk to us</Text>
      <View style={s.hours}>
        <View aria-hidden><NavIcon name="clock" size={15} color={C.sand} /></View>
        <Text style={s.small}>{CONTACT.hours}</Text>
      </View>
      <Btn kind="graphite" block icon="chat" iconColor={C.whatsapp} label="WhatsApp support" testID="support-whatsapp"
        onPress={() => void contact(`https://wa.me/${CONTACT.whatsapp}`)} style={s.supportButton} />
      <View>
        <ContactRow title="Call support" detail={CONTACT.phone} icon="phone" testID="support-call"
          onPress={() => void contact(`tel:${CONTACT.phone.replace(/\s/g, "")}`)} />
        <ContactRow title="Email support" detail={CONTACT.email} icon="link" testID="support-email"
          onPress={() => void contact(`mailto:${CONTACT.email}`)} />
      </View>
      {failed ? <Text role="alert" style={s.errorText}>Couldn’t open that app. Use the number or email address above.</Text> : null}
    </View>
  );
}

function Feedback({ vehicle }: { vehicle?: VehicleSupport }) {
  const fb = useFeedback();
  const [includeVehicle, setIncludeVehicle] = useState(false);
  return (
    <View style={s.card} testID="support-feedback">
      <Text accessibilityRole="header" style={s.sectionTitle}>Send feedback</Text>
      {fb.sent ? (
        <>
          <Callout tone="ok" lead="Thanks, we've got it.">{`“${fb.sent}”`}</Callout>
          <TextLink label="Send more" onPress={() => { setIncludeVehicle(false); fb.again(); }} testID="feedback-again" />
        </>
      ) : (
        <>
          {vehicle ? <View style={{ gap: 6, alignItems: "flex-start" }}>
            <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
              <Toggle label="Include vehicle reference" value={includeVehicle} onChange={setIncludeVehicle} disabled={fb.sending} testID="feedback-include-vehicle" />
              <Text style={s.small}>Include vehicle reference</Text>
            </View>
            <Text style={s.small}>{`${vehicle.reference} · ${vehicle.screen}`}</Text>
          </View> : <Text style={s.small}>Include the vehicle reference if your feedback is about a valuation.</Text>}
          <Field value={fb.text} onChangeText={fb.setText} placeholder="What can we improve?" accessibilityLabel="What can we improve?"
            multiline maxLength={FEEDBACK_LIMIT} editable={!fb.sending} style={s.feedbackField} testID="feedback-text" />
          {fb.error ? <Text role="alert" style={s.errorText}>{fb.error}</Text> : null}
          <View style={s.feedbackFooter}>
            <Text style={s.small} accessibilityLabel={`${fb.text.length} of ${FEEDBACK_LIMIT} characters`}>{`${fb.text.length} / ${FEEDBACK_LIMIT}`}</Text>
            <Btn small label={fb.sending ? "Sending…" : "Send"} onPress={() => void fb.send(includeVehicle ? vehicle : undefined)} disabled={fb.sending || fb.text.trim().length < 3}
              style={s.supportButton} testID="feedback-send" />
          </View>
        </>
      )}
    </View>
  );
}

export function SupportContent({ embedded = false, vehicle, initialTicket }: { embedded?: boolean; vehicle?: VehicleSupport; initialTicket?: string } = {}) {
  const router = useRouter();
  const wide = useWide() || embedded;
  const { user } = useAuth();
  const generation = useSyncExternalStore(subscribeAuthGeneration, authGeneration, authGeneration);
  const scroll = useRef<ScrollView>(null);
  const toTop = useCallback(() => scroll.current?.scrollTo({ y: 0, animated: false }), []);
  const contact = (
    <View style={s.contactPage}>
      <View style={[s.columns, wide && s.columnsWide]}>
        <View style={wide && s.half}><ContactSupport /></View>
        {user?.role === "dealer" ? <View style={wide && s.half}><Feedback key={vehicle?.reference ?? "support"} vehicle={vehicle} /></View> : null}
      </View>
      {!user ? <View style={s.links}>
        <TextLink label="Why TradeApp" onPress={() => router.push("/why")} />
      </View> : null}
    </View>
  );
  const body = <HelpCentre key={[user?.id, generation, initialTicket].join("/")} wide={wide} contact={contact}
    tickets={!user ? "public" : user.role === "dealer" ? "dealer" : undefined}
    initialTicket={user?.role === "dealer" ? initialTicket : undefined} hours={CONTACT.hours} about={vehicle?.reference}
    toTop={toTop} />;
  if (embedded) return body;
  return (
    <SupportShell>
      <ScrollRegion ref={scroll} contentContainerStyle={[s.page, wide && s.pageWide]} keyboardShouldPersistTaps="handled">
        {wide ? <Text accessibilityRole="header" style={[DESK_TITLE, s.pageTitle]}>Help centre</Text> : null}
        {body}
      </ScrollRegion>
    </SupportShell>
  );
}

export function SupportRedesign({ initialTicket }: { initialTicket?: string } = {}) {
  return <FontGate><SupportContent initialTicket={initialTicket} /></FontGate>;
}

const s = StyleSheet.create({
  page: { paddingHorizontal: 16, paddingTop: 14, paddingBottom: 32, gap: 20 },
  pageWide: { paddingTop: LAYOUT.pageTop, paddingHorizontal: LAYOUT.gutterDesk, paddingBottom: 40 },
  pageTitle: { color: C.white },
  contactPage: { gap: 14 },
  columns: { gap: 12 },
  columnsWide: { flexDirection: "row", alignItems: "flex-start" },
  half: { flex: 1, minWidth: 0 },
  sectionTitle: { ...body(700), color: C.white, fontSize: 18, lineHeight: 25 },
  hover: { backgroundColor: C.slate },
  card: { backgroundColor: C.head, borderWidth: 1, borderColor: C.mist, borderRadius: radius.block, padding: 14, gap: 9 },
  hours: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
  small: { ...TYPE.textSm, color: C.sand, fontSize: 13, lineHeight: 19 },
  supportButton: { borderRadius: radius.nav },
  contact: { flexDirection: "row", alignItems: "center", gap: 9, paddingHorizontal: 4, paddingVertical: 7, borderRadius: radius.nav },
  contactIcon: { width: 30, height: 30, alignItems: "center", justifyContent: "center", backgroundColor: C.slate, borderRadius: radius.nav },
  contactCopy: { flex: 1, minWidth: 0 },
  contactTitle: { ...body(600), color: C.white, fontSize: 14, lineHeight: 20 },
  errorText: { ...TYPE.textSm, color: C.red },
  feedbackField: { minHeight: 91, paddingTop: 10, textAlignVertical: "top" },
  feedbackFooter: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  links: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 16, paddingHorizontal: 5 },
});
