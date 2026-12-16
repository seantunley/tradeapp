/**
 * Request dealer access (app.js vRequest): what happens next beside the form (`.two`; stacked on the phone), then
 * "Request received". Stored and emailed to TradeAPP's support address; an admin creates the account once the
 * dealership is verified (owner's decision). ?ref=CODE fills the referral code, as today's /register links do.
 */
import React, { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";

import { apiFetch } from "@/src/api";
import { body, TYPE } from "../fonts";
import { Select } from "../submit/controls";
import { AccessLayout } from "./AccessLayout";
import { C, LAYOUT } from "../tokens";
import { Btn, Field, Panel } from "../ui";
import { FontGate, Labelled, TextLink, useWide } from "./parts";
import { useSecurityCheck } from "./securityCheck";

const PROVINCES = ["Eastern Cape", "Free State", "Gauteng", "KwaZulu-Natal", "Limpopo", "Mpumalanga", "Northern Cape", "North West", "Western Cape"];
const ROLES = ["Dealer principal", "Used car manager", "Sales executive"];
const STEPS: [string, string][] = [
  ["Tell us about your dealership", "Two minutes. No documents yet."],
  ["We verify you", "Usually within one working day."],
  ["Start trading", "Submit cars and give cover straight away."],
];

/** What's missing from a request, or null when it can be sent. */
export function requestProblem(f: { first_name: string; surname: string; dealership: string; email: string; mobile: string }): string | null {
  return !f.first_name.trim() || !f.surname.trim() || !f.dealership.trim() || !/^\S+@\S+\.\S+$/.test(f.email.trim()) || f.mobile.replace(/\D/g, "").length < 9
    ? "Fill in your name, dealership, a work email and your mobile number." : null;
}

function RequestAccess() {
  const router = useRouter();
  const wide = useWide();
  const { ref } = useLocalSearchParams<{ ref?: string }>();
  const [f, setF] = useState({ first_name: "", surname: "", dealership: "", email: "", mobile: "", province: "Gauteng",
    role: "Dealer principal", referral_code: (Array.isArray(ref) ? ref[0] : ref ?? "").toUpperCase() });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const set = (k: keyof typeof f) => (v: string) => { setF((x) => ({ ...x, [k]: v })); setError(null); };
  const check = useSecurityCheck("access_request");
  const send = async () => {
    if (busy || !check.ready) return; // the security check's token is still to come (web)
    const problem = requestProblem(f);
    if (problem) return setError(problem);
    setBusy(true);
    try {
      await apiFetch("/api/access-requests", { method: "POST", headers: check.headers, body: JSON.stringify({ ...f, referral_code: f.referral_code.trim() || null }) });
      setDone(true);
    } catch (e: any) {
      setError(e?.message || "Couldn't send your request. Please try again.");
    } finally {
      setBusy(false);
      check.reset(); // a token is good for one request
    }
  };
  const field = (k: keyof typeof f, label: string, extra: object = {}) => (
    <Labelled label={label}><Field value={f[k]} onChangeText={set(k)} testID={`ra-${k}`} {...extra} /></Labelled>
  );
  // `.grid2`: two across on the desktop, one under the other on the phone.
  const pair = (a: React.ReactNode, b: React.ReactNode) => (wide
    ? <View style={s.pair}><View style={s.half}>{a}</View><View style={s.half}>{b}</View></View>
    : <>{a}{b}</>);
  const pad = wide ? 0 : LAYOUT.gutter;

  const content = done ? (
    <View style={[s.done, { paddingHorizontal: pad }]} testID="ra-done">
      <Text accessibilityRole="header" style={[TYPE.displayMd, { color: C.white }]}>Request received</Text>
      <Text style={[TYPE.textMd, { color: C.sand, marginTop: 6, maxWidth: 560 }]}>
        {`Thanks, ${f.first_name.trim()}. We'll verify your dealership and email you within one working day.`}
      </Text>
      <View style={{ marginTop: 24, flexDirection: "row", gap: 10, flexWrap: "wrap" }}>
        <Btn kind="primary" label="Back to sign in" onPress={() => router.replace("/(auth)/login")} testID="ra-signin" />
        <Btn label="Back to the form" onPress={() => setDone(false)} testID="ra-again" />
      </View>
    </View>
  ) : (
    <View style={[s.two, { paddingHorizontal: pad }, wide && { gap: 16, paddingTop: 0 }]}>
      <View style={{ width: "100%" }}>
        <Text accessibilityRole="header" style={[TYPE.displayMd, { color: C.white }]}>Request dealer access</Text>
        <Text style={[TYPE.textMd, { color: C.sand, marginTop: 6, maxWidth: 520 }]}>
          TradeAPP is for verified South African dealerships. We check every request before switching on access.
        </Text>
        {!wide ? <View style={s.steps}>
          {STEPS.map(([title, line]) => (
            <View key={title} style={s.step}>
              <Text style={[body(700), { fontSize: 16, lineHeight: 24, color: C.white }]}>{title}</Text>
              <Text style={[TYPE.textSm, { color: C.sand }]}>{line}</Text>
            </View>
          ))}
        </View> : null}
      </View>
      <Panel flat={wide} style={wide ? { gap: 12, width: "100%" } : { gap: 14 }} testID="ra-form">
        {pair(field("first_name", "First name", { autoComplete: "given-name" }), field("surname", "Surname", { autoComplete: "family-name" }))}
        {field("dealership", "Dealership name", { placeholder: "As registered", autoComplete: "organization" })}
        {pair(field("email", "Work email", { placeholder: "you@example.com", autoCapitalize: "none", keyboardType: "email-address" }),
          field("mobile", "Mobile", { placeholder: "082 000 0000", keyboardType: "phone-pad", autoComplete: "tel" }))}
        {pair(
          <Labelled label="Province"><Select title="Province" value={f.province} options={PROVINCES} onChange={set("province")} testID="ra-province" /></Labelled>,
          <Labelled label="Your role"><Select title="Your role" value={f.role} options={ROLES} onChange={set("role")} testID="ra-role" /></Labelled>,
        )}
        {field("referral_code", "Referral code (optional)", { autoCapitalize: "characters" })}
        {error ? <Text role="alert" style={[TYPE.textSm, { color: C.red }]} testID="ra-error">{error}</Text> : null}
        {check.widget}
        <Btn kind="primary" block label={busy ? "Sending…" : "Request access"} onPress={send} disabled={busy || !check.ready} testID="ra-send" />
        <Btn label="Complete full dealer application" onPress={() => router.push({ pathname: "/onboarding", params: { ref: f.referral_code } } as never)} />
        <Text style={[TYPE.textSm, { color: C.sand }]}>
          {"By requesting access you agree to the "}
          <TextLink inline label="privacy policy" size={14} onPress={() => router.push("/privacy" as never)} />.
        </Text>
      </Panel>
    </View>
  );
  return (
    <AccessLayout phoneStyle={{ paddingBottom: 48 }} right={done ? <View /> : <Btn small label="Sign in" onPress={() => router.replace("/(auth)/login")} testID="ra-bar-signin" />}>
      {content}
    </AccessLayout>
  );
}

export function RequestAccessRedesign() {
  return <FontGate><RequestAccess /></FontGate>;
}

const s = StyleSheet.create({
  two: { alignItems: "flex-start", gap: 28, paddingTop: 32 },
  done: { paddingTop: 56, alignItems: "flex-start" },
  pair: { flexDirection: "row", gap: 14 },
  half: { flex: 1, flexBasis: 0, minWidth: 0 },
  steps: { gap: 14, marginTop: 22 },
  step: { gap: 2, paddingLeft: 14, borderLeftWidth: 1, borderLeftColor: C.mist },
});
