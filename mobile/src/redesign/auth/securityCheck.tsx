/**
 * The security check on the web app's sign-in forms (#895): sign in, request access, forgot password. A browser sends
 * a token with the form (header X-Turnstile-Token) and the server checks it once, when the form is sent. The phone app
 * has no way to make one and shows nothing. With no site key set (a local run) the check is off, and so is the server's.
 *
 * `ready` is false until the token arrives, so the screen keeps its submit button off and ignores Enter. A token is
 * good for one submit: call `reset()` after every attempt, passed or failed, to get a fresh one.
 */
import React, { useCallback, useMemo, useState } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";

import TurnstileWidget from "@/src/components/TurnstileWidget";
import { TYPE } from "../fonts";
import { C } from "../tokens";

export type SecurityCheckAction = "login" | "access_request" | "forgot_password";
export const TURNSTILE_HEADER = "X-Turnstile-Token";
const LOAD_FAILED = "The security check didn't load. Check your connection and refresh the page.";

export function useSecurityCheck(action: SecurityCheckAction) {
  const siteKey = process.env.EXPO_PUBLIC_TURNSTILE_SITE_KEY || "";
  const required = Platform.OS === "web" && !!siteKey;
  const [token, setToken] = useState<string | null>(null);
  const [round, setRound] = useState(0); // a new widget (and a new challenge) each time it changes
  const [problem, setProblem] = useState<string | null>(null);
  const onVerify = useCallback((t: string) => { setToken(t); setProblem(null); }, []);
  const onExpire = useCallback(() => setToken(null), []);
  const onError = useCallback(() => { setToken(null); setProblem(LOAD_FAILED); }, []);
  const reset = useCallback(() => {
    setToken(null);
    setProblem(null);
    setRound((n) => n + 1);
  }, []);
  return useMemo(() => ({
    required,
    ready: !required || !!token,
    headers: required && token ? { [TURNSTILE_HEADER]: token } : undefined,
    reset: required ? reset : () => undefined,
    widget: required ? (
      <View style={s.box} testID="security-check">
        <TurnstileWidget key={round} siteKey={siteKey} action={action} theme="auto" onVerify={onVerify} onExpire={onExpire} onError={onError} />
        {problem ? <Text role="alert" style={[TYPE.textSm, { color: C.red }]} testID="security-check-error">{problem}</Text> : null}
      </View>
    ) : null,
  }), [required, token, round, problem, siteKey, action, onVerify, onExpire, onError, reset]);
}

const s = StyleSheet.create({
  box: { alignItems: "flex-start", gap: 8 },
});
