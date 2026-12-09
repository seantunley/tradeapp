/**
 * Choose a new password (#627): the page the "Reset your password" email links to (/reset-password?token=...). The
 * prototype has no such page, so it is built like its Reset your password page (app.js vForgot): the public bar, a
 * sand "‹ Sign in" link, the title, then the fields in the 600 column. The behaviour is the classic screen's: the
 * token is short-lived and single use, and the server enforces it and the password rules; here a missing token, a
 * password under 12 characters and a mismatch are caught first. The server's own message is shown when it refuses.
 */
import React, { useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { apiFetch } from "@/src/api";
import { TYPE } from "../fonts";
import { PublicBar } from "../support/PublicBar";
import { C, LAYOUT } from "../tokens";
import { Back, Btn, Callout, PasswordField } from "../ui";
import { FontGate, Labelled, useWide } from "./parts";

const NO_TOKEN = "This reset link is missing its token. Please open the link from your email again.";

/** What stops the new password being sent, or null when it can go. */
export function resetProblem(token: string, password: string, confirm: string): string | null {
  if (!token) return NO_TOKEN;
  if (password.length < 12) return "Password must be at least 12 characters.";
  if (password !== confirm) return "Passwords do not match.";
  return null;
}

function Reset() {
  const router = useRouter();
  const wide = useWide();
  const params = useLocalSearchParams<{ token?: string }>();
  const token = (params?.token || "").toString();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One request at a time (a double press, Enter while sending): a ref, set before the await. The token is single use.
  const sending = useRef(false);
  const toSignIn = () => router.replace("/(auth)/login");
  const send = async () => {
    if (sending.current) return;
    const problem = resetProblem(token, password, confirm);
    if (problem) return setError(problem);
    sending.current = true;
    setError(null);
    setBusy(true);
    try {
      await apiFetch("/api/auth/reset-password", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token, new_password: password }),
      });
      setDone(true);
    } catch (e: any) {
      // The server's words ("This reset link has expired. Please request a new one.") are already plain.
      setError(e?.message || "Could not reset your password. Please try again.");
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };
  const edit = (set: (v: string) => void) => (v: string) => { set(v); setError(null); };
  return (
    <SafeAreaView edges={["top"]} style={{ flex: 1, backgroundColor: C.void }}>
      <PublicBar signedOut right={<View />} />
      <ScrollView contentContainerStyle={[s.page, { paddingHorizontal: wide ? LAYOUT.gutterDesk : LAYOUT.gutter }]} keyboardShouldPersistTaps="handled">
        <View style={wide ? s.card : null}>
        {done ? (
          <View testID="reset-success">
            <Text accessibilityRole="header" style={[TYPE.displayMd, { color: C.white }]}>Password updated</Text>
            <Text style={[TYPE.textMd, { color: C.sand, marginTop: 6 }]}>You can now sign in with your new password.</Text>
            <View style={s.row}>
              <Btn kind="primary" label="Sign in" onPress={toSignIn} testID="reset-goto-login" />
            </View>
          </View>
        ) : (
          <View>
            <Back label="Sign in" onPress={toSignIn} testID="reset-cancel" />
            <Text accessibilityRole="header" style={[TYPE.displayMd, { color: C.white, marginTop: 8 }]}>Choose a new password</Text>
            <Text style={[TYPE.textMd, { color: C.sand, marginTop: 6 }]}>Enter your new password below. It must be at least 12 characters.</Text>
            {token ? null : <Callout lead="This link can't be used" style={{ marginTop: 20 }} testID="reset-missing-token">{NO_TOKEN}</Callout>}
            <View style={[s.form, wide && { maxWidth: 520 }]}>
              <Labelled label="New password">
                <PasswordField value={password} onChangeText={edit(setPassword)} placeholder="At least 12 characters" autoComplete="new-password"
                  textContentType="newPassword" returnKeyType="next" testID="reset-password-input" />
              </Labelled>
              <Labelled label="Confirm password">
                <PasswordField value={confirm} onChangeText={edit(setConfirm)} placeholder="Re-enter password" autoComplete="new-password"
                  textContentType="newPassword" returnKeyType="go" onSubmitEditing={send} testID="reset-confirm-input" />
              </Labelled>
              {error ? <Text role="alert" style={[TYPE.textSm, { color: C.red }]} testID="reset-error">{error}</Text> : null}
              <Btn kind="primary" block label={busy ? "Updating…" : "Update password"} onPress={send} disabled={busy || !token} testID="reset-submit" />
            </View>
          </View>
        )}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

export function ResetRedesign() {
  return <FontGate><Reset /></FontGate>;
}

const s = StyleSheet.create({
  card: { backgroundColor: C.ink, borderWidth: 1, borderColor: C.mist, borderRadius: 14, padding: 24 },
  page: { paddingTop: 56, paddingBottom: 48, maxWidth: 600 + 2 * LAYOUT.gutterDesk },
  form: { gap: 14, marginTop: 20 },
  row: { marginTop: 24, flexDirection: "row", gap: 10, flexWrap: "wrap" },
});
