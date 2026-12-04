/**
 * Change password in the app (owner's decision, 4 Dec): the current password first, then the new one twice. The
 * server checks it is for this account and the current password (wrong guesses are limited like sign-in), then ends
 * every session, this one too: the dealer signs in again with the new password.
 */
import React, { useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";

import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { PopupModal } from "@/src/components/PopupModal";
import { useAuth } from "@/src/context/AuthContext";
import { popupBackdrop } from "@/src/theme/popup";
import { body, heading } from "../fonts";
import { useTokens } from "../tokens";
import { Btn, Field } from "../ui";
import { passwordProblem } from "./model";

const EMPTY = { current: "", next: "", confirm: "" };

export function PasswordChange({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const t = useTokens();
  const { user, logout } = useAuth();
  // The account this screen is for, as it is now: a late answer for another account (or after sign-out) is never
  // applied here. Profile is remounted per user and dealership, so leaving it also makes an answer stale.
  const live = useRef({ mounted: true, userId: user?.id });
  useEffect(() => { live.current.userId = user?.id; }, [user?.id]);
  useEffect(() => { const l = live.current; l.mounted = true; return () => { l.mounted = false; }; }, []);
  const [form, setForm] = useState(EMPTY);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const flight = useRef(false); // a second press while saving does nothing
  const set = (k: keyof typeof EMPTY) => (v: string) => { setForm((f) => ({ ...f, [k]: v })); setError(null); };
  const close = () => { if (flight.current) return; setForm(EMPTY); setError(null); onClose(); };

  const save = async () => {
    if (flight.current) return;
    const problem = passwordProblem(form.current, form.next, form.confirm);
    if (problem) { setError(problem); return; }
    flight.current = true;
    setBusy(true);
    const asked = user;
    try {
      await apiFetch("/api/auth/change-password", { method: "POST", body: JSON.stringify({
        current_password: form.current, new_password: form.next, expected_user_id: asked?.id }) });
      // Changed: every session ended, this one too, and none was issued, so nothing here can land on another
      // account. Sign out only if this screen still belongs to the account that asked.
      if (!asked || !live.current.mounted || live.current.userId !== asked.id) return;
      toast.success("Password changed", "Sign in again with your new password. Other devices were signed out too.");
      flight.current = false;
      close();
      await logout();
    } catch (e: any) {
      setError(e?.message || "Couldn't change your password. Try again.");
    } finally {
      flight.current = false;
      setBusy(false);
    }
  };

  const field = (k: keyof typeof EMPTY, label: string, auto: "current-password" | "new-password") => (
    <View style={{ gap: 6 }}>
      <Text style={[body(500), s.label, { color: t.muted }]}>{label}</Text>
      <Field value={form[k]} onChangeText={set(k)} secureTextEntry autoCapitalize="none" autoComplete={auto}
        textContentType={auto === "current-password" ? "password" : "newPassword"} editable={!busy}
        onSubmitEditing={() => { void save(); }} accessibilityLabel={label} testID={`password-${k}`} />
    </View>
  );

  return (
    <PopupModal visible={visible} transparent animationType="fade" onRequestClose={close}>
      <View style={popupBackdrop}>
        <View style={[s.pop, { backgroundColor: t.bg, borderColor: t.divider }]}>
          <ScrollView contentContainerStyle={{ padding: 20, gap: 14 }} keyboardShouldPersistTaps="handled">
            <Text style={[heading(700), s.title, { color: t.text }]}>Change password</Text>
            <Text style={[body(400), s.note, { color: t.muted }]}>
              At least 12 characters. Afterwards every device is signed out, this one too: sign in with the new password.
            </Text>
            {field("current", "Current password", "current-password")}
            {field("next", "New password", "new-password")}
            {field("confirm", "New password again", "new-password")}
            {error ? <Text style={[body(400), s.note, { color: t.danger }]} testID="password-error">{error}</Text> : null}
            <View style={s.row}>
              <Btn label="Cancel" kind="ghost" onPress={close} disabled={busy} testID="password-cancel" />
              <Btn label={busy ? "Changing…" : "Change password"} kind="primary" onPress={() => { void save(); }} disabled={busy}
                accessibilityLabel="Change your password" testID="password-save" />
            </View>
          </ScrollView>
        </View>
      </View>
    </PopupModal>
  );
}

const s = StyleSheet.create({
  pop: { width: "100%", maxWidth: 480, maxHeight: "90%", borderRadius: 14, borderWidth: 1, overflow: "hidden" },
  title: { fontSize: 20 },
  label: { fontSize: 13 },
  note: { fontSize: 13, lineHeight: 19 },
  row: { flexDirection: "row", justifyContent: "flex-end", gap: 10, marginTop: 4 },
});
