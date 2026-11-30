import React, { createContext, useContext, useEffect, useState, useCallback } from "react";
import { Platform } from "react-native";
import * as Notifications from "expo-notifications";
import { storage } from "@/src/utils/storage";
import { apiFetch, setUnauthorizedHandler, TOKEN_KEY } from "@/src/api";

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
};

type AuthContextType = {
  user: User | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  register: (payload: any) => Promise<void>;
  logout: () => Promise<void>;
  markAgreementAccepted: (at: string) => void;
  refreshUser: () => Promise<void>;
};

const AuthContext = createContext<AuthContextType>({} as AuthContextType);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  const registerForPush = useCallback(async () => {
    if (Platform.OS === "web") return;
    try {
      const { status } = await Notifications.requestPermissionsAsync();
      if (status !== "granted") return;
      const tokenResp = await Notifications.getDevicePushTokenAsync();
      await apiFetch("/api/register-push", {
        method: "POST",
        body: JSON.stringify({ platform: Platform.OS, device_token: tokenResp.data }),
      });
    } catch (e) {
      console.log("Push registration skipped:", e);
    }
  }, []);

  const bootstrap = useCallback(async () => {
    const token = await storage.secureGet<string>(TOKEN_KEY, "");
    if (!token) {
      setLoading(false);
      return;
    }
    // Only a rejected session (401) signs the user out. A network blip, timeout or server restart
    // is retried, and the saved session is kept so the next launch can try again.
    for (const waitMs of [0, 1500, 4000]) {
      if (waitMs) await new Promise((r) => setTimeout(r, waitMs));
      try {
        const data = await apiFetch("/api/auth/me");
        setUser(data.user);
        registerForPush();
        break;
      } catch (e: any) {
        if (e?.status === 401) {
          await storage.secureRemove(TOKEN_KEY);
          break;
        }
      }
    }
    setLoading(false);
  }, [registerForPush]);

  useEffect(() => {
    // Session expired or revoked while the app is open: drop it and return to the login screen.
    setUnauthorizedHandler(() => {
      storage.secureRemove(TOKEN_KEY);
      setUser(null);
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  useEffect(() => {
    bootstrap();
  }, [bootstrap]);

  const login = async (email: string, password: string) => {
    const data = await apiFetch("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    });
    await storage.secureSet(TOKEN_KEY, data.token);
    setUser(data.user);
    registerForPush();
  };

  const register = async (payload: any) => {
    const data = await apiFetch("/api/auth/register", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    await storage.secureSet(TOKEN_KEY, data.token);
    setUser(data.user);
    registerForPush();
  };

  const logout = async () => {
    // Detach this device from the account first (needs the session), so a shared phone stops
    // receiving the previous user's notifications. Never blocks logout if it fails.
    if (Platform.OS !== "web") {
      try {
        const { status } = await Notifications.getPermissionsAsync();
        if (status === "granted") {
          const tokenResp = await Notifications.getDevicePushTokenAsync();
          await apiFetch("/api/unregister-push", {
            method: "POST",
            body: JSON.stringify({ device_token: tokenResp.data }),
          });
        }
      } catch (e) {
        console.log("Push unregister skipped:", e);
      }
    }
    await storage.secureRemove(TOKEN_KEY);
    setUser(null);
  };

  const markAgreementAccepted = (at: string) => {
    setUser((prev) => (prev ? { ...prev, agreement_accepted_at: at } : prev));
  };

  const refreshUser = useCallback(async () => {
    try {
      const data = await apiFetch("/api/auth/me");
      setUser(data.user);
    } catch {
      /* silent — the caller can decide how to handle */
    }
  }, []);

  return (
    <AuthContext.Provider value={{ user, loading, login, register, logout, markAgreementAccepted, refreshUser }}>
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => useContext(AuthContext);
