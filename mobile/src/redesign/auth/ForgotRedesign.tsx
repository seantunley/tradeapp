/**
 * Reset your password (app.js vForgot): the email you sign in with, then "Check your email". The request and its
 * wording about the link are the classic screen's: the server answers the same for any address (no enumeration), and
 * the link works for 30 minutes, once.
 */
import React, { useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";

import { apiFetch } from "@/src/api";
import { TYPE } from "../fonts";
import { AccessLayout } from "./AccessLayout";
import { C, LAYOUT } from "../tokens";
import { Back, Btn, Field } from "../ui";
import { FontGate, Labelled, useWide } from "./parts";
import { useSecurityCheck } from "./securityCheck";

function Forgot() {
  const router = useRouter();
  const wide = useWide();
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One request at a time, however it is started (a double press, Enter while sending, Send it again): a ref, set
  // before the await, so a second start in the same frame finds it taken.
  const sending = useRef(false);
  const check = useSecurityCheck("forgot_password");
  const send = async () => {
    if (sending.current || !check.ready) return; // the security check's token is still to come (web)
    const trimmed = email.trim().toLowerCase();
    if (!trimmed || !trimmed.includes("@")) return setError("Please enter a valid email address.");
    sending.current = true;
    setError(null);
    setBusy(true);
    try {
      await apiFetch("/api/auth/forgot-password", { method: "POST", headers: { "Content-Type": "application/json", ...check.headers }, body: JSON.stringify({ email: trimmed }) });
      setSent(true); // the same answer whether or not the address has an account
    } catch (e: any) {
      setError(e?.message || "Could not reach the server. Please try again."); // shown on either view, Send it again too
    } finally {
      sending.current = false;
      setBusy(false);
      check.reset(); // a token is good for one request
    }
  };
  const failure = error ? <Text role="alert" style={[TYPE.textSm, { color: C.red }]} testID="forgot-error">{error}</Text> : null;
  // Back to the sign-in it was opened from: the help desk has its own (#1554).
  const toSignIn = () => (router.canGoBack?.() ? router.back() : router.replace("/(auth)/login"));
  return (
    <AccessLayout phoneStyle={[s.page, { paddingHorizontal: LAYOUT.gutter }]}>
        {sent ? (
          <View testID="forgot-success">
            <Text accessibilityRole="header" style={[TYPE.displayMd, { color: C.white }]}>Check your email</Text>
            <Text style={[TYPE.textMd, { color: C.sand, marginTop: 6 }]}>
              {`If ${email.trim()} has a TradeApp account, a reset link is on its way. It works for 30 minutes, once. Check your spam folder if it hasn't arrived in a few minutes.`}
            </Text>
            {failure ? <View style={{ marginTop: 16 }}>{failure}</View> : null}
            <View style={s.row}>
              <Btn kind="primary" label="Back to sign in" onPress={toSignIn} testID="forgot-return-login" />
              <Btn label={busy ? "Sending…" : "Send it again"} onPress={send} disabled={busy || !check.ready} testID="forgot-resend" />
            </View>
            {check.widget ? <View style={{ marginTop: 16 }}>{check.widget}</View> : null}
          </View>
        ) : (
          <View>
            <Back label="Sign in" onPress={toSignIn} testID="forgot-back" />
            <Text accessibilityRole="header" style={[TYPE.displayMd, { color: C.white, marginTop: 8 }]}>{wide ? "Forgot password" : "Reset your password"}</Text>
            <Text style={[TYPE.textMd, { color: C.sand, marginTop: 6 }]}>{"Enter the email you sign in with. We'll send a link to choose a new password."}</Text>
            <View style={s.form}>
              <Labelled label="Email">
                <Field value={email} onChangeText={(v) => { setEmail(v); setError(null); }} onSubmitEditing={send} autoCapitalize="none"
                  autoCorrect={false} keyboardType="email-address" autoComplete="email" testID="forgot-email" />
              </Labelled>
              {failure}
              {check.widget}
              <Btn kind="primary" label={busy ? "Sending…" : "Send reset link"} onPress={send} disabled={busy || !check.ready} block testID="forgot-submit" />
            </View>
          </View>
        )}
    </AccessLayout>
  );
}

export function ForgotRedesign() {
  return <FontGate><Forgot /></FontGate>;
}

const s = StyleSheet.create({
  page: { paddingTop: 56, paddingBottom: 48, maxWidth: 600 }, // `.wrap` max-width 600 with its gutters inside (border-box)
  form: { gap: 14, marginTop: 20 },
  row: { marginTop: 24, flexDirection: "row", gap: 10, flexWrap: "wrap" },
});
