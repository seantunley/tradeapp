/**
 * Cockpit > Accounts > Applications (#724): accept an application, which creates its dealership (or adds the person to
 * an existing one, chosen by the admin or offered when the name is taken) and their dealer account in one step, or decline it with a reason.
 * When notification email is working, the server emails the applicant a link to choose their own password (#1130)
 * and returns no password. Otherwise it returns a generated password once: shown here once, with Copy, and never
 * logged or put in a toast. Declining emails the applicant a short note when email is working; the reason stays
 * internal. A late answer after the admin's session changed is dropped.
 */
import * as Clipboard from "expo-clipboard";
import { useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, Switch, Text, View } from "react-native";

import { apiFetch } from "@/src/api";
import type { Dialog } from "@/src/components/feedback/dialog";
import { DialogButton, DialogField, DialogFrame } from "@/src/components/feedback/DialogHost";
import { toast } from "@/src/components/feedback/toast";
import { authGeneration } from "@/src/context/authGeneration";
import { needsStepUp } from "@/src/features/admin-shell/ActionDialog";
import { useThemeColors } from "@/src/theme/ThemeContext";
import { DealershipPicker } from "./DealershipPicker";

export type Applicant = { id: string; dealership: string; first_name: string; surname: string; email: string; role?: string };

/** Principals and used-car managers usually run the dealership's account; sales executives don't. */
export const managerByRole = (role?: string) => role === "Dealer principal" || role === "Used car manager";

const fullName = (a: Applicant) => [a.first_name, a.surname].filter(Boolean).join(" ") || a.email;

type Accepted = {
  dealership: { id: string; name: string };
  user: { id: string; email: string; name: string };
  welcome_email?: boolean;
  password: string | null; // null when the welcome email lets them choose it
};

/** Opens the accept form. `onDone` runs once the account exists (even if the form was closed before the answer). */
export function openAcceptApplication(d: Dialog, applicant: Applicant, onDone: () => void) {
  return d.open<void>("Accept application", (close, hold) => (
    <AcceptForm applicant={applicant} close={() => close()} hold={hold} onDone={onDone} />
  ), undefined);
}

export function openDeclineApplication(d: Dialog, applicant: Applicant, onDone: () => void) {
  return d.open<void>("Decline application", (close, hold) => (
    <DeclineForm applicant={applicant} close={() => close()} hold={hold} onDone={onDone} />
  ), undefined);
}

function Toggle({ label, hint, value, set, disabled, testID }:
  { label: string; hint: string; value: boolean; set: (v: boolean) => void; disabled: boolean; testID: string }) {
  const c = useThemeColors();
  return (
    <View style={s.toggle}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ color: c.text, fontSize: 14, fontWeight: "600" }}>{label}</Text>
        <Text style={[s.note, { color: c.textSecondary }]}>{hint}</Text>
      </View>
      <Switch accessibilityLabel={label} value={value} onValueChange={set} disabled={disabled} testID={testID} />
    </View>
  );
}

function AcceptForm({ applicant, close, hold, onDone }:
  { applicant: Applicant; close: () => void; hold: (on: boolean) => void; onDone: () => void }) {
  const c = useThemeColors();
  const name = fullName(applicant);
  const [manager, setManager] = useState(managerByRole(applicant.role));
  const [cover, setCover] = useState(false);
  const [existing, setExisting] = useState<{ id: string; name: string } | null>(null);
  const [joining, setJoining] = useState(false); // into a dealership that is already here
  const [email, setEmail] = useState(applicant.email);
  const [dealership, setDealership] = useState(applicant.dealership);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Accepted | null>(null);
  const [copy, setCopy] = useState<"idle" | "copied" | "failed">("idle");
  const flight = useRef(false);
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => { shown.current = false; };
  }, []);

  const send = async () => {
    if (flight.current) return;
    flight.current = true;
    setBusy(true);
    setError(null);
    hold(true);
    const asked = authGeneration();
    try {
      const res: Accepted = await apiFetch(`/api/admin/onboarding/${encodeURIComponent(applicant.id)}/accept`, {
        method: "POST", generation: asked,
        body: JSON.stringify({ manager, cover_agent: cover,
          ...(email.trim() !== applicant.email ? { email: email.trim() } : {}),
          ...(existing ? { dealership_id: existing.id } : dealership.trim() !== applicant.dealership ? { dealership: dealership.trim() } : {}) }),
      });
      if (asked !== authGeneration()) return; // another session by now: nothing of this is shown to it
      onDone();
      if (!shown.current) {
        toast.success("Application accepted", res.password
          ? `${name} was added to ${res.dealership.name}. The password couldn't be shown because ` +
            "the form was closed: use Reset password on their page to make a new one."
          : `${name} was added to ${res.dealership.name}. A welcome email with a set-up link is queued.`);
        return;
      }
      toast.success("Application accepted", `${name} was added to ${res.dealership.name}.`);
      setDone(res);
    } catch (e: any) {
      if (asked !== authGeneration()) return;
      const taken = e?.status === 409 && e?.data?.dealership_id;
      if (taken && !existing) { setJoining(true); setExisting({ id: e.data.dealership_id, name: e.data.dealership_name }); }
      setError(taken && !existing
        ? `A dealership named ${e.data.dealership_name} already exists. Accept again to add ${name} to it, or switch that off and give the new one another name.`
        // Opened after a fresh sign-in check that has since run out. Checking again here would close this form.
        : needsStepUp(e) ? "Your sign-in check has run out. Close this and choose Accept again."
          : e?.message || "Couldn't accept the application. Try again.");
    } finally {
      flight.current = false;
      setBusy(false);
      hold(false);
    }
  };

  const copyIt = async () => {
    if (!done?.password) return;
    const ok = await Clipboard.setStringAsync(done.password).catch(() => false);  // silent-ok: shown: the button says the copy failed
    setCopy(ok ? "copied" : "failed");
  };

  if (done && !done.password) {
    return (
      <DialogFrame title="Application accepted"
        message={`${name} is now a dealer at ${done.dealership.name}. A welcome email to ${done.user.email} is queued, ` +
          "with a link to choose their password that works once and lasts 3 days. Follow it in Notifications, " +
          "Delivery log. If it doesn't arrive, use Reset password on their page to give them a password yourself."}
        actions={<DialogButton label="Done" kind="primary" onPress={close} testID="accept-done" />} />
    );
  }

  if (done) {
    return (
      <DialogFrame title="Application accepted"
        message={`${name} is now a dealer at ${done.dealership.name} and signs in as ${done.user.email} with this password. ` +
          "It is shown only this once: copy it now and give it to them privately. They can change it after signing in."}
        actions={<>
          <DialogButton label={copy === "copied" ? "Copied" : "Copy"} onPress={() => { void copyIt(); }} testID="accept-copy" />
          <DialogButton label="Done" kind="primary" onPress={close} testID="accept-done" />
        </>}>
        <View style={[s.secret, { backgroundColor: c.inputBg, borderColor: c.border }]}>
          <Text selectable style={[s.secretText, { color: c.text }]} testID="accept-password">{done.password ?? ""}</Text>
        </View>
        {copy === "failed" ? (
          <Text style={[s.note, { color: c.danger }]} role="alert">{"Couldn't copy it. Select the password and copy it yourself."}</Text>
        ) : null}
      </DialogFrame>
    );
  }

  return (
    <DialogFrame title="Accept application"
      message={existing
        ? `Adds ${name} to the existing dealership ${existing.name} as a dealer. Its own details stay as they are.`
        : joining ? `Adds ${name} as a dealer to the dealership you choose. No dealership is created.`
        : `Creates a dealership from this application, and a dealer account for ${name}. Correct a mistyped email or name here first.`}
      actions={<>
        <DialogButton label="Cancel" kind="cancel" onPress={close} disabled={busy} testID="accept-cancel" />
        <DialogButton label={busy ? "Accepting…" : existing ? "Add to " + existing.name : "Accept"} kind="primary"
          onPress={() => { void send(); }} disabled={busy || !email.trim() || (joining ? !existing : !dealership.trim())} testID="accept-confirm" />
      </>}>
      <DialogField label="Email (their sign-in, and where the link goes)" value={email} maxLength={254} editable={!busy}
        keyboardType="email-address" onChangeText={(v) => { setEmail(v); setError(null); }} testID="accept-email" />
      <Toggle label="Add to an existing dealership" hint={`They gave the name ${applicant.dealership}.`} value={joining}
        set={(on) => { setJoining(on); setExisting(null); setError(null); }} disabled={busy} testID="accept-join" />
      {joining ? <DealershipPicker value={existing} onChange={(d) => { setExisting(d); setError(null); }} disabled={busy} />
        : <DialogField label="Dealership name" value={dealership} maxLength={120} editable={!busy} autoCapitalize="words"
        onChangeText={(v) => { setDealership(v.replace(/[\r\n]/g, " ")); setError(null); }} testID="accept-dealership" />}
      <Toggle label="Manager" hint="Manage the team's valuations and see the dealership's figures." value={manager}
        set={setManager} disabled={busy} testID="accept-manager" />
      <Toggle label="Give Cover" hint="Give cover on other dealerships' cars for this dealership." value={cover}
        set={setCover} disabled={busy} testID="accept-cover" />
      <Text style={[s.note, { color: c.textSecondary }]}>
        When email is set up, they get a welcome email with a link to choose their password. If it is not, you get a
        password to give them. Their details and permissions can be changed later on their page.
      </Text>
      {error ? <Text style={[s.note, { color: c.danger }]} role="alert" testID="accept-error">{error}</Text> : null}
    </DialogFrame>
  );
}

function DeclineForm({ applicant, close, hold, onDone }:
  { applicant: Applicant; close: () => void; hold: (on: boolean) => void; onDone: () => void }) {
  const c = useThemeColors();
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const flight = useRef(false);

  const send = async () => {
    if (flight.current) return;
    if (!reason.trim()) { setError("Give a reason. It is kept with the application."); return; }
    flight.current = true;
    setBusy(true);
    setError(null);
    hold(true);
    const asked = authGeneration();
    try {
      const res: { applicant_emailed?: boolean } = await apiFetch(
        `/api/admin/onboarding/${encodeURIComponent(applicant.id)}/decline`,
        { method: "POST", generation: asked, body: JSON.stringify({ reason: reason.trim() }) });
      if (asked !== authGeneration()) return;
      onDone();
      toast.success("Application declined", res?.applicant_emailed
        ? `${applicant.dealership} was declined. A short note to ${fullName(applicant)}, without your reason, is queued.`
        : `${applicant.dealership} was declined. Email isn't set up, so let them know yourself.`);
      close();
    } catch (e: any) {
      if (asked === authGeneration()) setError(e?.message || "Couldn't decline the application. Try again.");
    } finally {
      flight.current = false;
      setBusy(false);
      hold(false);
    }
  };

  return (
    <DialogFrame title="Decline application"
      message={`Declines ${applicant.dealership} (${fullName(applicant)}). Nothing is created. When email is set up, they ` +
        "get a short, polite email saying the application wasn't accepted. Your reason stays internal."}
      actions={<>
        <DialogButton label="Cancel" kind="cancel" onPress={close} disabled={busy} testID="decline-cancel" />
        <DialogButton label={busy ? "Declining…" : "Decline"} kind="destructive" onPress={() => { void send(); }} disabled={busy}
          testID="decline-confirm" />
      </>}>
      <DialogField label="Reason" value={reason} maxLength={300} editable={!busy} autoFocus autoCapitalize="sentences"
        onChangeText={(v) => { setReason(v.replace(/[\r\n]/g, " ")); setError(null); }} onSubmitEditing={() => { void send(); }}
        testID="decline-reason" />
      {error ? <Text style={[s.note, { color: c.danger }]} role="alert" testID="decline-error">{error}</Text> : null}
    </DialogFrame>
  );
}

/** "Needs information" (#724): ask the applicant a question. Their email (when email is set up) carries only a link
 * to a page with the question, where they answer once and may add documents. The application stays decidable. */
export function openRequestInfo(d: Dialog, applicant: Applicant, onDone: () => void) {
  return d.open<void>("Ask for information", (close, hold) => (
    <RequestInfoForm applicant={applicant} close={() => close()} hold={hold} onDone={onDone} />
  ), undefined);
}

function RequestInfoForm({ applicant, close, hold, onDone }:
  { applicant: Applicant; close: () => void; hold: (on: boolean) => void; onDone: () => void }) {
  const c = useThemeColors();
  const [message, setMessage] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const flight = useRef(false);

  const send = async () => {
    if (flight.current) return;
    if (!message.trim()) { setError("Write what you need from them."); return; }
    flight.current = true;
    setBusy(true);
    setError(null);
    hold(true);
    const asked = authGeneration();
    try {
      const res: { applicant_emailed?: boolean } = await apiFetch(
        `/api/admin/onboarding/${encodeURIComponent(applicant.id)}/request-info`,
        { method: "POST", generation: asked, body: JSON.stringify({ message: message.trim() }) });
      if (asked !== authGeneration()) return;
      onDone();
      toast.success("Marked as needing information", res?.applicant_emailed
        ? `${fullName(applicant)} gets an email with a link to your question. Their answer appears on the application.`
        : "Email isn't set up, so contact them yourself. The application shows as waiting for information.");
      close();
    } catch (e: any) {
      if (asked === authGeneration()) setError(e?.message || "Couldn't send the question. Try again.");
    } finally {
      flight.current = false;
      setBusy(false);
      hold(false);
    }
  };

  return (
    <DialogFrame title="Ask for information"
      message={`Asks ${fullName(applicant)} (${applicant.dealership}) for more information. They read your question on a ` +
        "private page from the emailed link, answer once and can add documents. You can still accept or decline meanwhile."}
      actions={<>
        <DialogButton label="Cancel" kind="cancel" onPress={close} disabled={busy} testID="info-cancel" />
        <DialogButton label={busy ? "Sending…" : "Send question"} kind="default" onPress={() => { void send(); }} disabled={busy}
          testID="info-confirm" />
      </>}>
      <DialogField label="What do you need?" value={message} maxLength={1000} editable={!busy} autoFocus multiline numberOfLines={4}
        autoCapitalize="sentences" onChangeText={(v) => { setMessage(v.replace(/[<>]/g, "")); setError(null); }}
        testID="info-message" />
      {error ? <Text style={[s.note, { color: c.danger }]} role="alert" testID="info-error">{error}</Text> : null}
    </DialogFrame>
  );
}

const s = StyleSheet.create({
  note: { fontSize: 13, lineHeight: 19 },
  toggle: { flexDirection: "row", alignItems: "center", gap: 12 },
  secret: { borderWidth: 1, borderRadius: 10, padding: 14 },
  secretText: { fontSize: 18, fontWeight: "700", letterSpacing: 0.5, fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }) },
});
