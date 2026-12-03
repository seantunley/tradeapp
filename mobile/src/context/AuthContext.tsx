import React, { createContext, useContext, useEffect, useMemo, useState, useCallback } from "react";
import { useLoadOnOpen } from "@/src/hooks/useLoadOnOpen";
import { Platform } from "react-native";
import * as Notifications from "expo-notifications";
import { storage } from "@/src/utils/storage";
import { apiFetch, setUnauthorizedHandler, TOKEN_KEY } from "@/src/api";
import { getPasskey } from "@/src/utils/webauthn";

export type User = {
  id: string;
  email: string;
  name?: string | null;
  role: "dealer" | "admin";
  active?: boolean;
  is_pricing_agent?: boolean; // legacy: manager or cover agent
  is_manager?: boolean;
  is_cover_agent?: boolean;
  agreement_accepted_at?: string | null;
  dealer_info?: { first_name: string; last_name: string; phone: string; job_title?: string | null };
  company_info?: { company_name: string; company_address: string };
  profile_pic?: string | null;
  cover_photo?: string | null;
  dealership_id?: string | null;
  referral_code?: string | null;
  referred_by?: string | null;
  dealership?: { id: string; name: string; address?: string; active?: boolean } | null;
  // Dealer groups: a group manager's dealerships (home first), and the group for the switcher.
  dealership_ids?: string[];
  dealer_group?: { id: string; name: string | null; dealerships: { id: string; name: string }[] } | null;
};

/** Admins and managers: the password was right, but a code (or setting up an authenticator app) comes next. */
export type SecondStep = { method: "totp" | "enrol"; ticket: string };

type AuthContextType = {
  user: User | null;
  loading: boolean;
  /** Why the app was signed out (the server's reason), shown on the sign-in screen. */
  notice: string | null;
  /** Null when signed in; a SecondStep when a code is needed first. */
  login: (email: string, password: string) => Promise<SecondStep | null>;
  passkeyLogin: () => Promise<void>;
  /** Store a session the server issued (after the code step) and enter the app. */
  finishSignIn: (data: { token: string; user: User }) => Promise<void>;
  register: (payload: any) => Promise<void>;
  logout: () => Promise<void>;
  markAgreementAccepted: (at: string) => void;
  refreshUser: () => Promise<void>;
};

const AuthContext = createContext<AuthContextType>({} as AuthContextType);

const PUSH_DEVICE_KEY = "app.push.device_token";
const PUSH_SECRET_KEY = "app.push.device_secret";
const PENDING_RELEASE_KEY = "app.push.pending_release";

/** Stop this device getting any account's notifications. Uses the device secret issued at registration, not the
 *  session, so it still works after the session expired (e.g. logged out offline, retried days later). True only
 *  when the server answered (#37 RR-7). */
async function releaseDevice(deviceToken: string, deviceSecret: string): Promise<boolean> {
  try {
    const res = await fetch(`${process.env.EXPO_PUBLIC_BACKEND_URL || ""}/api/push/release`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ device_token: deviceToken, device_secret: deviceSecret }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** Finish a release that failed at logout (e.g. offline). */
async function releasePendingPush(): Promise<void> {
  if (Platform.OS === "web") return;
  const raw = await storage.secureGet<string>(PENDING_RELEASE_KEY, "");
  if (!raw) return;
  try {
    const { deviceToken, deviceSecret } = JSON.parse(raw);
    if (!deviceToken || !deviceSecret || (await releaseDevice(deviceToken, deviceSecret))) {
      await storage.secureRemove(PENDING_RELEASE_KEY);
    }
  } catch {
    await storage.secureRemove(PENDING_RELEASE_KEY);
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const registerForPush = useCallback(async () => {
    if (Platform.OS === "web") return;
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
  }, []);

  // The saved session, checked once at launch. Only a rejected session (401) signs the user out. A network blip,
  // timeout or server restart is retried, and the saved session is kept so the next launch can try again.
  const bootstrap = useCallback(async (): Promise<{ user?: User; notice?: string | null }> => {
    await releasePendingPush();
    const token = await storage.secureGet<string>(TOKEN_KEY, "");
    if (!token) return {};
    for (const waitMs of [0, 1500, 4000]) {
      if (waitMs) await new Promise((r) => setTimeout(r, waitMs));
      try {
        const data = await apiFetch("/api/auth/me");
        registerForPush();
        return { user: data.user };
      } catch (e: any) {
        if (e?.status === 401) {
          await storage.secureRemove(TOKEN_KEY);
          return { notice: e?.message || null };
        }
      }
    }
    return {};
  }, [registerForPush]);
  const applyBootstrap = useCallback((r: { user?: User; notice?: string | null }) => {
    if (r.user) setUser(r.user);
    if (r.notice !== undefined) setNotice(r.notice);
  }, []);
  const loading = useLoadOnOpen(bootstrap, { apply: applyBootstrap });

  useEffect(() => {
    // Session expired or revoked while the app is open: drop it and return to the login screen.
    setUnauthorizedHandler((reason) => {
      storage.secureRemove(TOKEN_KEY);
      setNotice(reason || null);
      setUser(null);
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  const finishSignIn = useCallback(async (data: { token: string; user: User }) => {
    await storage.secureSet(TOKEN_KEY, data.token);
    setNotice(null);
    setUser(data.user);
    registerForPush();
  }, [registerForPush]);

  const login = useCallback(async (email: string, password: string): Promise<SecondStep | null> => {
    const data = await apiFetch("/api/auth/login", {
      method: "POST",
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
    }));
  }, [finishSignIn]);

  const register = useCallback(async (payload: any) => {
    const data = await apiFetch("/api/auth/register", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    await storage.secureSet(TOKEN_KEY, data.token);
    setUser(data.user);
    registerForPush();
  }, [registerForPush]);

  const logout = useCallback(async () => {
    // Release this device first, so a shared phone stops receiving the previous user's notifications. Uses the
    // token and secret remembered at registration, whatever the permission or the session is now. If it can't
    // be done now (offline), it is kept and retried at the next launch. Never blocks logout.
    if (Platform.OS !== "web") {
      const deviceToken = await storage.secureGet<string>(PUSH_DEVICE_KEY, "");
      const deviceSecret = await storage.secureGet<string>(PUSH_SECRET_KEY, "");
      if (deviceToken && deviceSecret && !(await releaseDevice(deviceToken, deviceSecret))) {
        await storage.secureSet(PENDING_RELEASE_KEY, JSON.stringify({ deviceToken, deviceSecret }));
      } else if (deviceToken && !deviceSecret) {
        // Registered by an older app version (no secret yet): release with the session while it is still valid.
        await apiFetch("/api/unregister-push", { method: "POST", body: JSON.stringify({ device_token: deviceToken }) })
          .catch(() => undefined);
      }
      await storage.secureRemove(PUSH_DEVICE_KEY);
      await storage.secureRemove(PUSH_SECRET_KEY);
    }
    await storage.secureRemove(TOKEN_KEY);
    setUser(null);
  }, []);

  const markAgreementAccepted = useCallback((at: string) => {
    setUser((prev) => (prev ? { ...prev, agreement_accepted_at: at } : prev));
  }, []);

  const refreshUser = useCallback(async () => {
    try {
      const data = await apiFetch("/api/auth/me");
      setUser(data.user);
    } catch {
      /* silent — the caller can decide how to handle */
    }
  }, []);

  // One stable object, so screens that read the session re-render only when it changes, not every time this
  // provider's parent renders.
  const value = useMemo(
    () => ({ user, loading, notice, login, passkeyLogin, finishSignIn, register, logout, markAgreementAccepted, refreshUser }),
    [user, loading, notice, login, passkeyLogin, finishSignIn, register, logout, markAgreementAccepted, refreshUser],
  );

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => useContext(AuthContext);
