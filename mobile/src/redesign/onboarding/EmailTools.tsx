/** The applicant's email tools on the application (#727).
 * - EmailConfirm: when the server asks for it (ONBOARDING_EMAIL_VERIFICATION, off unless switched on), the applicant
 *   confirms their email address with a six-digit code sent to it, before the application can be sent.
 * - ContinueElsewhere: emails a link, once usable for 24 hours, to continue the application on another device. Using
 *   it moves the application there, so this device stops showing it.
 * Both save the draft first, because the server sends to the address saved in it. */
import React, { useState } from "react";
import { Text, View } from "react-native";
import { Btn, Field, Labelled } from "../ui";
import { C } from "../tokens";
import { TYPE, body } from "../fonts";
import { draftCommand, errorMessage } from "./draft";

type Common = { token: string; email: string; save: () => Promise<boolean>; disabled: boolean };

export function EmailConfirm({ token, email, verified, save, disabled, confirmed }: Common & {
  verified: boolean; confirmed: (email: string) => void }) {
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const note = (text: string, ok = true) => <Text accessibilityRole={ok ? undefined : "alert"}
    style={[TYPE.textSm, { color: ok ? C.sand : C.red }]}>{text}</Text>;

  async function send() {
    if (busy || disabled) return;
    setBusy(true); setMessage(null);
    try {
      if (!(await save())) return;
      await draftCommand({ action: "send_code", token });
      setSent(true); setCode("");
      setMessage({ ok: true, text: `We've emailed a code to ${email.trim()}. It lasts 15 minutes.` });
    } catch (e) { setMessage({ ok: false, text: errorMessage(e) }); }
    finally { setBusy(false); }
  }
  async function check() {
    if (busy || disabled || code.length !== 6) return;
    setBusy(true); setMessage(null);
    try {
      const d = await draftCommand({ action: "verify_email", token, code });
      confirmed(d.verified_email || "");
      setSent(false); setCode("");
    } catch (e) { setMessage({ ok: false, text: errorMessage(e) }); }
    finally { setBusy(false); }
  }

  return <View testID="ob-email-confirm" style={{ borderWidth: 1, borderColor: verified ? C.green : C.mist, borderRadius: 10,
    padding: 14, gap: 10 }}>
    <Text style={[TYPE.textMd, body(600), { color: C.white }]}>{verified ? "Email address confirmed" : "Confirm your email address"}</Text>
    {verified ? note(`${email.trim()} is confirmed. If you change it, confirm the new address too.`)
      : note("We email you a six-digit code to make sure this address reaches you. You need it before you can send the application.")}
    {!verified && sent && <Labelled label="Code from the email" labelStyle={{ ...body(600), color: C.white }}>
      <Field value={code} maxLength={6} keyboardType="number-pad" textContentType="oneTimeCode" autoComplete="one-time-code"
        editable={!busy && !disabled} onChangeText={(v) => setCode(v.replace(/\D/g, ""))} onSubmitEditing={() => { void check(); }}
        style={{ backgroundColor: "#101315", borderRadius: 9, minHeight: 44, paddingLeft: 13, letterSpacing: 4 }}
        testID="ob-email-code" />
    </Labelled>}
    {!verified && <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      {sent && <Btn small kind="primary" label={busy ? "Checking…" : "Confirm"} disabled={busy || disabled || code.length !== 6}
        onPress={() => { void check(); }} testID="ob-email-check" />}
      <Btn small label={busy && !sent ? "Sending…" : sent ? "Send a new code" : "Email me a code"} disabled={busy || disabled || !email.trim()}
        onPress={() => { void send(); }} testID="ob-email-send" />
    </View>}
    {message ? note(message.text, message.ok) : null}
  </View>;
}

export function ContinueElsewhere({ token, email, save, disabled }: Common) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  async function send() {
    if (busy || disabled) return;
    setBusy(true); setMessage(null);
    try {
      if (!(await save())) return;
      await draftCommand({ action: "send_link", token });
      setMessage({ ok: true, text: `We've emailed a link to ${email.trim()}. Open it on the other device within 24 hours. ` +
        "It works once, and the application then moves to that device." });
    } catch (e) { setMessage({ ok: false, text: errorMessage(e) }); }
    finally { setBusy(false); }
  }
  return <View style={{ gap: 6, alignItems: "flex-start" }}>
    <Btn small kind="link" label={busy ? "Sending…" : "Continue on another device"} disabled={busy || disabled || !email.trim()}
      onPress={() => { void send(); }} testID="ob-continue-elsewhere" />
    {message ? <Text accessibilityRole={message.ok ? undefined : "alert"}
      style={[TYPE.textSm, { color: message.ok ? C.sand : C.red }]}>{message.text}</Text> : null}
  </View>;
}
