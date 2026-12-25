/**
 * Web only. The offline bar (top, while the connection is down: saves and look-ups can't reach the server) and the
 * install banner (signed-in users, until installed or dismissed for 30 days): an Install button where the browser
 * offers one, the Share > Add to Home Screen steps on iPhone and iPad. Then the notifications banner (#178).
 */
import React, { useEffect, useState } from "react";
import { Image, Platform, Text, View, useWindowDimensions } from "react-native";
import { usePathname } from "expo-router";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { toast } from "@/src/components/feedback/toast";
import { useAuth } from "@/src/context/AuthContext";
import { atHelpdesk, isHelpdesk } from "@/src/navigation/helpdesk";
import { LAYOUT } from "@/src/redesign/tokens";
import { useThemeColors } from "@/src/theme/ThemeContext";
import { promptInstall, useInstallState, useOnline } from "./pwa";
import { deviceLine, turnOnPush } from "./useDevicePush";
import { webPushState, type WebPushState } from "./webPush";

const DISMISS_KEY = "tradeapp.install.dismissedUntil";
const DISMISS_DAYS = 30;

/** Phones: along the top. Up to the desktop layout the bottom tab bar is showing, so sit above it (#1075). */
export function bannerPlace(width: number) {
  if (width < 640) return { top: 12, left: 12, right: 12 };
  return { bottom: 24 + (width < LAYOUT.deskFrom ? LAYOUT.tab : 0), left: 24, width: 360 };
}

function dismissedNow(key = DISMISS_KEY): boolean {
  try { return Number(window.localStorage.getItem(key) || 0) > Date.now(); } catch { return false; }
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

/** `desk`: the page is the help desk, which installs as its own app (#1554). Each app is offered only to its own people. */
function InstallBanner({ desk }: { desk: boolean }) {
  const key = desk ? DESK_INSTALL_KEY : DISMISS_KEY;
  const c = useThemeColors();
  const { user } = useAuth();
  const state = useInstallState();
  const { width } = useWindowDimensions();
  const [hidden, setHidden] = useState(() => dismissedNow(key));
  if (!user || hidden || isHelpdesk(user.role) !== desk || (state !== "prompt" && state !== "ios" && state !== "android-chrome")) return null;

  const dismiss = () => {
    try { window.localStorage.setItem(key, String(Date.now() + DISMISS_DAYS * 864e5)); } catch { /* silent-ok: private mode blocks storage; the banner still hides for this visit */ }
    setHidden(true);
  };
  const install = async () => { if (await promptInstall()) setHidden(true); };
  const btn = { paddingVertical: 8, paddingHorizontal: 14, borderRadius: 8 } as const;

  return (
    <View testID="pwa-install" accessibilityRole="none"
      style={[{ position: "absolute", zIndex: 999, padding: 14, gap: 10, borderRadius: 14, borderWidth: 1, borderColor: c.border,
        backgroundColor: c.cardElev ?? c.card, shadowColor: "#000", shadowOpacity: 0.35, shadowRadius: 18, shadowOffset: { width: 0, height: 8 } },
        bannerPlace(width)]}>
      <View style={{ flexDirection: "row", gap: 12, alignItems: "center" }}>
        <Image source={{ uri: desk ? "/icons/helpdesk/icon-192.png" : "/icons/icon-192.png" }} style={{ width: 44, height: 44, borderRadius: 10 }} accessibilityIgnoresInvertColors />
        <View style={{ flex: 1 }}>
          <Text style={{ color: c.text, fontSize: 15, fontWeight: "700" }}>{desk ? "Install TradeApp Helpdesk" : "Install TradeApp"}</Text>
          <Text style={{ color: c.textSecondary, fontSize: 13, marginTop: 2 }}>
            {state === "ios"
              ? "Tap Share, then “Add to Home Screen”. It opens in its own window, like an app."
              : state === "android-chrome"
                ? "Open this page in Chrome and tap Install. This browser can only add a shortcut, which shows its own badge on the icon."
                : "Opens in its own window, starts faster and stays one tap away."}
          </Text>
        </View>
      </View>
      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
        <TouchableOpacity testID="pwa-install-later" onPress={dismiss} style={btn} accessibilityRole="button">
          <Text style={{ color: c.textSecondary, fontWeight: "600" }}>{state === "prompt" ? "Not now" : "Got it"}</Text>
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

const PUSH_DISMISS_KEY = "tradeapp.push.dismissedUntil";
const DESK_INSTALL_KEY = "helpdesk.install.dismissedUntil";

/** Web push (#178): offered once signed in, when this browser can receive it and hasn't been asked. Waits while the
 *  install banner is showing, so the two never stack. The browser's own permission prompt follows the tap. */
function PushBanner({ desk }: { desk: boolean }) {
  const key = desk ? "helpdesk.push.dismissedUntil" : PUSH_DISMISS_KEY;
  const c = useThemeColors();
  const { user } = useAuth();
  const install = useInstallState();
  const { width } = useWindowDimensions();
  const [state, setState] = useState<WebPushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [hidden, setHidden] = useState(() => dismissedNow(key));
  useEffect(() => {
    let live = true;
    if (user) webPushState().then((s) => { if (live) setState(s); });
    return () => { live = false; };
  }, [user]);
  const installShowing = (install === "prompt" || install === "ios" || install === "android-chrome")
    && !dismissedNow(desk ? DESK_INSTALL_KEY : DISMISS_KEY);
  if (!user || isHelpdesk(user.role) !== desk || hidden || state !== "default" || installShowing) return null;

  const dismiss = () => {
    try { window.localStorage.setItem(key, String(Date.now() + DISMISS_DAYS * 864e5)); } catch { /* silent-ok: private mode blocks storage; the banner still hides for this visit */ }
    setHidden(true);
  };
  const turnOn = async () => {
    setBusy(true);
    const next = await turnOnPush();
    setBusy(false);
    if (!next) return; // told; the banner stays, to try again
    setState(next);
    if (next === "denied") toast.info("Notifications are blocked", "Allow them in this browser's site settings.");
    else if (next !== "on" && next !== "default") toast.info("Notifications aren't on", deviceLine(next)); // the banner goes
  };
  const btn = { paddingVertical: 8, paddingHorizontal: 14, borderRadius: 8 } as const;

  return (
    <View testID="pwa-push" accessibilityRole="none"
      style={[{ position: "absolute", zIndex: 999, padding: 14, gap: 10, borderRadius: 14, borderWidth: 1, borderColor: c.border,
        backgroundColor: c.cardElev ?? c.card, shadowColor: "#000", shadowOpacity: 0.35, shadowRadius: 18, shadowOffset: { width: 0, height: 8 } },
        bannerPlace(width)]}>
      <View style={{ gap: 2 }}>
        <Text style={{ color: c.text, fontSize: 15, fontWeight: "700" }}>Get notified on this device</Text>
        <Text style={{ color: c.textSecondary, fontSize: 13 }}>
          {(desk ? "When a ticket arrives, a dealer replies, or a ticket is assigned to you."
            : "When a cover arrives on your car, a cover you gave is accepted or declined, or a car is waiting for your cover.")
            + " Only for you, while you're signed in here."}
        </Text>
      </View>
      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
        <TouchableOpacity testID="pwa-push-later" onPress={dismiss} style={btn} accessibilityRole="button">
          <Text style={{ color: c.textSecondary, fontWeight: "600" }}>Not now</Text>
        </TouchableOpacity>
        <TouchableOpacity testID="pwa-push-on" onPress={turnOn} disabled={busy} accessibilityRole="button" style={[btn, { backgroundColor: c.primary }]}>
          <Text style={{ color: c.onPrimary ?? "#000", fontWeight: "700" }}>{busy ? "Turning on…" : "Turn on"}</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

export function PwaBanners() {
  const desk = atHelpdesk(usePathname());
  if (Platform.OS !== "web") return null;
  return (
    <>
      <OfflineBar />
      <InstallBanner key={desk ? "helpdesk" : "tradeapp"} desk={desk} />
      <PushBanner key={desk ? "helpdesk-push" : "tradeapp-push"} desk={desk} />
    </>
  );
}
