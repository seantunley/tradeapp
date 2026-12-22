/**
 * The security check on the web app's sign-in forms (#895): sign in, request access, forgot password. A browser sends
 * a token with the form (header X-Turnstile-Token) and the server checks it once, when the form is sent. The phone app
 * has no way to make one and shows nothing. With no site key set (a local run) the check is off, and so is the server's.
 *
 * `ready` is false until the token arrives, so the screen keeps its submit button off and ignores Enter. A token is
 * good for one submit: call `reset()` after every attempt, passed or failed, to get a fresh one.
 *
 * Most people never see it (#929): the box appears only when a click is needed, as wide as the fields and dark like the
 * screen. A check that takes longer than SLOW_MS says so, so a button that is off is never unexplained.
 */
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Platform, StyleSheet, Text, View } from "react-native";

import { usePrefersReducedMotion } from "@/src/hooks/usePrefersReducedMotion";
import TurnstileWidget from "@/src/components/TurnstileWidget";
import { TYPE } from "../fonts";
import { C } from "../tokens";

export type SecurityCheckAction = "login" | "access_request" | "forgot_password" | "support_request";
export const TURNSTILE_HEADER = "X-Turnstile-Token";
const LOAD_FAILED = "The security check didn't load. Check your connection and refresh the page.";
export const SLOW_MS = 1500;

function SlowCheck({ login }: { login: boolean }) {
  const reduced = usePrefersReducedMotion();
  return (
    <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
      {login && !reduced && <ActivityIndicator size="small" color="#7bf1c6" testID="login-security-spinner" />}
      <Text role="status" style={[TYPE.textSm, { color: login ? "#c5cccf" : C.sand, flexShrink: 1 }]} testID="security-check-slow">
        Running a quick security check…
      </Text>
    </View>
  );
}

export function useSecurityCheck(action: SecurityCheckAction, active = true) {
  const siteKey = process.env.EXPO_PUBLIC_TURNSTILE_SITE_KEY || "";
  const required = Platform.OS === "web" && !!siteKey;
  const [token, setToken] = useState<string | null>(null);
  const [round, setRound] = useState(0); // a new widget (and a new challenge) each time it changes
  const [problem, setProblem] = useState<string | null>(null);
  const [asked, setAsked] = useState(false); // its box is on screen, waiting for a click
  const [slow, setSlow] = useState(false);
  const waiting = active && required && !token && !problem && !asked;
  useEffect(() => {
    if (!waiting) return;
    const t = setTimeout(() => setSlow(true), SLOW_MS);
    return () => { clearTimeout(t); setSlow(false); };
  }, [waiting, round]);
  // A click asked for is over once the check answers, expires or fails: the box goes away again, and the check that
  // follows an expired token is timed like the first one. One that needs a click asks again.
  const onVerify = useCallback((t: string) => { setToken(t); setProblem(null); setAsked(false); }, []);
  const onInteractive = useCallback(() => setAsked(true), []);
  const onExpire = useCallback(() => { setToken(null); setAsked(false); }, []);
  const onError = useCallback(() => { setToken(null); setProblem(LOAD_FAILED); setAsked(false); }, []);
  const reset = useCallback(() => {
    setToken(null);
    setProblem(null);
    setAsked(false);
    setRound((n) => n + 1);
  }, []);
  return useMemo(() => ({
    required,
    ready: active && (!required || !!token),
    headers: required && token ? { [TURNSTILE_HEADER]: token } : undefined,
    reset: required ? reset : () => undefined,
    widget: active && required ? (
      <View style={[asked || slow || problem ? s.box : s.unseen, action === "login" && s.loginWidget]} testID="security-check">
        <TurnstileWidget key={round} siteKey={siteKey} action={action} theme="dark" onVerify={onVerify} onInteractive={onInteractive}
          onExpire={onExpire} onError={onError} />
        {slow ? <SlowCheck login={action === "login"} /> : null}
        {problem ? <Text role="alert" style={[TYPE.textSm, { color: C.red }]} testID="security-check-error">{problem}</Text> : null}
      </View>
    ) : null,
  }), [active, required, token, round, problem, asked, slow, siteKey, action, onVerify, onInteractive, onExpire, onError, reset]);
}

const s = StyleSheet.create({
  // The flexible web challenge needs 300 px. Let it use the panel padding on very narrow phones.
  loginWidget: { minWidth: 300, alignSelf: "center" },
  box: { width: "100%", gap: 8 },
  // Out of the layout, so the form's gap isn't doubled around nothing, and clipped, so a box that has just been clicked
  // never lies over the form.
  unseen: { position: "absolute", width: "100%", height: 0, overflow: "hidden" },
});
