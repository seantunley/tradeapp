/**
 * Admin: reset a dealer's password (#252), in the themed dialog. The new password is typed twice in masked fields
 * (with show/hide), or the server generates one: it is returned once and shown here once, with Copy, and never logged
 * or put in a toast. Either way the server ends every session the dealer has. The form closes (its secret gone) if the
 * admin's session changes, and a late answer is dropped; the request names the admin, so the server refuses it for any
 * other session.
 */
import * as Clipboard from "expo-clipboard";
import { useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";

import { apiFetch } from "@/src/api";
import { dialog, type Dialog } from "@/src/components/feedback/dialog";
import { authGeneration } from "@/src/context/authGeneration";
import { DialogButton, DialogField, DialogFrame } from "@/src/components/feedback/DialogHost";
import { toast } from "@/src/components/feedback/toast";
import { needsStepUp } from "@/src/features/admin-shell/ActionDialog";
import type { Dealer } from "@/src/features/dealers/model";
import { useThemeColors } from "@/src/theme/ThemeContext";

export function resetPasswordProblem(password: string, again: string): string | null {
  if (password.length < 12) return "The password needs at least 12 characters.";
  if (password !== again) return "The passwords don't match.";
  return null;
}

const opened = new Set<string>(); // dealers with a reset form open or queued: a second press opens nothing

/** Opens the form (once per dealer at a time). `actorId` is the signed-in admin: the server refuses the reset if the
 * session belongs to someone else by then. `onBusy` marks the dealer's row while the request runs. */
export function openResetPassword(dealer: Dealer, actorId: string | undefined, onBusy: (id: string | null) => void,
  d: Dialog = dialog) {
  if (opened.has(dealer.id)) return Promise.resolve();
  opened.add(dealer.id);
  return d.open<void>("Reset password", (close, hold) => (
    <ResetPasswordForm dealer={dealer} actorId={actorId} onBusy={onBusy} close={() => close()} hold={hold} />
  ), undefined).finally(() => opened.delete(dealer.id));
}

type Props = {
  dealer: Dealer; actorId?: string; onBusy: (id: string | null) => void; close: () => void; hold: (on: boolean) => void;
};

export function ResetPasswordForm({ dealer, actorId, onBusy, close, hold }: Props) {
  const c = useThemeColors();
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [generated, setGenerated] = useState<string | null>(null);
  const [copy, setCopy] = useState<"idle" | "copied" | "failed">("idle");
  const flight = useRef(false); // a second press while sending does nothing
  const shown = useRef(true); // false once the form is closed (its screen left, or the session changed)
  useEffect(() => {
    shown.current = true;
    return () => { shown.current = false; };
  }, []);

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
    const asked = authGeneration();
    try {
      const res = await apiFetch(`/api/admin/dealers/${dealer.id}/password`, {
        method: "POST", body: JSON.stringify({ new_password: chosen, expected_actor_id: actorId }),
      });
      if (asked !== authGeneration()) return; // another session by now: nothing of this is shown to it
      const secret: string | undefined = chosen === null ? res?.password : undefined;
      if (!shown.current) {
        toast.success("Password reset", `${dealer.email} was signed out everywhere.${chosen === null
          ? " The generated password couldn't be shown because the form was closed: reset it again to get a new one." : ""}`);
        return;
      }
      toast.success("Password reset", `${dealer.email} was signed out everywhere and signs in with the new password.`);
      if (secret) setGenerated(secret);
      else if (chosen === null) setError("The password was reset, but the server didn't send the generated password. Generate another to see one.");
      else close();
    } catch (e: any) {
      if (asked !== authGeneration()) return;
      // Opened after a fresh sign-in check that has since run out. Checking again here would close this form.
      setError(needsStepUp(e) ? "Your sign-in check has run out. Close this and choose Reset password again."
        : e?.message || "Couldn't reset the password. Try again.");
    } finally {
      flight.current = false;
      setBusy(false);
      hold(false);
      onBusy(null);
    }
  };

  const copyIt = async () => {
    if (!generated) return;
    const ok = await Clipboard.setStringAsync(generated).catch(() => false);  // silent-ok: shown: the button says the copy failed
    setCopy(ok ? "copied" : "failed");
  };

  if (generated) {
    return (
      <DialogFrame title="Password reset"
        message={`The new password for ${dealer.email}. It is shown only this once: copy it now and give it to the dealer securely.`}
        actions={<>
          <DialogButton label={copy === "copied" ? "Copied" : "Copy"} onPress={() => { void copyIt(); }} testID="reset-copy" />
          <DialogButton label="Done" kind="primary" onPress={close} testID="reset-done" />
        </>}>
        <View style={[s.secret, { backgroundColor: c.inputBg, borderColor: c.border }]}>
          <Text selectable style={[s.secretText, { color: c.text }]} testID="reset-generated">{generated}</Text>
        </View>
        {copy === "failed" ? (
          <Text style={[s.note, { color: c.danger }]} role="alert" testID="reset-copy-failed">
            {"Couldn't copy it. Select the password and copy it yourself."}
          </Text>
        ) : null}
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
