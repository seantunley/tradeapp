/**
 * Support (app.js vSupport, desktop.css `.sup`): the questions with search on the left, Talk to us (WhatsApp, call,
 * email) and Send feedback (signed-in dealers, emailed to support) on the right, then Privacy policy and Why TradeAPP.
 * Public: App Store reviewers open it signed out.
 */
import React, { useRef, useState } from "react";
import { Linking, Pressable, StyleSheet, Text, View, type TextInput } from "react-native";
import { useRouter } from "expo-router";

import { apiFetch } from "@/src/api";
import { useAuth } from "@/src/context/AuthContext";
import { FontGate, TextLink, useWide } from "../auth/parts";
import type { VehicleSupport } from "../dealerDialogContext";
import { body, TYPE } from "../fonts";
import { NavIcon, type IconName } from "../NavIcon";
import { ScrollRegion } from "../ScrollRegion";
import { C, LAYOUT, radius } from "../tokens";
import { Btn, Callout, Chip, Field, Toggle } from "../ui";
import { CONTACT, FAQ, FAQ_TOPICS, matchesFaq, type FaqTopic } from "./content";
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

function Question({ question, answer, open, onPress, index }: {
  question: string; answer: string; open: boolean; onPress: () => void; index: number;
}) {
  return (
    <View style={[s.question, open && s.questionOpen]}>
      <Pressable onPress={onPress} accessibilityRole="button" accessibilityState={{ expanded: open }} aria-expanded={open}
        testID={`faq-${index}`} style={({ hovered, pressed }) => [s.questionHead, (hovered || pressed) && s.hover]}>
        <Text style={s.questionText}>{question}</Text>
        <NavIcon name={open ? "chevUp" : "down"} size={17} color={C.sand} />
      </Pressable>
      {open ? <Text style={s.answer}>{answer}</Text> : null}
    </View>
  );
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
      <Text accessibilityRole="header" style={s.sectionTitle}>Contact support</Text>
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
          </View> : <Text style={s.small}>Include the vehicle reference if your feedback is about a submission.</Text>}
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

export function SupportContent({ embedded = false, onNavigate, vehicle }: { embedded?: boolean; onNavigate?: () => void; vehicle?: VehicleSupport } = {}) {
  const router = useRouter();
  const wide = useWide() || embedded;
  const { user } = useAuth();
  const search = useRef<TextInput>(null);
  const [query, setQuery] = useState("");
  const [topic, setTopic] = useState<FaqTopic | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const shown = FAQ.map((item, index) => ({ item, index }))
    .filter(({ item }) => (!topic || item[0] === topic) && matchesFaq(query, item));
  const navigate = (path: "/privacy" | "/why") => { onNavigate?.(); router.push(path); };
  const body = (
    <View style={[s.columns, wide && s.columnsWide]}>
      <View style={[s.faq, wide && s.faqWide]}>
        <View style={s.searchArea}>
          <Text accessibilityRole="header" style={s.sectionTitle}>Frequently asked questions</Text>
          <View style={s.search}>
            <View style={s.searchIcon} pointerEvents="none" aria-hidden><NavIcon name="search" size={19} color={C.sand} /></View>
            <Field ref={search} value={query} onChangeText={setQuery} placeholder="Search help" accessibilityLabel="Search help"
              returnKeyType="search" autoCorrect={false} style={s.searchInput} testID="faq-search" />
            {query ? <Pressable accessibilityRole="button" accessibilityLabel="Clear search" style={s.clearSearch}
              onPress={() => { setQuery(""); search.current?.focus(); }} testID="faq-clear-search">
              <NavIcon name="x" size={17} color={C.paper} />
            </Pressable> : null}
          </View>
          <View role="group" accessibilityLabel="Help topics" style={s.topics}>
            <Chip label="All topics" on={topic === null} onPress={() => setTopic(null)} />
            {FAQ_TOPICS.map(item => <Chip key={item} label={item} on={topic === item} onPress={() => setTopic(item)} />)}
          </View>
          {query.trim() || topic ? <Text accessibilityLiveRegion="polite" style={s.small}>{`${shown.length} ${shown.length === 1 ? "answer" : "answers"}`}</Text> : null}
        </View>
        <View style={s.questionList}>
          {shown.length ? shown.map(({ item: [, question, answer], index }) => (
            <Question key={question} question={question} answer={answer} index={index}
              open={open === index} onPress={() => setOpen(previous => previous === index ? null : index)} />
          )) : (
            <View style={s.empty}>
              <Text style={s.contactTitle}>No answers match your search.</Text>
              <Text style={s.small}>Try another term or contact support.</Text>
              <TextLink label="Show all answers" onPress={() => { setQuery(""); setTopic(null); }} />
            </View>
          )}
        </View>
      </View>
      <View style={[s.aside, wide && (embedded ? s.asideEmbedded : s.asideWide)]}>
        <ContactSupport />
        {user?.role === "dealer" ? <Feedback key={vehicle?.reference ?? "support"} vehicle={vehicle} /> : null}
        <View style={s.links}>
          <TextLink label="Privacy policy" onPress={() => navigate("/privacy")} />
          <TextLink label="Why TradeAPP" onPress={() => navigate("/why")} />
        </View>
      </View>
    </View>
  );
  if (embedded) return body;
  return (
    <SupportShell>
      <ScrollRegion contentContainerStyle={[s.page, wide && s.pageWide]} keyboardShouldPersistTaps="handled">
        <Text accessibilityRole="header" style={[TYPE.displayMd, s.pageTitle]}>Help & support</Text>
        {body}
      </ScrollRegion>
    </SupportShell>
  );
}

export function SupportRedesign() {
  return <FontGate><SupportContent /></FontGate>;
}

const s = StyleSheet.create({
  page: { paddingHorizontal: LAYOUT.gutter, paddingTop: 24, paddingBottom: 32, gap: 20 },
  pageWide: { paddingTop: LAYOUT.pageTop, paddingHorizontal: LAYOUT.gutterDesk, paddingBottom: 40 },
  pageTitle: { color: C.white, lineHeight: 48 },
  columns: { gap: 18 },
  columnsWide: { flexDirection: "row", alignItems: "flex-start" },
  faq: { gap: 12, minWidth: 0 },
  faqWide: { flex: 1 },
  searchArea: { gap: 10 },
  sectionTitle: { ...body(700), color: C.white, fontSize: 18, lineHeight: 25 },
  search: { justifyContent: "center" },
  searchIcon: { position: "absolute", left: 13, zIndex: 1 },
  searchInput: { paddingLeft: 42, paddingRight: 44, backgroundColor: C.head },
  clearSearch: { position: "absolute", right: 6, minWidth: 40, minHeight: 40, alignItems: "center", justifyContent: "center" },
  topics: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  questionList: { gap: 7 },
  question: { backgroundColor: C.head, borderWidth: 1, borderColor: C.mist, borderRadius: radius.nav, overflow: "hidden" },
  questionOpen: { borderColor: C.fog },
  questionHead: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 49, paddingHorizontal: 14, paddingVertical: 9 },
  questionText: { ...body(600), color: C.white, fontSize: 15, lineHeight: 22, flex: 1 },
  answer: { ...TYPE.textSm, color: C.paper, paddingHorizontal: 14, paddingTop: 10, paddingBottom: 14, borderTopWidth: 1, borderColor: C.mist },
  hover: { backgroundColor: C.slate },
  empty: { padding: 16, gap: 8, alignItems: "flex-start", borderWidth: 1, borderColor: C.mist, borderRadius: radius.nav },
  aside: { minWidth: 0, gap: 12 },
  asideEmbedded: { width: 280 },
  asideWide: { width: 300 },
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
