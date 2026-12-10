/**
 * Support (app.js vSupport, desktop.css `.sup`): the questions with search on the left, Talk to us (WhatsApp, call,
 * email) and Send feedback (signed-in dealers, emailed to support) on the right, then Privacy policy and Why TradeAPP.
 * Public: App Store reviewers open it signed out.
 */
import React, { useRef, useState } from "react";
import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";

import { apiFetch } from "@/src/api";
import { useAuth } from "@/src/context/AuthContext";
import { FontGate, TextLink, useWide } from "../auth/parts";
import { heading, TYPE } from "../fonts";
import { NavIcon } from "../NavIcon";
import { C, LAYOUT, radius } from "../tokens";
import { Btn, Callout, Field, Panel } from "../ui";
import { CONTACT, FAQ, matchesFaq } from "./content";
import { SupportShell } from "./SupportShell";

function useFeedback() {
  const [text, setText] = useState("");
  const [sent, setSent] = useState<string | null>(null);
  const [state, setState] = useState<"idle" | "sending" | string>("idle");
  const inFlight = useRef(false); // single-flight: a second press before the first render can't send twice (#242)
  const send = async () => {
    if (inFlight.current || text.trim().length < 3) return;
    inFlight.current = true;
    setState("sending");
    try {
      await apiFetch("/api/support/feedback", { method: "POST", body: JSON.stringify({ message: text.trim(), page: "/support" }) });
      setSent(text.trim()); setText(""); setState("idle");
    } catch (e: any) {
      setState(e?.message || "Couldn't send. Please try again.");
    } finally {
      inFlight.current = false;
    }
  };
  return { text, setText: (v: string) => { setText(v); setState("idle"); }, state, sent, again: () => setSent(null), send };
}

/** `.acc`: a question that opens its answer; the + turns to × when open. */
function Question({ q, a, open, onPress, wide, i }: { q: string; a: string; open: boolean; onPress: () => void; wide: boolean; i: number }) {
  return (
    <View style={s.acc}>
      <Pressable onPress={onPress} accessibilityRole="button" accessibilityState={{ expanded: open }} aria-expanded={open} testID={`faq-${i}`}
        style={[s.accHead, { paddingVertical: wide ? 14 : 18 }]}>
        <Text style={[heading(600), { flex: 1, fontSize: wide ? 16 : 24, lineHeight: wide ? 20 : 26, color: C.white }]}>{q}</Text>
        <NavIcon name={open ? "x" : "plus"} size={22} color={C.white} />
      </Pressable>
      {open ? <Text style={[TYPE.textMd, s.answer]}>{a}</Text> : null}
    </View>
  );
}

export function SupportContent({ embedded = false, onNavigate }: { embedded?: boolean; onNavigate?: () => void } = {}) {
  const router = useRouter();
  const wide = useWide() || embedded;
  const { user } = useAuth();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<number | null>(0);
  const fb = useFeedback();
  const shown = FAQ.map((item, i) => [item, i] as const).filter(([item]) => matchesFaq(q, item));
  const faq = (
    <View style={wide ? { flex: 1.5, minWidth: 0 } : null}>
      {embedded ? null : <Text accessibilityRole="header" style={[TYPE.displayMd, { color: C.white }]}>{wide ? "Help & support" : "Support"}</Text>}
      <Field value={q} onChangeText={setQ} placeholder="Search help" accessibilityLabel="Search help" style={{ marginVertical: 14 }} testID="faq-search" />
      <View style={wide ? s.faqBlock : null}>
        {shown.length ? shown.map(([[question, answer], i], n) => (
          <View key={question} style={n === 0 && !wide ? { borderTopWidth: 1, borderTopColor: C.mist } : null}>
            <Question q={question} a={answer} i={i} wide={wide} open={open === i} onPress={() => setOpen(open === i ? null : i)} />
          </View>
        )) : <Text style={[TYPE.textMd, { color: C.sand, paddingVertical: 24 }]}>{"No answers match. WhatsApp or call us and we'll help."}</Text>}
      </View>
    </View>
  );
  const side = (
    <View style={[{ gap: 16 }, wide && { flex: 1, minWidth: 0 }]}>
      <Panel title="Talk to us" testID="support-talk">
        <Text style={[TYPE.textSm, { color: C.sand, marginTop: -6 }]}>{CONTACT.hours}</Text>
        <Btn kind="primary" block icon="chat" label="WhatsApp support" testID="support-whatsapp" onPress={() => Linking.openURL(`https://wa.me/${CONTACT.whatsapp}`).catch(() => {})} />
        <Btn block icon="phone" label={`Call ${CONTACT.phone}`} testID="support-call" onPress={() => Linking.openURL(`tel:${CONTACT.phone.replace(/\s/g, "")}`).catch(() => {})} />
        <Btn block label={CONTACT.email} testID="support-email" style={{ marginBottom: 10 }} onPress={() => Linking.openURL(`mailto:${CONTACT.email}`).catch(() => {})} />
      </Panel>
      {user ? (
        <Panel title="Send feedback" testID="support-feedback">
          {fb.sent ? (
            <>
              <Callout tone="ok" lead="Thanks, we've got it.">{`“${fb.sent}”`}</Callout>
              <Btn kind="link" label="Send more" onPress={fb.again} testID="feedback-again" />
            </>
          ) : (
            <>
              <Field value={fb.text} onChangeText={fb.setText} placeholder="What can we improve?" accessibilityLabel="What can we improve?" multiline maxLength={2000}
                style={{ minHeight: 110, paddingTop: 12, textAlignVertical: "top" }} testID="feedback-text" />
              {!["idle", "sending"].includes(fb.state) ? <Text role="alert" style={[TYPE.textSm, { color: C.red }]}>{fb.state}</Text> : null}
              <Btn block label={fb.state === "sending" ? "Sending…" : "Send"} onPress={fb.send} disabled={fb.state === "sending" || fb.text.trim().length < 3}
                style={{ marginBottom: 10 }} testID="feedback-send" />
            </>
          )}
        </Panel>
      ) : null}
      <View style={{ gap: 20, alignItems: "flex-start", marginTop: 8 }}>
        <TextLink label="Privacy policy" onPress={() => { onNavigate?.(); router.push("/privacy" as never); }} />
        <TextLink label="Why TradeAPP" onPress={() => { onNavigate?.(); router.push("/why" as never); }} />
      </View>
    </View>
  );
  if (embedded) return <View style={s.embedded}>{faq}{side}</View>;
  return (
    <SupportShell>
      <ScrollView contentContainerStyle={wide ? s.row : s.phone} keyboardShouldPersistTaps="handled">
        {faq}{side}
      </ScrollView>
    </SupportShell>
  );
}

export function SupportRedesign() {
  return <FontGate><SupportContent /></FontGate>;
}

const s = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "flex-start", gap: 16, paddingTop: LAYOUT.pageTop, paddingHorizontal: LAYOUT.gutterDesk, paddingBottom: 48 },
  embedded: { flexDirection: "row", alignItems: "flex-start", gap: 16 },
  phone: { paddingHorizontal: LAYOUT.gutter, paddingTop: 20, paddingBottom: 32, gap: 28 },
  faqBlock: { backgroundColor: C.ink, borderWidth: 1, borderColor: C.mist, borderRadius: radius.block, paddingHorizontal: 22 },
  acc: { borderBottomWidth: 1, borderBottomColor: C.mist },
  accHead: { flexDirection: "row", alignItems: "center", gap: 12 },
  answer: { color: C.sand, paddingBottom: 18, maxWidth: 620 },
});
