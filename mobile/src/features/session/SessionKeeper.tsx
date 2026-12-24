/**
 * Keeps a busy person signed in and asks an idle one first (#714). See keeperRules.ts for the rule.
 *
 * - Work (a click, a key, a touch, a scroll, a change sent to the server) is noted; while someone is working the session
 *   is renewed quietly (POST /api/auth/renew, at most about once a minute), so they never see anything.
 * - Gone quiet, with the end a few minutes away: "Stay signed in?" with a countdown. Pressing it renews. Any other
 *   work does too, and closes it.
 * - Only if the question goes unanswered until the end, and no change is still being answered, is the person signed
 *   out, with a plain reason on the sign-in screen.
 * Looked at every few seconds and again when the tab or app comes back, since a sleeping tab's timers stop.
 *
 * The screen has a deadline from its first moment: the idle window that came with the sign-in, counted from the last work.
 * The server's own end (GET /api/auth/session) refines it. If that can't be read, or is being read again after a change of
 * sign-in, the deadline already set stands: the person is still warned and signed out on time (review of PR #717).
 *
 * Hardening (the review of PR #717): a renewal or read that was asked
 * for one sign-in is dropped if the person has signed out, in again or switched since (auth generation); and a
 * browser's tabs share one clock (sharedClock.ts), so a quiet tab never warns or ends a session another tab is working in.
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Keyboard, Modal, Platform, StyleSheet, Text, View } from "react-native";

import { apiFetch, prepareAccessOnResume, renewSession, requestsInFlight, setSessionFamily, storedToken } from "@/src/api";
import { useAuth } from "@/src/context/AuthContext";
import { authGeneration, bumpAuthGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";
import { TYPE } from "@/src/redesign/fonts";
import { C } from "@/src/redesign/tokens";
import { Btn } from "@/src/redesign/ui";
import { lastActivityAt, markActivity } from "./activity";
import { clockFrom, formatLeft, idleEnd, IDLE_NOTICE, merge, nextStep, readAgainAfter, SHORTEST_WINDOW, SIGNED_OUT_ELSEWHERE, type SessionClock, type SessionInfo } from "./keeperRules";
import { readShared, SHARED_KEY, writeShared } from "./sharedClock";
import { takeClock } from "./startClock";

const LOOK_EVERY_MS = 10_000;
/** A renewal that did not take is tried again no sooner than this (the pressed "Stay signed in" is never held back). */
const RETRY_AFTER_MS = 30_000;
const WEB_ACTIVITY = ["pointerdown", "keydown", "wheel", "touchstart", "scroll"] as const;

export function SessionKeeper({ children }: { children: React.ReactNode }) {
  const { user, expireSession, logout } = useAuth();
  const clock = useRef<SessionClock | null>(null); // set from the moment someone is signed in: never empty while a screen is open
  const known = useRef(false); // the clock is the server's answer for this sign-in, not only the window it came with
  const reads = useRef({ tries: 0, next: 0 }); // asking for that answer: how often since the last one, and when next
  const lastRenew = useRef(0);
  const lastTry = useRef(0);
  const ended = useRef(false); // this keeper signed the person out: nothing more to ask until the next sign-in
  const family = useRef<string | null>(null); // the server's id for this sign-in: what the tabs' shared clock is keyed on
  // The generation each call was made under, so a new sign-in is never held off by an old call still on its way.
  const renewing = useRef<number | null>(null);
  // The question on screen: when the session ends, and whose it is (a warning left from a person who signed out is never shown to the next).
  const [warn, setWarn] = useState<{ until: number; uid: string } | null>(null);
  const [now, setNow] = useState(0);
  const uid = user?.id ?? "";
  const signedIn = !!user;
  const { idle_seconds: idleS, warn_seconds: warnS } = user?.session_window ?? SHORTEST_WINDOW;
  const warnUntil = warn && warn.uid === uid && signedIn ? warn.until : null;

  /** Takes the server's answer, unless the person has signed out, in again or switched since it was asked for. Its end is
   *  counted from when it was `asked` for, so an answer that took long to arrive never adds that time. */
  const adopt = useCallback((info: SessionInfo, gen: number, asked: number, renewed = false): boolean => {
    if (gen !== authGeneration()) return false;
    if (info.user_id && uid && info.user_id !== uid) {
      // The sign-in the browser's tabs share now belongs to someone else (they signed in in another tab): this tab's
      // screen is the old person's and must not keep acting under the new one's token. Start again as the new person.
      if (Platform.OS === "web" && typeof window !== "undefined") window.location.reload();
      return false;
    }
    const changed = !!info.family && !!family.current && info.family !== family.current;
    clock.current = clockFrom(info, asked);
    known.current = true;
    reads.current = { tries: 0, next: 0 };
    family.current = info.family ?? null;
    setSessionFamily(family.current);  // the server's id for this sign-in: named on every change this screen sends
    if (renewed) lastRenew.current = asked;
    // The tabs' shared record names another sign-in than the one the server has just confirmed: put it right, or every look
    // would ask again.
    const told = readShared();
    if (uid && told && told.uid === uid && told.family !== family.current) {
      writeShared({ uid, family: family.current, expiresAt: clock.current.expiresAt, lastRenew: lastRenew.current, lastActivity: Math.max(told.lastActivity, lastActivityAt()) });
    }
    // The same person signed in again in another window and this tab now holds that sign-in: whatever was open under the
    // old one (a confirmation, a form's pending save) is stale.
    // A form they left open can still be saved (#1499), when the server names them.
    if (changed) bumpAuthGeneration({ samePerson: !!uid && info.user_id === uid });
    return true;
  }, [uid]);

  /** Asks the server when the session ends. The next try is set before asking, so one that fails and one that is never
   *  answered are the same: asked again later, less and less often. The screen's deadline doesn't wait for it. */
  const learn = useCallback(async () => {
    const gen = authGeneration();
    const asked = Date.now();
    if (asked < reads.current.next) return;
    const tries = reads.current.tries + 1;
    reads.current = { tries, next: asked + readAgainAfter(tries) };
    try {
      const info = await apiFetch("/api/auth/session", { generation: gen });
      if (!known.current) adopt(info, gen, asked); // a late answer never replaces a newer one
    } catch { /* silent-ok: not known yet; a 401 has already ended the session through apiFetch */ }
  }, [adopt]);

  const renew = useCallback(async () => {
    const gen = authGeneration();
    if (renewing.current === gen) return;
    renewing.current = gen;
    const sent = Date.now();
    lastTry.current = sent;
    const once = async () => {
      const before = await storedToken();  // the token this renewal is made from: left alone if another tab replaced it since
      const data = await apiFetch("/api/auth/renew", { method: "POST", generation: gen });
      if ((await renewSession(data?.token, gen, before)) && adopt(data, gen, sent, true)) setWarn(null); // renewed: the question closes
    };
    try {
      // One renewal at a time across the browser's tabs: a tab that finds another one already renewing leaves it to that one
      // (it reads the result from the shared clock at its next look).
      const locks = Platform.OS === "web" && typeof navigator !== "undefined" ? (navigator as any).locks : undefined;
      if (locks?.request) await locks.request("tradeapp-renew", { ifAvailable: true }, async (lock: unknown) => { if (lock) await once(); });
      else await once();
    } catch { /* silent-ok: a 401 has already ended the session through apiFetch; anything else is tried at the next look */ } finally {
      if (renewing.current === gen) renewing.current = null;
    }
  }, [adopt]);

  /** `publish` false: another tab has just told this one something, so it only listens. Writing back would wake that tab
   *  again, and the two would answer each other (review of PR #717). */
  const look = useCallback((publish = true, foreground = false) => {
    if (ended.current) return;
    if (!clock.current || !uid) return; // nobody is signed in
    // the other tabs of this browser: whoever renewed or worked last speaks for all of them
    const told = readShared();
    const m = merge({ uid, family: family.current, clock: clock.current, lastRenew: lastRenew.current, lastActivity: lastActivityAt() }, told, Date.now());
    if (m.otherPerson) {
      // someone else signed in in another tab and the browser's token is theirs now: this screen is the old person's and
      // must not write its clock back or send anything under the new token. Start again as whoever is signed in.
      if (Platform.OS === "web" && typeof window !== "undefined") window.location.reload();
      return;
    }
    const c = m.clock ?? clock.current;
    clock.current = c;
    lastRenew.current = m.lastRenew;
    markActivity(m.lastActivity);
    if (m.relearn) known.current = false; // another sign-in of this person now holds the shared token
    if (!known.current) void learn();     // asked for beside the deadline below, never instead of it
    const t = Date.now();
    const step = nextStep(c, t, lastActivityAt(), lastRenew.current, requestsInFlight() > 0);
    if (step === "renew") {
      setWarn(null);
      if (!m.relearn && t - lastTry.current >= RETRY_AFTER_MS) void renew(); // (never with another sign-in's token)
    } else if (step === "end") {
      setWarn(null);
      ended.current = true;
      clock.current = null;
      expireSession(IDLE_NOTICE); // (endSession clears the tabs' shared clock)
    } else if (step === "warn") {
      // The clock ticks in refs. Only a visible warning needs a render on a timer or another tab's update.
      setNow(t);
      setWarn({ until: idleEnd(c, lastActivityAt(), lastRenew.current), uid });
    } else {
      setWarn(null);
      if (foreground && known.current && !m.relearn && renewing.current === null &&
          idleEnd(c, lastActivityAt(), lastRenew.current) > t) void prepareAccessOnResume();
    }
    if (publish && clock.current) {
      const own = { uid, family: family.current, expiresAt: clock.current.expiresAt, lastRenew: lastRenew.current };
      // Not yet confirmed by the server: pass on only the person's work, and leave a better informed tab's record as it is.
      const said = known.current ? own : told?.uid === uid ? told : { ...own, family: null };
      writeShared({ uid, family: said.family, expiresAt: said.expiresAt, lastRenew: said.lastRenew, lastActivity: lastActivityAt() });
    }
  }, [renew, learn, expireSession, uid]);

  /** Work, unless the time had already run out (a computer that slept with this page in front): then the first click back
   *  finds the session ended, it doesn't quietly revive it. */
  const work = useCallback(() => {
    const c = clock.current;
    if (c && requestsInFlight() === 0 && Date.now() >= idleEnd(c, lastActivityAt(), lastRenew.current)) look();
    else markActivity();
  }, [look]);

  // when signed in (or as someone else): a deadline at once, then the server's; when signed out: forget it
  useEffect(() => {
    clock.current = null;
    ended.current = false;
    known.current = false;
    family.current = null;
    reads.current = { tries: 0, next: 0 };
    if (!uid) return;
    markActivity();
    lastRenew.current = lastActivityAt(); // a sign-in or a page load is work, but the session is fresh enough: no renewal yet
    clock.current = { expiresAt: lastActivityAt() + idleS * 1000, idleMs: idleS * 1000, warnMs: warnS * 1000 };
    const start = takeClock(uid, authGeneration(), idleS, warnS);
    if (start && adopt(start.info, start.generation, start.asked)) {
      // A restored session can already be inside its warning period.
      if (clock.current.expiresAt - Date.now() <= warnS * 1000) look();
    } else void learn();
    // Whenever the credentials change under it (a new sign-in, another dealership) the server is asked again at once. The
    // deadline, and a question already on screen, stay as they are until it answers.
    const stop = subscribeAuthGeneration(() => {
      if (ended.current) return;
      known.current = false;
      // This tab's own new sign-in (confirming with a passkey starts one) is already a change of generation: forget the old
      // one, so learning its id isn't taken for a second change, which would drop what the person is doing just now (#725).
      family.current = null;
      reads.current = { tries: 0, next: 0 };
      void learn();
    });
    return () => { stop(); setWarn(null); };
  }, [uid, learn, idleS, warnS, adopt, look]);

  useEffect(() => {
    if (!signedIn) return;
    const now = () => look();
    const resume = () => look(true, true);
    const timer = setInterval(now, LOOK_EVERY_MS);
    const subs: (() => void)[] = [];
    if (Platform.OS === "web" && typeof document !== "undefined") {
      for (const e of WEB_ACTIVITY) document.addEventListener(e, work, true);
      const back = () => { if (document.visibilityState === "visible") resume(); };
      // another tab's change to the shared clock: look at once. Its removal is a sign-out in that tab (the token is gone for
      // every tab), so this one follows rather than keep showing the person a session that no longer exists.
      const shared = (e: StorageEvent) => {
        if (e.key !== SHARED_KEY && e.key !== null) return;
        if (e.newValue === null) expireSession(SIGNED_OUT_ELSEWHERE);
        else look(false);
      };
      document.addEventListener("visibilitychange", back);
      window.addEventListener("focus", back);
      window.addEventListener("storage", shared);
      subs.push(() => {
        for (const e of WEB_ACTIVITY) document.removeEventListener(e, work, true);
        document.removeEventListener("visibilitychange", back);
        window.removeEventListener("focus", back);
        window.removeEventListener("storage", shared);
      });
    } else {
      // a phone: typing shows and hides the keyboard, and every change saved counts too (src/api.ts)
      for (const e of ["keyboardDidShow", "keyboardDidHide"] as const) {
        const k = Keyboard.addListener(e, work);
        subs.push(() => k.remove());
      }
    }
    const app = AppState.addEventListener("change", (s) => { if (s === "active") resume(); });
    subs.push(() => app.remove());
    return () => { clearInterval(timer); subs.forEach((f) => f()); };
  }, [signedIn, look, work, expireSession]);

  // the warning's countdown
  useEffect(() => {
    if (warnUntil == null) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [warnUntil]);

  const stay = useCallback(() => {
    work();
    if (!clock.current) return; // it had already run out
    setWarn(null);
    void renew();
  }, [work, renew]);

  return (
    <View style={{ flex: 1 }} testID="session-keeper" onTouchStart={work}>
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
