/**
 * Web only. The offline bar (top, while the connection is down: saves and look-ups can't reach the server) and the
 * install banner (signed-in users, until installed or dismissed for 30 days): an Install button where the browser
 * offers one, the Share > Add to Home Screen steps on iPhone and iPad.
 */
import React, { useState } from "react";
import { Image, Platform, Text, View, useWindowDimensions } from "react-native";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { useAuth } from "@/src/context/AuthContext";
import { useThemeColors } from "@/src/theme/ThemeContext";
import { promptInstall, useInstallState, useOnline } from "./pwa";

const DISMISS_KEY = "tradeapp.install.dismissedUntil";
const DISMISS_DAYS = 30;

function dismissedNow(): boolean {
  try { return Number(window.localStorage.getItem(DISMISS_KEY) || 0) > Date.now(); } catch { return false; }
}

function OfflineBar() {
  const c = useThemeColors();
  const online = useOnline();
  if (online) return null;
  return (
    <View testID="pwa-offline" accessibilityRole="alert" pointerEvents="none"
      style={{ position: "absolute", top: 0, left: 0, right: 0, paddingVertical: 6, paddingHorizontal: 12, alignItems: "center",
        backgroundColor: c.warning, zIndex: 1000 }}>
      <Text style={{ color: "#000", fontSize: 13, fontWeight: "600" }}>
        {"You're offline. Nothing can be saved or looked up until you're back online."}
      </Text>
    </View>
  );
}

function InstallBanner() {
  const c = useThemeColors();
  const { user } = useAuth();
  const state = useInstallState();
  const { width } = useWindowDimensions();
  const [hidden, setHidden] = useState(dismissedNow);
  if (!user || hidden || (state !== "prompt" && state !== "ios")) return null;

  const dismiss = () => {
    try { window.localStorage.setItem(DISMISS_KEY, String(Date.now() + DISMISS_DAYS * 864e5)); } catch { /* private mode */ }
    setHidden(true);
  };
  const install = async () => { if (await promptInstall()) setHidden(true); };
  const narrow = width < 640;
  const btn = { paddingVertical: 8, paddingHorizontal: 14, borderRadius: 8 } as const;

  return (
    <View testID="pwa-install" accessibilityRole="none"
      style={[{ position: "absolute", zIndex: 999, padding: 14, gap: 10, borderRadius: 14, borderWidth: 1, borderColor: c.border,
        backgroundColor: c.cardElev ?? c.card, shadowColor: "#000", shadowOpacity: 0.35, shadowRadius: 18, shadowOffset: { width: 0, height: 8 } },
        narrow ? { top: 12, left: 12, right: 12 } : { bottom: 24, left: 24, width: 360 }]}>
      <View style={{ flexDirection: "row", gap: 12, alignItems: "center" }}>
        <Image source={{ uri: "/icons/icon-192.png" }} style={{ width: 44, height: 44, borderRadius: 10 }} accessibilityIgnoresInvertColors />
        <View style={{ flex: 1 }}>
          <Text style={{ color: c.text, fontSize: 15, fontWeight: "700" }}>Install TradeAPP</Text>
          <Text style={{ color: c.textSecondary, fontSize: 13, marginTop: 2 }}>
            {state === "ios"
              ? "Tap Share, then “Add to Home Screen”. It opens in its own window, like an app."
              : "Opens in its own window, starts faster and stays one tap away."}
          </Text>
        </View>
      </View>
      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
        <TouchableOpacity testID="pwa-install-later" onPress={dismiss} style={btn} accessibilityRole="button">
          <Text style={{ color: c.textSecondary, fontWeight: "600" }}>{state === "ios" ? "Got it" : "Not now"}</Text>
        </TouchableOpacity>
        {state === "prompt" ? (
          <TouchableOpacity testID="pwa-install-go" onPress={install} accessibilityRole="button" style={[btn, { backgroundColor: c.primary }]}>
            <Text style={{ color: c.onPrimary ?? "#000", fontWeight: "700" }}>Install</Text>
          </TouchableOpacity>
        ) : null}
      </View>
    </View>
  );
}

export function PwaBanners() {
  if (Platform.OS !== "web") return null;
  return (
    <>
      <OfflineBar />
      <InstallBanner />
    </>
  );
}
