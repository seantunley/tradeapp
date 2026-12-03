/**
 * Support (15, prototype #3b): FAQ with search, Talk to us (WhatsApp, call, email), Send feedback (signed-in dealers,
 * emailed to support) and links to Privacy and Why TradeApp. Public: App Store reviewers open it signed out.
 */
import React, { useRef, useState } from "react";
import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { apiFetch } from "@/src/api";
import { useAuth } from "@/src/context/AuthContext";
import { FontGate, TextLink, useWide } from "../auth/parts";
import { body, heading } from "../fonts";
import { COLUMN, useTokens } from "../tokens";
import { Btn, Field } from "../ui";
import { CONTACT, FAQ, matchesFaq } from "./content";
import { PublicBar } from "./PublicBar";

function useFeedback() {
  const [text, setText] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent" | string>("idle");
  const inFlight = useRef(false); // single-flight: a second press before the first render can't send twice (#242)
  const send = async () => {
    if (inFlight.current || text.trim().length < 3) return;
    inFlight.current = true;
    setState("sending");
    try {
      await apiFetch("/api/support/feedback", { method: "POST", body: JSON.stringify({ message: text.trim(), page: "/support" }) });
      setText(""); setState("sent");
    } catch (e: any) {
      setState(e?.message || "Couldn't send. Please try again.");
    } finally {
      inFlight.current = false;
    }
  };
  return { text, setText: (v: string) => { setText(v); setState("idle"); }, state, send };
}

function Support() {
  const t = useTokens();
  const router = useRouter();
  const wide = useWide();
  const { user } = useAuth();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<number | null>(0);
  const fb = useFeedback();
  const card = [s.card, { borderColor: t.divider }];
  const faq = (
    <View style={{ flex: 1, minWidth: 0, gap: 12 }}>
      <Text style={[heading(600), { fontSize: 42, lineHeight: 47.04, letterSpacing: -0.63, color: t.text }]}>Support</Text>
      <Field value={q} onChangeText={setQ} placeholder="Search help" style={[body(400), { minHeight: 46, fontSize: 15, borderRadius: 8 }]} testID="faq-search" />
      {FAQ.map((item, i) => (matchesFaq(q, item) ? (
        <View key={item[0]} style={[s.faq, { borderColor: t.divider }]}>
          <Pressable onPress={() => setOpen(open === i ? null : i)} style={s.faqHead} accessibilityRole="button" accessibilityState={{ expanded: open === i }} testID={`faq-${i}`}>
            <Text style={[heading(600), { flex: 1, fontSize: 17, color: t.text }]}>{item[0]}</Text>
            <Text style={[body(400), { fontSize: 20, lineHeight: 20, color: t.text }]}>{open === i ? "−" : "+"}</Text>
          </Pressable>
          {open === i ? <Text style={[body(400), s.answer, { color: t.muted }]}>{item[1]}</Text> : null}
        </View>
      ) : null))}
    </View>
  );
  const side = (
    <View style={[{ gap: 12 }, wide && { width: 360 }]}>
      <View style={card}>
        <Text style={[heading(600), { fontSize: 20, color: t.text }]}>Talk to us</Text>
        <Text style={[body(400), { fontSize: 13, color: t.muted }]}>{CONTACT.hours}</Text>
        <Btn kind="primary" label="WhatsApp support" style={s.tall} testID="support-whatsapp" onPress={() => Linking.openURL(`https://wa.me/${CONTACT.whatsapp}`).catch(() => {})} />
        <Btn label={`Call ${CONTACT.phone}`} style={s.tall} testID="support-call" onPress={() => Linking.openURL(`tel:${CONTACT.phone.replace(/\s/g, "")}`).catch(() => {})} />
        <Btn label={CONTACT.email} style={s.tall} testID="support-email" onPress={() => Linking.openURL(`mailto:${CONTACT.email}`).catch(() => {})} />
      </View>
      {user ? (
        <View style={card}>
          <Text style={[heading(600), { fontSize: 20, color: t.text }]}>Send feedback</Text>
          <Field value={fb.text} onChangeText={fb.setText} placeholder="What can we improve?" multiline maxLength={2000}
            style={{ minHeight: 90, borderRadius: 8, textAlignVertical: "top" }} testID="feedback-text" />
          <Btn label={fb.state === "sending" ? "Sending…" : "Send"} onPress={fb.send} disabled={fb.state === "sending" || fb.text.trim().length < 3} testID="feedback-send" />
          {fb.state === "sent" ? <Text style={[body(400), { fontSize: 13, color: t.text70 }]}>Thanks. We read every message.</Text>
            : !["idle", "sending"].includes(fb.state) ? <Text style={[body(400), { fontSize: 13, color: t.danger }]}>{fb.state}</Text> : null}
        </View>
      ) : null}
      <TextLink accent label="Privacy policy →" onPress={() => router.push("/privacy" as never)} />
      <TextLink accent label="Why TradeApp →" onPress={() => router.push("/why" as never)} />
    </View>
  );
  return (
    <SafeAreaView edges={wide ? [] : ["top"]} style={{ flex: 1, backgroundColor: t.bg }}>
      <PublicBar />
      <ScrollView contentContainerStyle={[s.page, wide ? s.row : { padding: 16, paddingBottom: 32 }]} keyboardShouldPersistTaps="handled">
        {faq}{side}
      </ScrollView>
    </SafeAreaView>
  );
}

export function SupportRedesign() {
  return <FontGate><Support /></FontGate>;
}

const s = StyleSheet.create({
  page: { gap: 32, width: "100%", maxWidth: COLUMN.maxWidth, alignSelf: "center" },
  row: { flexDirection: "row", alignItems: "flex-start", paddingTop: 36, paddingHorizontal: 40, paddingBottom: 44 },
  card: { padding: 20, borderWidth: 1, borderRadius: 14, gap: 10 },
  tall: { minHeight: 44 },
  faq: { borderWidth: 1, borderRadius: 10 },
  faqHead: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 14, paddingHorizontal: 16 },
  answer: { paddingHorizontal: 16, paddingBottom: 14, fontSize: 14, lineHeight: 21.7 },
});
