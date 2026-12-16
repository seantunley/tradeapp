/** /application-reply#token=…: the page an applicant opens from "We need a little more information" (#724). It shows
 * the TradeAPP team's question, takes one answer and, where private storage is on, extra supporting documents, and
 * sends them once. The link's secret stays in the fragment (never sent to a server by the browser) and is wiped from
 * the address bar as soon as it is read; it then lives only in this page's memory and travels in request bodies and
 * a header. After sending, or once an admin decides the application, the link stops working. */
import React, { useEffect, useRef, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { LinearGradient } from "expo-linear-gradient";
import { apiFetch } from "@/src/api";
import { FontGate, useWide } from "../auth/parts";
import { Btn, Field, Labelled } from "../ui";
import { C } from "../tokens";
import { TYPE, body } from "../fonts";
import { ApplicationBar, ContinueButton, s } from "./Showroom";
import { errorMessage, takeGrant, type UploadedDocument } from "./draft";
import { DocumentsStep } from "./DocumentsStep";

type Question = { first_name: string; dealership: string; reference: string; question: string;
  documents: UploadedDocument[]; documents_available: boolean };

const GONE = "This link has run out or was already used. If we still need something from you, we'll email you again.";

function Reply() {
  const router = useRouter();
  const wide = useWide();
  const [token, setToken] = useState("");
  const [q, setQ] = useState<Question | null>(null);
  const [answer, setAnswer] = useState("");
  const [documents, setDocuments] = useState<UploadedDocument[]>([]);
  const [working, setWorking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState("");
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const grant = takeGrant("token");
    if (!grant) { setError(GONE); return; }
    setToken(grant);
    void (async () => {
      setBusy(true);
      try {
        const r: Question = await apiFetch("/api/access-requests/reply", { method: "POST", body: JSON.stringify({ action: "read", token: grant }) });
        setQ(r); setDocuments(r.documents || []);
      } catch (e: any) { setError(e?.status === 404 ? GONE : errorMessage(e)); }
      finally { setBusy(false); }
    })();
  }, []);

  async function send() {
    if (busy || working || !q) return;
    if (!answer.trim()) { setError("Write your answer before sending it."); return; }
    setBusy(true); setError("");
    try {
      const r = await apiFetch("/api/access-requests/reply", { method: "POST", body: JSON.stringify({
        action: "send", token, message: answer.trim(), document_ids: documents.map((d) => d.id) }) });
      setSent(r?.reference || q.reference); setToken("");
    } catch (e: any) { setError(e?.status === 404 ? GONE : errorMessage(e)); }
    finally { setBusy(false); }
  }

  const copy = (text: string) => <Text style={s.copy}>{text}</Text>;
  const alert = (text: string) => <Text accessibilityRole="alert" style={[TYPE.textSm, { color: C.red }]}>{text}</Text>;
  const content = sent ? <>
    <Text accessibilityRole="header" style={[TYPE.displayMd, { color: C.white }]}>Answer sent</Text>
    {copy("Thank you. The TradeAPP team will continue reviewing your application and will be in touch.")}
    <Text selectable style={[TYPE.textMd, { color: C.white }]}>{`Reference ${sent}`}</Text>
    <Btn kind="primary" label="Go to sign in" onPress={() => router.replace("/(auth)/login")} />
  </> : !q ? <>
    <Text accessibilityRole="header" style={[TYPE.displayMd, { color: C.white }]}>Your application</Text>
    {busy ? copy("Loading…") : error ? alert(error) : null}
    {!busy && <Btn label="Go to sign in" onPress={() => router.replace("/(auth)/login")} />}
  </> : <>
    <Text accessibilityRole="header" style={[TYPE.displayMd, { color: C.white }]}>We need a little more information</Text>
    {copy(`Hello ${q.first_name}. Before we can finish reviewing the application for ${q.dealership} (reference ${q.reference}), we need the following from you.`)}
    <View style={{ borderLeftWidth: 3, borderColor: C.green, paddingLeft: 14, paddingVertical: 4 }}>
      <Text selectable style={[TYPE.textMd, { color: C.white }]} testID="reply-question">{q.question}</Text>
    </View>
    <Labelled label="Your answer" labelStyle={{ ...body(600), color: C.white }}>
      <Field value={answer} onChangeText={(v) => { setAnswer(v.replace(/[<>]/g, "")); setError(""); }} multiline maxLength={2000}
        editable={!busy} placeholder="Write your answer here" placeholderTextColor="#bcc4c9" testID="reply-answer"
        style={{ backgroundColor: "#101315", borderRadius: 9, minHeight: 140, padding: 13, textAlignVertical: "top" }} />
    </Labelled>
    {(q.documents_available || documents.length > 0) && <View style={{ gap: 8 }}>
      <Text style={[TYPE.textMd, body(600), { color: C.white }]}>Documents (optional)</Text>
      <DocumentsStep where="reply" token={token} documents={documents} setDocuments={setDocuments}
        available={q.documents_available} disabled={busy} setWorking={setWorking} />
    </View>}
    {error ? alert(error) : null}
    <View style={{ alignItems: wide ? "flex-end" : "stretch" }}>
      <ContinueButton label={busy ? "Sending…" : "Send answer"} disabled={busy || working} onPress={send} />
    </View>
    {copy("You can send one answer with this link. It stays private to the TradeAPP team reviewing your application.")}
  </>;

  return <SafeAreaView edges={["top", "bottom"]} style={{ flex: 1, backgroundColor: "#0c0f11" }}>
    <ApplicationBar wide={wide} disabled={busy} signIn={() => router.replace("/(auth)/login")} />
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ flexGrow: 1, padding: wide ? 36 : 12 }}>
      <LinearGradient colors={["#2b3135", "#191d20", "#111416"]} locations={[0, 0.35, 1]} start={{ x: 0, y: 0 }} end={{ x: 0.86, y: 1 }}
        style={[s.panel, { padding: wide ? 44 : 18, gap: wide ? 22 : 14, flexGrow: 1 }]}>
        {content}
      </LinearGradient>
    </ScrollView>
  </SafeAreaView>;
}

export function ApplicationReply() { return <FontGate><Reply /></FontGate>; }
