import React, { createContext, useContext, useEffect, useMemo, useRef, useState, useCallback } from "react";
import { useLoadOnOpen } from "@/src/hooks/useLoadOnOpen";
import { AppState, Platform } from "react-native";
import * as Notifications from "expo-notifications";
import { storage } from "@/src/utils/storage";
import { apiFetch, endSession, keepSession, setUnauthorizedHandler, storedToken, setActingDealership } from "@/src/api";
import { authGeneration } from "./authGeneration";
import { isHelpdesk, type DeskRole } from "@/src/navigation/helpdesk";
import { launchRead } from "@/src/features/session/launch";
import { applyStart, type Start } from "@/src/features/session/start";
import { endScanSession } from "@/src/features/scan/discScan";
import { clearPendingPush } from "@/src/features/notifications/pushOpen";
import { dropUnfinished, holdUnfinished } from "@/src/features/session/unfinished";
import { offline } from "@/src/utils/connection";
import { getPasskey } from "@/src/utils/webauthn";
import { answerOffer } from "@/src/features/auth/passkeyOffer";
import { PUSH_DEVICE_KEY, PUSH_SECRET_KEY, syncWebPush, unsubscribeWebPush } from "@/src/pwa/webPush";

export { warmSession } from "@/src/features/session/launch";

export type User = {
  id: string;
  email: string;
  name?: string | null;
  role: "dealer" | "admin" | "regional_manager" | DeskRole;
  capabilities?: { dealer_directory_read: boolean; dealer_directory_write: boolean; hierarchy_manage: boolean; read_only: boolean };
  active?: boolean;
  is_pricing_agent?: boolean; // legacy: manager or cover agent
  is_manager?: boolean;
  is_cover_agent?: boolean;
  dealer_info?: { first_name: string; last_name: string; phone: string; job_title?: string | null };
  company_info?: { company_name: string; company_address: string };
  profile_pic?: string | null;
  cover_photo?: string | null;
  dealership_id?: string | null;
  referral_code?: string | null;
  /** How long this person may sit idle (seconds), so an open screen has a deadline from its first moment (#714). */
  session_window?: { idle_seconds: number; warn_seconds: number };
  referred_by?: string | null;
  /** `province` is set by admin; the dealership's cars show it (#211). */
  dealership?: { id: string; name: string; address?: string; active?: boolean; province?: string | null } | null;
  // Dealer groups: a group manager's dealerships (home first), and the group for the switcher.
  dealership_ids?: string[];
  dealer_group?: { id: string; name: string | null; dealerships: { id: string; name: string; province?: string | null }[] } | null;
};

/** Admins and managers: the password was right, but a code (or setting up an authenticator app) comes next. */
export type SecondStep = { method: "totp" | "enrol"; ticket: string };
/** A finished sign-in from the server. `passkey_offer`: this sign-in may be offered a passkey (#1308). */
export type SignedIn = { token: string | null; user: User; passkey_offer?: boolean; start?: Start };

type AuthContextType = {
  user: User | null;
  loading: boolean;
  /** This device holds a sign-in, but the server couldn't be asked about it when the app opened (#1499). Asked again by
   *  itself until it answers. */
  unreachable: boolean;
  retryStart: () => Promise<void>;
  /** Leave the kept sign-in alone and show the sign-in screen. */
  signInInstead: () => void;
  /** Why the app was signed out (the server's reason), shown on the sign-in screen. */
  notice: string | null;
  /** Null when signed in; a SecondStep when a code is needed first. `headers`: extra request headers, the web
   *  sign-in form's security check token (#895). */
  login: (email: string, password: string, headers?: Record<string, string>) => Promise<SecondStep | null>;
  passkeyLogin: () => Promise<void>;
  /** Store a session the server issued (after the code step) and enter the app. */
  finishSignIn: (data: SignedIn, withPasskey?: boolean) => Promise<void>;
  /** The server said this sign-in may be offered a passkey (`passkey_offer`, #1308): the app may offer to set one up. */
  passkeyOffer: boolean;
  endPasskeyOffer: () => void;
  register: (payload: any) => Promise<void>;
  logout: () => Promise<void>;
  /** The session ended without the person choosing it (idle, after the warning): back to the sign-in screen with the
   *  reason. The same ending as a 401 mid-use. */
  expireSession: (reason: string) => void;
  refreshUser: () => Promise<void>;
};

const KEPT = "Your unfinished valuation is kept: sign in on this screen and open New valuation to continue.";
/** The reason for the sign-in screen; an unfinished valuation is kept first, and the reason says so. */
const endedNotice = (reason?: string | null) => [reason, holdUnfinished() ? KEPT : null].filter(Boolean).join(" ") || null;

const AuthContext = createContext<AuthContextType>({} as AuthContextType);

const PENDING_RELEASE_KEY = "app.push.pending_release";
/** On a connection that hangs, a release is given up after this long: it is kept, and tried again at the next launch. */
const RELEASE_MAX_MS = 8_000;
/** The same for a device registered without a secret (an older app), which can only be released before the session ends. */
const OLD_RELEASE_MAX_MS = 3_000;

/** Stop this device getting any account's notifications. Uses the device secret issued at registration, not the
 *  session, so it still works after the session expired (e.g. logged out offline, retried days later). True only
 *  when the server answered (#37 RR-7). */
async function releaseDevice(deviceToken: string, deviceSecret: string): Promise<boolean> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), RELEASE_MAX_MS);
  try {
    const res = await fetch(`${process.env.EXPO_PUBLIC_BACKEND_URL || ""}/api/push/release`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ device_token: deviceToken, device_secret: deviceSecret }),
      signal: stop.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

let releasing: Promise<boolean> | null = null;
/** Release the device that was signed out here, and at launch one whose release failed then (e.g. offline). True when
 *  there was one. The server gives a new secret at each registration, so an answer that comes late never releases the
 *  person who signed in since. */
const releasePendingPush = () => (releasing ??= releaseKept().finally(() => { releasing = null; }));

/** Stop notifications on this device: at sign-out, so a shared phone stops receiving the previous user's, and from Turn
 *  off in Profile (#1613). Uses the token and secret remembered at registration, whatever the permission or the session
 *  is now. It is written down first and sent while the sign-out carries on (#1499): on a connection that hangs, the
 *  account must not stay open on screen. If it can't be done now, it is retried at the next launch. A browser (#178) is
 *  also unsubscribed, so nothing more arrives in it. */
export async function releaseThisDevice(): Promise<void> {
  const deviceToken = await storage.secureGet<string>(PUSH_DEVICE_KEY, "");
  const deviceSecret = await storage.secureGet<string>(PUSH_SECRET_KEY, "");
  if (deviceToken && deviceSecret) {
    await storage.secureSet(PENDING_RELEASE_KEY, JSON.stringify({ deviceToken, deviceSecret }));
    void releasePendingPush();
  } else if (deviceToken) {
    // Registered by an older app version (no secret yet): release with the session while it is still valid.
    await Promise.race([
      apiFetch("/api/unregister-push", { method: "POST", body: JSON.stringify({ device_token: deviceToken }) })
        .catch(() => undefined),  // silent-ok: apiFetch reports a failed request; the server releases the old device with the session
      new Promise((r) => setTimeout(r, OLD_RELEASE_MAX_MS)),
    ]);
  }
  await storage.secureRemove(PUSH_DEVICE_KEY);
  await storage.secureRemove(PUSH_SECRET_KEY);
  if (Platform.OS === "web") void unsubscribeWebPush();
}

/** Bind this device to the person signed in, at every sign-in and start: the server stops sending to one that hasn't
 *  registered for 30 days. Also from Settings, once a phone allows notifications there. */
export async function registerForPush(): Promise<void> {
  await releasing;  // never register a shared device before the last person's release was tried
  // Web: never prompts here (a browser asks only after a tap: the banner or Profile). A browser that already
  // allowed notifications moves to the user now signed in (#178).
  if (Platform.OS === "web") return syncWebPush();
  try {
    const { status } = await Notifications.requestPermissionsAsync();
    if (status !== "granted") return;
    const tokenResp = await Notifications.getDevicePushTokenAsync();
    const res = await apiFetch("/api/register-push", {
      method: "POST",
      body: JSON.stringify({ platform: Platform.OS, device_token: tokenResp.data }),
    });
    // Remembered so logout can release the device even if notification permission is turned off later, and
    // without needing the session (the secret proves it is this device).
    await storage.secureSet(PUSH_DEVICE_KEY, tokenResp.data);
    if (res?.device_secret) await storage.secureSet(PUSH_SECRET_KEY, res.device_secret);
  } catch (e) {
    console.log("Push registration skipped:", e);
  }
}
async function releaseKept(): Promise<boolean> {
  let tried = "";
  for (;;) {
    const raw = await storage.secureGet<string>(PENDING_RELEASE_KEY, "");
    if (!raw || raw === tried) return !!tried;
    tried = raw;
    let done = true;
    try {
      const { deviceToken, deviceSecret } = JSON.parse(raw);
      done = !deviceToken || !deviceSecret || (await releaseDevice(deviceToken, deviceSecret));
    } catch { /* silent-ok: an unreadable record can't be released, so it is dropped */ }
    // Someone else may have signed in and out meanwhile: theirs is next, never dropped with this one.
    if (done && (await storage.secureGet<string>(PENDING_RELEASE_KEY, "")) === raw) await storage.secureRemove(PENDING_RELEASE_KEY);
  }
}

/** Whoever signs in or is still signed in: TradeAPP's own staff act for no dealership, and everyone who can be sent a
 *  notification has this device bound again. Regional managers get none. */
function settle(user?: User) {
  const regional = user?.role === "regional_manager";
  if (regional || isHelpdesk(user?.role)) setActingDealership(null);
  if (!regional) void registerForPush();
}

type Checked = { user?: User; notice?: string | null; unreachable?: boolean };
/** No answer, or one that says nothing about the sign-in: the server is busy, restarting or in trouble. */
const noAnswer = (status?: number) => !status || status === 408 || status === 429 || status >= 500;
/** While the app waits for the server at its start it asks again after this long, then less and less often. */
const ASK_AGAIN_MS = [10_000, 20_000, 40_000, 60_000];

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [unreachable, setUnreachable] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [passkeyOffer, setPasskeyOffer] = useState(false);
  const endPasskeyOffer = useCallback(() => setPasskeyOffer(false), []);

  // The saved session, checked at launch. Only a rejected session (401) signs the user out. A network blip, timeout or
  // server restart is retried; after three tries the app says it can't reach the server and keeps trying (#1499).
  const check = useCallback(async (waits: number[]): Promise<Checked> => {
    const generation = authGeneration();
    const release = releasePendingPush();
    let unanswered = false;
    for (const waitMs of waits) {
      if (waitMs && offline()) break;
      if (waitMs) await new Promise((r) => setTimeout(r, waitMs));
      try {
        const data = await launchRead(generation);
        // Never register a shared device before its previous release attempt.
        // If we waited on that network call, verify the tab still owns this sign-in.
        if (await release && !(await storedToken())) return {};
        if (generation !== authGeneration()) return {};
        settle(data.user);
        applyStart(data.start, generation);
        return { user: data.user };
      } catch (e: any) {
        await release;
        if (e?.cancelled || generation !== authGeneration()) return {};
        if (e?.status === 401) {
          try { await endSession(); } catch (e: any) { return { notice: e?.message || "Could not clear your sign-in." }; }
          return { notice: e?.message || null };
        }
        unanswered = noAnswer(e?.status);
      }
    }
    if (!unanswered) return {};
    // silent-ok: a sign-in that can't be read is no sign-in to wait for: the sign-in screen shows
    const kept = await storedToken().catch(() => "");
    return { unreachable: !!kept && generation === authGeneration() };
  }, []);
  const bootstrap = useCallback(() => check([0, 1500, 4000]), [check]);
  const applyBootstrap = useCallback((r: Checked) => {
    if (r.user) setUser(r.user);
    if (r.notice !== undefined) setNotice(r.notice);
    setUnreachable(!!r.unreachable);
  }, []);
  const loading = useLoadOnOpen(bootstrap, { apply: applyBootstrap });

  const asking = useRef<Promise<void> | null>(null);
  const waiting = useRef(false);
  const retryStart = useCallback(() => (asking.current ??= check([0])
    .then((r) => { if (waiting.current) applyBootstrap(r); }) // not after the person chose to sign in instead
    .finally(() => { asking.current = null; })), [check, applyBootstrap]);
  const signInInstead = useCallback(() => setUnreachable(false), []);
  useEffect(() => {
    waiting.current = unreachable;
    if (!unreachable) return;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout>;
    const later = () => {
      timer = setTimeout(async () => {
        if (AppState.currentState === "active" && !offline()) await retryStart();
        if (waiting.current) later();
      }, ASK_AGAIN_MS[Math.min(tries++, ASK_AGAIN_MS.length - 1)]);
    };
    later();
    const sub = AppState.addEventListener("change", (state) => { if (state === "active") void retryStart(); });
    const web = Platform.OS === "web" && typeof window !== "undefined" ? window : null;
    web?.addEventListener("online", retryStart);
    return () => {
      waiting.current = false;
      clearTimeout(timer);
      sub.remove();
      web?.removeEventListener("online", retryStart);
    };
  }, [unreachable, retryStart]);

  useEffect(() => {
    // Session expired or revoked while the app is open: drop it and return to the login screen.
    setUnauthorizedHandler((reason) => {
      const said = endedNotice(reason);
      void endSession().catch((e: any) => setNotice(e?.message || "Could not clear your sign-in."));
      setNotice(said);
      setPasskeyOffer(false);
      setUnreachable(false);
      setUser(null);
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  // The server says whether this sign-in may be offered a passkey (#1308): one completed the account's full way (a
  // dealer's password; an admin's or manager's password and code), never a test account that skipped its code, never a
  // passkey sign-in. A passkey sign-in also means this device has one, so it is never offered another.
  const finishSignIn = useCallback(async (data: SignedIn, withPasskey = false) => {
    await keepSession(data.token);
    dropUnfinished(data.user.id);
    setNotice(null);
    settle(data.user);
    if (withPasskey) void answerOffer(data.user.id, "added").catch(() => undefined);  // silent-ok: at worst the offer shows once more
    setPasskeyOffer(!withPasskey && data.passkey_offer === true);
    setUnreachable(false);
    applyStart(data.start, authGeneration());
    setUser(data.user);
  }, []);

  const login = useCallback(async (email: string, password: string, headers?: Record<string, string>): Promise<SecondStep | null> => {
    const data = await apiFetch("/api/auth/login", {
      method: "POST",
      headers,
      body: JSON.stringify({ email, password }),
    });
    if (data.mfa_required) return { method: data.method, ticket: data.ticket };
    await finishSignIn(data);
    return null;
  }, [finishSignIn]);

  const passkeyLogin = useCallback(async () => {
    const { challenge_id, options } = await apiFetch("/api/auth/passkey/options", { method: "POST" });
    const credential = await getPasskey(options);
    await finishSignIn(await apiFetch("/api/auth/passkey/verify", {
      method: "POST",
      body: JSON.stringify({ challenge_id, credential }),
    }), true);
  }, [finishSignIn]);

  const register = useCallback(async (payload: any) => {
    const data = await apiFetch("/api/auth/register", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    await keepSession(data.token);
    setUser(data.user);
    void registerForPush();
  }, []);

  const logout = useCallback(async () => {
    dropUnfinished();
    await releaseThisDevice();
    setPasskeyOffer(false);
    try {
      await endSession();
    } catch (e: any) {
      setNotice(e?.message || "Could not clear your sign-in.");
    } finally {
      setUser(null);
      await endScanSession(); // a scanned disc and its photo never pass to the next account on this device (#240)
      await clearPendingPush(); // nor a kept notification tap: signing out on purpose drops it
    }
  }, []);

  const refreshUser = useCallback(async () => {
    try {
      const data = await apiFetch("/api/auth/me");
      setUser(data.user);
    } catch { /* silent-ok: apiFetch reports a failed request; a 401 signs out there; the caller keeps the user it has */ }
  }, []);

  // One stable object, so screens that read the session re-render only when it changes, not every time this
  // provider's parent renders.
  const expireSession = useCallback((reason: string) => {
    const said = endedNotice(reason);
    void endSession().catch((e: any) => setNotice(e?.message || "Could not clear your sign-in."));
    setNotice(said);
    setPasskeyOffer(false);
    setUser(null);
  }, []);

  const value = useMemo(
    () => ({ user, loading, unreachable, retryStart, signInInstead, notice, login, passkeyLogin, finishSignIn, passkeyOffer,
      endPasskeyOffer, register, logout, expireSession, refreshUser }),
    [user, loading, unreachable, retryStart, signInInstead, notice, login, passkeyLogin, finishSignIn, passkeyOffer,
      endPasskeyOffer, register, logout, expireSession, refreshUser],
  );

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => useContext(AuthContext);
