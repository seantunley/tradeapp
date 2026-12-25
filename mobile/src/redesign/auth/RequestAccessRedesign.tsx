/**
 * Request dealer access (app.js vRequest): what happens next beside the form (`.two`; stacked on the phone), then
 * "Request received". Stored and emailed to TradeAPP's support address; an admin creates the account once the
 * dealership is verified (owner's decision). ?ref=CODE fills the referral code, as today's /register links do.
 */
import React, { useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";

import { apiFetch } from "@/src/api";
import { body, TYPE } from "../fonts";
import { PROVINCES, ROLES } from "../onboarding/model";
import { Select } from "../submit/controls";
import { AccessLayout } from "./AccessLayout";
import { C, LAYOUT } from "../tokens";
import { Btn, Field, Panel } from "../ui";
import { FontGate, Labelled, TextLink, useWide } from "./parts";
import { useSecurityCheck } from "./securityCheck";

const STEPS: [string, string][] = [
  ["Tell us about your dealership", "Two minutes. No documents yet."],
  ["We verify you", "Usually within one working day."],
  ["Start trading", "Submit cars and give cover straight away."],
];

const empty = { first_name: "", surname: "", dealership: "", email: "", mobile: "", province: "", role: "", referral_code: "" };
type Key = keyof typeof empty;

/** Keep errors in visual order so the first one can receive focus after a failed submit. */
export function requestProblems(f: typeof empty) {
  const p: Partial<Record<Key, string>> = {};
  if (!f.first_name.trim()) p.first_name = "Enter your first name.";
  if (!f.surname.trim()) p.surname = "Enter your surname.";
  if (f.dealership.trim().length < 2) p.dealership = "Enter your dealership name.";
  for (const k of ["first_name", "surname", "dealership"] as const) {
    if (/[<>\r\n]/.test(f[k])) p[k] = "Use one line without angle brackets.";
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email.trim())) p.email = "Enter a work email like you@example.com.";
  // Local numbers can be autofilled with a trunk zero or 27. Preserve explicit international numbers.
  const phone = f.mobile.trim().replace(/[ ()-]/g, "");
  if (!/^(?:0|\+?27)[1-9]\d{8}$/.test(phone) && !/^\+(?!27)[1-9]\d{8,14}$/.test(phone)) {
    p.mobile = "Enter a mobile number like 082 000 0000 or +27 82 000 0000.";
  }
  if (!PROVINCES.includes(f.province)) p.province = "Choose your province.";
  if (!ROLES.includes(f.role)) p.role = "Choose your role.";
  if (!/^[A-Za-z0-9-]{0,20}$/.test(f.referral_code.trim())) p.referral_code = "Use up to 20 letters, numbers or hyphens.";
  return p;
}

function RequestAccess() {
  const router = useRouter();
  const wide = useWide();
  const { ref } = useLocalSearchParams<{ ref?: string }>();
  const [f, setF] = useState({ ...empty, referral_code: (Array.isArray(ref) ? ref[0] : ref ?? "").toUpperCase() });
  const [attempted, setAttempted] = useState(false);
  const problems = attempted ? requestProblems(f) : {};
  const inputs = useRef<Partial<Record<Key, { focus(): void } | null>>>({});
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const set = (k: keyof typeof f) => (v: string) => { setF((x) => ({ ...x, [k]: v })); setError(null); };
  const check = useSecurityCheck("access_request", !done);
  const send = async () => {
    if (sending.current || !check.ready) return; // the security check's token is still to come (web)
    const first = Object.keys(requestProblems(f))[0] as Key | undefined;
    if (first) {
      setAttempted(true);
      requestAnimationFrame(() => inputs.current[first]?.focus());
      return;
    }
    sending.current = true;
    setError(null);
    setBusy(true);
    try {
      await apiFetch("/api/access-requests", { method: "POST", headers: check.headers, body: JSON.stringify({ ...f, referral_code: f.referral_code.trim() || null }) });
      setDone(true);
    } catch (e: any) {
      setError(e?.message || "Couldn't send your request. Please try again.");
    } finally {
      sending.current = false;
      setBusy(false);
      check.reset(); // a token is good for one request
    }
  };
  const field = (k: Key, label: string, extra: React.ComponentProps<typeof Field>) => (
    <Labelled label={label} error={problems[k]}>
      <Field ref={(input) => { inputs.current[k] = input; }} value={f[k]} editable={!busy}
        onChangeText={set(k)} testID={`ra-${k}`} {...extra} />
    </Labelled>
  );
  const select = (k: "province" | "role", label: string, options: string[]) => (
    <Labelled label={label} error={problems[k]}>
      <Select title={label} value={f[k] || null} placeholder={k === "province" ? "Choose a province" : "Choose a role"}
        options={options} disabled={busy} onChange={set(k)} testID={`ra-${k}`}
        controlRef={(input) => { inputs.current[k] = input; }} />
    </Labelled>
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
          TradeApp is for verified South African dealerships. We check every request before switching on access.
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
        {pair(field("first_name", "First name", { autoComplete: "given-name", maxLength: 60 }),
          field("surname", "Surname", { autoComplete: "family-name", maxLength: 60 }))}
        {field("dealership", "Dealership name", { placeholder: "As registered", autoComplete: "organization", maxLength: 120 })}
        {pair(field("email", "Work email", { placeholder: "you@example.com", autoComplete: "email", autoCapitalize: "none",
          autoCorrect: false, keyboardType: "email-address", maxLength: 254 }),
          field("mobile", "Mobile", { placeholder: "082 000 0000", keyboardType: "phone-pad", autoComplete: "tel", maxLength: 20 }))}
        {pair(select("province", "Province", PROVINCES), select("role", "Your role", ROLES))}
        {field("referral_code", "Referral code (optional)", { autoCapitalize: "characters", autoCorrect: false, maxLength: 20 })}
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
