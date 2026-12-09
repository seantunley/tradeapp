/**
 * Keeps a busy person signed in and asks an idle one first (#714). See keeperRules.ts for the rule.
 *
 * - Work (a click, a key, a touch, a scroll) is noted; while someone is working the session is renewed quietly
 *   (POST /api/auth/renew), so they never see anything.
 * - Gone quiet, with the end a few minutes away: "Stay signed in?" with a countdown. Pressing it renews. Any other
 *   work does too, and closes it.
 * - Only if the question goes unanswered until the end, and no request is still being answered, is the person signed
 *   out, with a plain reason on the sign-in screen.
 * Looked at every few seconds and again when the tab or app comes back, since a sleeping tab's timers stop.
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Modal, Platform, StyleSheet, Text, View } from "react-native";

import { apiFetch, renewSession, requestsInFlight } from "@/src/api";
import { useAuth } from "@/src/context/AuthContext";
import { TYPE } from "@/src/redesign/fonts";
import { C } from "@/src/redesign/tokens";
import { Btn } from "@/src/redesign/ui";
import { clockFrom, formatLeft, IDLE_NOTICE, nextStep, type SessionClock, type SessionInfo } from "./keeperRules";

const LOOK_EVERY_MS = 10_000;
const WEB_ACTIVITY = ["pointerdown", "keydown", "wheel", "touchstart", "scroll"] as const;

export function SessionKeeper({ children }: { children: React.ReactNode }) {
  const { user, expireSession, logout } = useAuth();
  const clock = useRef<SessionClock | null>(null);
  const lastActivity = useRef(Date.now());
  const renewing = useRef(false);
  // The question on screen: when the session ends, and whose it is (a warning left from a person who signed out is never shown to the next).
  const [warn, setWarn] = useState<{ until: number; uid: string } | null>(null);
  const [now, setNow] = useState(Date.now());
  const signedIn = !!user;
  const uid = user?.id ?? "";
  const warnUntil = warn && warn.uid === uid && signedIn ? warn.until : null;

  const take = useCallback((info: SessionInfo) => {
    clock.current = clockFrom(info, Date.now());
    setWarn(null);
  }, []);

  const renew = useCallback(async () => {
    if (renewing.current) return;
    renewing.current = true;
    try {
      const data = await apiFetch("/api/auth/renew", { method: "POST" });
      await renewSession(data?.token);
      take(data);
    } catch {
      /* a refusal (401) has already ended the session through apiFetch; any other failure is tried again at the next look */
    } finally {
      renewing.current = false;
    }
  }, [take]);

  const look = useCallback(() => {
    const c = clock.current;
    if (!c) return;
    const step = nextStep(c, Date.now(), lastActivity.current, requestsInFlight() > 0);
    if (step === "renew") void renew();
    else if (step === "end") {
      setWarn(null);
      clock.current = null;
      expireSession(IDLE_NOTICE);
    } else if (step === "warn") setWarn({ until: c.expiresAt, uid });
    else setWarn(null);
    setNow(Date.now());
  }, [renew, expireSession, uid]);

  // when signed in: learn when the session ends; when signed out: forget it
  useEffect(() => {
    clock.current = null;
    if (!signedIn) return;
    lastActivity.current = Date.now();
    let live = true;
    apiFetch("/api/auth/session").then((info: SessionInfo) => { if (live) take(info); }).catch(() => undefined);
    return () => { live = false; };
  }, [signedIn, take]);

  useEffect(() => {
    if (!signedIn) return;
    const mark = () => { lastActivity.current = Date.now(); };
    const timer = setInterval(look, LOOK_EVERY_MS);
    const subs: Array<() => void> = [];
    if (Platform.OS === "web" && typeof document !== "undefined") {
      for (const e of WEB_ACTIVITY) document.addEventListener(e, mark, true);
      const back = () => { if (document.visibilityState === "visible") look(); };
      document.addEventListener("visibilitychange", back);
      window.addEventListener("focus", look);
      subs.push(() => {
        for (const e of WEB_ACTIVITY) document.removeEventListener(e, mark, true);
        document.removeEventListener("visibilitychange", back);
        window.removeEventListener("focus", look);
      });
    }
    const app = AppState.addEventListener("change", (s) => { if (s === "active") look(); });
    subs.push(() => app.remove());
    return () => { clearInterval(timer); subs.forEach((f) => f()); };
  }, [signedIn, look]);

  // the warning's countdown
  useEffect(() => {
    if (warnUntil == null) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [warnUntil]);

  const stay = useCallback(() => {
    lastActivity.current = Date.now();
    void renew();
  }, [renew]);

  return (
    <View style={{ flex: 1 }} testID="session-keeper" onTouchStart={() => { lastActivity.current = Date.now(); }}>
      {children}
      <Modal visible={signedIn && warnUntil != null} transparent animationType="fade" onRequestClose={stay}>
        <View style={s.scrim}>
          <View style={s.card} role="alertdialog" accessibilityLabel="Signing out soon" testID="session-warning">
            <Text accessibilityRole="header" style={[TYPE.displaySm, { color: C.white }]}>Still there?</Text>
            <Text style={[TYPE.textMd, { color: C.sand }]} accessibilityLiveRegion="polite" testID="session-warning-text">
              {`You'll be signed out in ${formatLeft((warnUntil ?? now) - now)} because there has been no activity. Stay signed in to keep working.`}
            </Text>
            <View style={s.actions}>
              <Btn kind="primary" label="Stay signed in" onPress={stay} testID="session-stay" />
              <Btn label="Sign out now" onPress={() => void logout()} testID="session-signout" />
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const s = StyleSheet.create({
  scrim: { flex: 1, alignItems: "center", justifyContent: "center", padding: 16, backgroundColor: "rgba(0,0,0,0.6)" },
  card: { width: "100%", maxWidth: 440, gap: 14, padding: 22, borderRadius: 16, backgroundColor: C.ink, borderWidth: 1, borderColor: C.mist },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 10, marginTop: 6 },
});
