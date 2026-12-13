/** Sign-in step two for admins and managers: a code from their authenticator app (or a recovery code), or, when
 *  they have no second factor yet, setting one up before they get in. Works on web and native. */
import { useEffect, useMemo, useRef, useState } from "react";
import { View, Text } from "react-native";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { apiFetch } from "@/src/api";
import { spacing } from "@/src/theme";
import type { Palette } from "@/src/theme/ThemeContext";
import { useAuth, type SecondStep } from "@/src/context/AuthContext";
import { CodeField, makeMfaStyles, RecoveryCodes, TotpSetupBlock, type TotpSetup } from "./mfaUi";

/**
 * The step's state and actions, shared with the redesign's look (SecondStepRedesign). One request at a time, however
 * it is started (Enter and a tap in the same frame): the guard is a ref, set before any await. Each attempt has a
 * number, moved on when the step changes, the form goes away or the user backs out, so a late reply to an older
 * attempt (a set-up, a verify, the recovery codes) changes nothing and never signs anyone in. Backing out is fenced
 * off only while a sign-in is being committed (review of #403).
 */
export function useSecondStep(step: SecondStep, onDone: () => void, onCancel: () => void) {
  const { finishSignIn } = useAuth();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [setup, setSetup] = useState<TotpSetup | null>(null);
  const [session, setSession] = useState<any>(null); // held until the recovery codes have been seen
  const attempt = useRef(0);
  const inFlight = useRef(false);
  const committing = useRef(false);

  useEffect(() => {
    const gen = ++attempt.current;
    inFlight.current = false; // the screens mount a fresh form for a new ticket, so no state needs resetting here
    if (step.method === "enrol") {
      apiFetch("/api/auth/mfa/enrol/start", { method: "POST", body: JSON.stringify({ ticket: step.ticket }) })
        .then((s) => { if (gen === attempt.current) setSetup(s); })
        .catch((e) => { if (gen === attempt.current) setError(e?.message || "Couldn't start the set-up."); });
    }
    return () => { attempt.current++; };
  }, [step]);

  /** Run one request for the current attempt; nothing it returns lands once the attempt has moved on. */
  const once = async (work: (gen: number) => Promise<void>, fallback: string) => {
    if (inFlight.current) return;
    const gen = attempt.current;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      await work(gen);
    } catch (e: any) {
      if (gen === attempt.current) setError(e?.message || fallback);
    } finally {
      if (gen === attempt.current) { inFlight.current = false; setBusy(false); }
    }
  };
  const finish = async (data: any, gen: number) => {
    if (gen !== attempt.current) return;
    committing.current = true;
    try { await finishSignIn(data); } finally { committing.current = false; }
    if (gen === attempt.current) onDone();
  };

  const submit = () => {
    if (!code.trim()) return Promise.resolve();
    return once(async (gen) => {
      const path = step.method === "enrol" ? "/api/auth/mfa/enrol/confirm" : "/api/auth/mfa/verify";
      const data = await apiFetch(path, { method: "POST", body: JSON.stringify({ ticket: step.ticket, code: code.trim() }) });
      if (gen !== attempt.current) return;
      if (data.recovery_codes) setSession(data);
      else await finish(data, gen);
    }, "That code didn't work.");
  };
  const savedCodes = () => once((gen) => finish(session, gen), "Couldn't finish signing in. Please try again.");
  const cancel = () => {
    if (committing.current) return; // the sign-in is being committed: it finishes first
    attempt.current++;
    inFlight.current = false;
    setBusy(false);
    onCancel();
  };
  const changeCode = (v: string) => { setCode(v); setError(null); };
  return { code, changeCode, busy, error, setup, session, submit, savedCodes, cancel };
}

export default function SecondStepForm({ step, onCancel, onDone, colors }: {
  step: SecondStep; onCancel: () => void; onDone: () => void; colors: Palette;
}) {
  const s = useMemo(() => makeMfaStyles(colors), [colors]);
  const { code, changeCode, busy, error, setup, session, submit, savedCodes, cancel } = useSecondStep(step, onDone, onCancel);

  if (session) {
    return (
      <View style={{ gap: spacing.md }}>
        <RecoveryCodes codes={session.recovery_codes} colors={colors} onDone={savedCodes} />
        {error ? <Text style={s.error} testID="mfa-error">{error}</Text> : null}
      </View>
    );
  }

  return (
    <View style={{ gap: spacing.md }} testID="second-step">
      {step.method === "enrol" ? (
        <>
          <Text style={s.text}>Your account needs a second sign-in step. Set up an authenticator app to continue.</Text>
          {setup ? <TotpSetupBlock setup={setup} colors={colors} /> : !error ? <TradeAppLoading color={colors.text} /> : null}
          <Text style={s.sub}>Then enter the 6-digit code it shows.</Text>
        </>
      ) : (
        <Text style={s.text}>Enter the 6-digit code from your authenticator app, or one of your recovery codes.</Text>
      )}
      <CodeField value={code} onChange={changeCode} onSubmit={submit} colors={colors} />
      {error ? <Text style={s.error} testID="mfa-error">{error}</Text> : null}
      <TouchableOpacity testID="mfa-submit" style={[s.btn, busy && { opacity: 0.6 }]} onPress={submit} disabled={busy}>
        {busy ? <TradeAppLoading color={colors.onPrimary} /> : <Text style={s.btnText}>Verify</Text>}
      </TouchableOpacity>
      <TouchableOpacity onPress={cancel} accessibilityRole="button" testID="mfa-back">
        <Text style={s.link}>Back to sign in</Text>
      </TouchableOpacity>
    </View>
  );
}
