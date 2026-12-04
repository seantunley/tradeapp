/**
 * Admin: reset a dealer's password (#252), in the themed dialog. The new password is typed twice in masked fields
 * (with show/hide), or the server generates one: it is returned once and shown here once, with Copy, and never logged
 * or put in a toast. Either way the server ends every session the dealer has.
 */
import * as Clipboard from "expo-clipboard";
import { useRef, useState } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";

import { apiFetch } from "@/src/api";
import { dialog } from "@/src/components/feedback/dialog";
import { DialogButton, DialogField, DialogFrame } from "@/src/components/feedback/DialogHost";
import { toast } from "@/src/components/feedback/toast";
import type { Dealer } from "@/src/features/dealers/model";
import { useThemeColors } from "@/src/theme/ThemeContext";

export function resetPasswordProblem(password: string, again: string): string | null {
  if (password.length < 12) return "The password needs at least 12 characters.";
  if (password !== again) return "The passwords don't match.";
  return null;
}

/** Opens the form; `onBusy` marks the dealer's row while the request runs. */
export function openResetPassword(dealer: Dealer, onBusy: (id: string | null) => void) {
  return dialog.open<void>("Reset password", (close, hold) => (
    <ResetPasswordForm dealer={dealer} onBusy={onBusy} close={() => close()} hold={hold} />
  ), undefined);
}

type Props = { dealer: Dealer; onBusy: (id: string | null) => void; close: () => void; hold: (on: boolean) => void };

export function ResetPasswordForm({ dealer, onBusy, close, hold }: Props) {
  const c = useThemeColors();
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [generated, setGenerated] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const flight = useRef(false); // a second press while sending does nothing

  /** `null` asks the server to generate the password. */
  const send = async (chosen: string | null) => {
    if (flight.current) return;
    const problem = chosen === null ? null : resetPasswordProblem(chosen, again);
    if (problem) { setError(problem); return; }
    flight.current = true;
    setBusy(true);
    setError(null);
    hold(true);
    onBusy(dealer.id);
    try {
      const res = await apiFetch(`/api/admin/dealers/${dealer.id}/password`, {
        method: "POST", body: JSON.stringify({ new_password: chosen }),
      });
      toast.success("Password reset", `${dealer.email} was signed out everywhere and signs in with the new password.`);
      if (chosen === null && res?.password) setGenerated(res.password);
      else close();
    } catch (e: any) {
      setError(e?.message || "Couldn't reset the password. Try again.");
    } finally {
      flight.current = false;
      setBusy(false);
      hold(false);
      onBusy(null);
    }
  };

  const copy = async () => {
    if (!generated) return;
    await Clipboard.setStringAsync(generated);
    setCopied(true);
  };

  if (generated) {
    return (
      <DialogFrame title="Password reset"
        message={`The new password for ${dealer.email}. It is shown only this once: copy it now and give it to the dealer securely.`}
        actions={<>
          <DialogButton label={copied ? "Copied" : "Copy"} onPress={() => { void copy(); }} testID="reset-copy" />
          <DialogButton label="Done" kind="primary" onPress={close} testID="reset-done" />
        </>}>
        <View style={[s.secret, { backgroundColor: c.inputBg, borderColor: c.border }]}>
          <Text selectable style={[s.secretText, { color: c.text }]} testID="reset-generated">{generated}</Text>
        </View>
      </DialogFrame>
    );
  }

  return (
    <DialogFrame title="Reset password"
      message={`Set a new password for ${dealer.email}. They are signed out on every device and sign in with the new one.`}
      actions={<>
        <DialogButton label="Cancel" kind="cancel" onPress={close} disabled={busy} testID="reset-cancel" />
        <DialogButton label="Generate a password" onPress={() => { void send(null); }} disabled={busy} testID="reset-generate" />
        <DialogButton label={busy ? "Resetting…" : "Reset password"} kind="primary" onPress={() => { void send(password); }}
                      disabled={busy} testID="reset-save" />
      </>}>
      <DialogField label="New password" value={password} secure autoFocus autoComplete="new-password" textContentType="newPassword"
                   editable={!busy} onChangeText={(v) => { setPassword(v); setError(null); }} testID="reset-password" />
      <DialogField label="New password again" value={again} secure autoComplete="new-password" textContentType="newPassword"
                   editable={!busy} onChangeText={(v) => { setAgain(v); setError(null); }}
                   onSubmitEditing={() => { void send(password); }} testID="reset-again" />
      <Text style={[s.note, { color: c.textSecondary }]}>
        At least 12 characters. Passwords found in known data breaches are refused. Or generate one: it is shown once.
      </Text>
      {error ? <Text style={[s.note, { color: c.danger }]} role="alert" testID="reset-error">{error}</Text> : null}
    </DialogFrame>
  );
}

const s = StyleSheet.create({
  note: { fontSize: 13, lineHeight: 19 },
  secret: { borderWidth: 1, borderRadius: 10, padding: 14 },
  secretText: { fontSize: 18, fontWeight: "700", letterSpacing: 0.5, fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }) },
});
