/** Sign-in step two for admins and managers: a code from their authenticator app (or a recovery code), or, when
 *  they have no second factor yet, setting one up before they get in. Works on web and native. */
import { useEffect, useMemo, useState } from "react";
import { View, Text, ActivityIndicator } from "react-native";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { apiFetch } from "@/src/api";
import { spacing } from "@/src/theme";
import type { Palette } from "@/src/theme/ThemeContext";
import { useAuth, type SecondStep } from "@/src/context/AuthContext";
import { CodeField, makeMfaStyles, RecoveryCodes, TotpSetupBlock, type TotpSetup } from "./mfaUi";

/** The step's state and actions, shared with the redesign's look (SecondStepRedesign). */
export function useSecondStep(step: SecondStep, onDone: () => void) {
  const { finishSignIn } = useAuth();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [setup, setSetup] = useState<TotpSetup | null>(null);
  const [session, setSession] = useState<any>(null); // held until the recovery codes have been seen

  useEffect(() => {
    if (step.method !== "enrol") return;
    apiFetch("/api/auth/mfa/enrol/start", { method: "POST", body: JSON.stringify({ ticket: step.ticket }) })
      .then(setSetup)
      .catch((e) => setError(e?.message || "Couldn't start the set-up."));
  }, [step]);

  const submit = async () => {
    if (!code.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const path = step.method === "enrol" ? "/api/auth/mfa/enrol/confirm" : "/api/auth/mfa/verify";
      const data = await apiFetch(path, { method: "POST", body: JSON.stringify({ ticket: step.ticket, code: code.trim() }) });
      if (data.recovery_codes) setSession(data);
      else {
        await finishSignIn(data);
        onDone();
      }
    } catch (e: any) {
      setError(e?.message || "That code didn't work.");
    } finally {
      setBusy(false);
    }
  };
  const changeCode = (v: string) => { setCode(v); setError(null); };
  const savedCodes = async () => {
    await finishSignIn(session);
    onDone();
  };
  return { code, changeCode, busy, error, setup, session, submit, savedCodes };
}

export default function SecondStepForm({ step, onCancel, onDone, colors }: {
  step: SecondStep; onCancel: () => void; onDone: () => void; colors: Palette;
}) {
  const s = useMemo(() => makeMfaStyles(colors), [colors]);
  const { code, changeCode, busy, error, setup, session, submit, savedCodes } = useSecondStep(step, onDone);

  if (session) return <RecoveryCodes codes={session.recovery_codes} colors={colors} onDone={savedCodes} />;

  return (
    <View style={{ gap: spacing.md }} testID="second-step">
      {step.method === "enrol" ? (
        <>
          <Text style={s.text}>Your account needs a second sign-in step. Set up an authenticator app to continue.</Text>
          {setup ? <TotpSetupBlock setup={setup} colors={colors} /> : !error ? <ActivityIndicator color={colors.text} /> : null}
          <Text style={s.sub}>Then enter the 6-digit code it shows.</Text>
        </>
      ) : (
        <Text style={s.text}>Enter the 6-digit code from your authenticator app, or one of your recovery codes.</Text>
      )}
      <CodeField value={code} onChange={changeCode} onSubmit={submit} colors={colors} />
      {error ? <Text style={s.error} testID="mfa-error">{error}</Text> : null}
      <TouchableOpacity testID="mfa-submit" style={[s.btn, busy && { opacity: 0.6 }]} onPress={submit} disabled={busy}>
        {busy ? <ActivityIndicator color={colors.onPrimary} /> : <Text style={s.btnText}>Verify</Text>}
      </TouchableOpacity>
      <TouchableOpacity onPress={onCancel} accessibilityRole="button">
        <Text style={s.link}>Back to sign in</Text>
      </TouchableOpacity>
    </View>
  );
}
