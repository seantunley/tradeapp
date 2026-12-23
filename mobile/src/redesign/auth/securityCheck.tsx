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
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View } from "react-native";

import { usePrefersReducedMotion } from "@/src/hooks/usePrefersReducedMotion";
import TurnstileWidget from "@/src/components/TurnstileWidget";
import { TYPE } from "../fonts";
import { C } from "../tokens";

export type SecurityCheckAction = "login" | "access_request" | "forgot_password" | "support_request";
export const TURNSTILE_HEADER = "X-Turnstile-Token";
type Surface = SecurityCheckAction | "onboarding";
type Signal = "load" | "widget" | "timeout" | "retry" | "manual" | "recovered" | "exhausted";
const delays = [1500, 4000];

function report(surface: Surface, event: Signal) {
  const base = process.env.EXPO_PUBLIC_BACKEND_URL;
  if (!base || typeof fetch !== "function") return;
  // A public, best-effort counter. Never attach a session, form contents or the widget response.
  void fetch(base + "/api/client-errors", {
    method: "POST", credentials: "omit", referrerPolicy: "no-referrer",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind: "verification", surface, event }),
  }).catch(() => undefined); // silent-ok: reporting an offline widget must not report its own failure
}

export const SLOW_MS = 1500;

function SlowCheck({ login }: { login: boolean }) {
  const reduced = usePrefersReducedMotion();
  return (
    <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
      {login && !reduced && <ActivityIndicator size="small" color="#7bf1c6" testID="login-security-spinner" />}
      <Text role="status" style={[TYPE.textSm, { color: login ? "#c5cccf" : C.sand, flexShrink: 1 }]} testID="security-check-slow">
        Verifying your connection…
      </Text>
    </View>
  );
}

export function useSecurityCheck(action: SecurityCheckAction, active = true, surface: Surface = action) {
  const siteKey = process.env.EXPO_PUBLIC_TURNSTILE_SITE_KEY || "";
  const required = Platform.OS === "web" && !!siteKey;
  const [token, setToken] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const [failures, setFailures] = useState(0);
  const [failed, setFailed] = useState(false);
  const [asked, setAsked] = useState(false);
  const [slow, setSlow] = useState(false);
  const generation = useRef(0);
  const enabled = active && required;
  const waiting = enabled && !token && !asked && !failed;
  const exhausted = failed && failures > delays.length;
  const renew = useCallback(() => {
    generation.current += 1;
    setRound(generation.current);
    setToken(null);
    setFailed(false);
    setAsked(false);
    setSlow(false);
  }, []);
  const manual = useRef(false);
  const reset = useCallback(() => {
    manual.current = false;
    setFailures(0);
    renew();
  }, [renew]);
  // Leaving a password or application screen invalidates its unspent response.
  useEffect(() => enabled ? reset : undefined, [enabled, reset]);
  const onError = useCallback((reason?: string) => {
    if (round !== generation.current) return;
    generation.current++;
    setToken(null);
    setAsked(false);
    setFailed(true);
    setFailures(failures + 1);
    report(surface, reason === "load" || reason === "timeout" ? reason : "widget");
    if (failures === delays.length) report(surface, "exhausted");
  }, [round, failures, surface]);
  useEffect(() => {
    if (!waiting) return;
    const progress = setTimeout(() => setSlow(true), SLOW_MS);
    // Stop the watchdog while the visitor is answering a visible challenge.
    const watchdog = setTimeout(() => onError("timeout"), 20000);
    return () => { clearTimeout(progress); clearTimeout(watchdog); setSlow(false); };
  }, [waiting, onError]);
  useEffect(() => {
    if (!enabled || !failed || exhausted) return;
    const timer = setTimeout(() => {
      report(surface, "retry");
      renew();
    }, delays[failures - 1]);
    return () => clearTimeout(timer);
  }, [enabled, failed, exhausted, failures, surface, renew]);
  const onVerify = useCallback((value: string) => {
    if (round !== generation.current || !value) return;
    if (failures || manual.current) report(surface, "recovered");
    manual.current = false;
    setFailures(0);
    setToken(value);
    setAsked(false);
  }, [round, failures, surface]);
  const onInteractive = useCallback(() => {
    if (round === generation.current) setAsked(true);
  }, [round]);
  const onExpire = useCallback(() => {
    if (round === generation.current) reset();
  }, [round, reset]);
  const retry = useCallback(() => {
    report(surface, "manual");
    reset();
    manual.current = true;
  }, [surface, reset]);
  const progress = !asked && !token && !exhausted && (slow || failures > 0);
  return useMemo(() => ({
    required,
    ready: active && (!required || !!token),
    headers: enabled && token ? { [TURNSTILE_HEADER]: token } : undefined,
    reset: required ? reset : () => undefined,
    widget: enabled ? (
      <View style={[asked || progress || failed ? s.box : s.unseen, action === "login" && s.loginWidget]} testID="security-check">
        {!failed && <TurnstileWidget key={round} siteKey={siteKey} action={action} theme="dark" onVerify={onVerify}
          onInteractive={onInteractive} onExpire={onExpire} onError={onError} />}
        {progress && <SlowCheck login={action === "login"} />}
        {exhausted && <Text role="alert" style={[TYPE.textSm, { color: C.sand }]} testID="security-check-error">
          We couldn’t verify your connection. Check your internet connection and try again.
        </Text>}
        {(failed || progress) && <Pressable accessibilityRole="button" onPress={retry} style={s.retry}>
          <Text style={[TYPE.textSm, { color: "#7bf1c6", fontWeight: "700" }]}>Retry</Text>
        </Pressable>}
      </View>
    ) : null,
  }), [active, required, enabled, token, round, progress, failed, exhausted, asked, siteKey, action,
    onVerify, onInteractive, onExpire, onError, reset, retry]);
}

const s = StyleSheet.create({
  // The flexible web challenge needs 300 px. Let it use the panel padding on very narrow phones.
  retry: { minHeight: 44, paddingHorizontal: 16, justifyContent: "center", alignSelf: "flex-start", backgroundColor: "#223532", borderRadius: 10 },
  loginWidget: { minWidth: 300, alignSelf: "center" },
  box: { width: "100%", gap: 8 },
  // Out of the layout, so the form's gap isn't doubled around nothing, and clipped, so a box that has just been clicked
  // never lies over the form.
  unseen: { position: "absolute", width: "100%", height: 0, overflow: "hidden" },
});
