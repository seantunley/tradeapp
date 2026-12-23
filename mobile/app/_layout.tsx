import { Stack, useGlobalSearchParams, usePathname, useRouter, useSegments } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { useEffect, useRef, useState } from "react";
import { Alert, LogBox, Platform, StyleSheet, View } from "react-native";
import * as Notifications from "expo-notifications";
import * as Linking from "expo-linking";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { GestureHandlerRootView, KeyboardProvider } from "@/src/components/InputControls";

import { supportsNocLayout } from "@/src/features/admin-shell/nocLayout";
import { useIconFonts } from "@/src/hooks/use-icon-fonts";
import { checkForRequiredUpdate } from "@/src/utils/updateGate";
import { AuthProvider, useAuth, warmSession } from "@/src/context/AuthContext";
import { SessionKeeper } from "@/src/features/session/SessionKeeper";
import { noteLaunchTap, notePushTap, noteResponse, usePushOpen } from "@/src/features/notifications/pushOpen";
import { HOME, clearReturn, rootRedirect } from "@/src/navigation/returnTo";
import { isHelpdesk } from "@/src/navigation/helpdesk";
import { ThemeProvider, useTheme } from "@/src/theme/ThemeContext";
import { registerServiceWorker } from "@/src/pwa/pwa";
import { PwaBanners } from "@/src/pwa/PwaBanners";
import { ToastHost } from "@/src/components/feedback/ToastHost";
import { WebTooltips } from "@/src/components/feedback/WebTooltips";
import { DialogHost } from "@/src/components/feedback/DialogHost";
import { PasskeyOffer } from "@/src/redesign/auth/PasskeyOffer";
import { webAlert } from "@/src/components/feedback/dialog";
import { ErrorBoundary } from "@/src/components/feedback/ErrorBoundary";
import { FullNotice } from "@/src/components/feedback/FullNotice";
import { ScreenUnavailable } from "@/src/components/feedback/ScreenUnavailable";
import { installGlobalErrorReports, setReportContext, reportCaught } from "@/src/utils/reportError";
import { installFocusFrames } from "@/src/utils/focusFrame";
import Constants from "expo-constants";

// Start the provider's one session check while downloading the first private route.
// Route imports warm code only. Lists wait for an authenticated, scoped screen.
if (Platform.OS === "web" && typeof window !== "undefined") {
  const path = window.location.pathname;
  if (["/", "/submissions", "/history", "/cover", "/get-cover", "/operations", "/backups", "/status"].includes(path)) {
    warmSession();
  }
  const route = path === "/" ? import("./(app)/index")
    : path === "/submissions" ? import("./(app)/submissions")
    : path === "/history" ? import("./(app)/history")
    : path === "/cover" ? import("./(app)/cover")
    : /^\/cover\/[^/]+$/.test(path) ? import("./(app)/cover/[id]")
    : /^\/vehicle\/[^/]+$/.test(path) ? import("./(app)/vehicle/[id]")
    : path === "/login" ? import("./(auth)/login")
    : path === "/get-cover" ? import("./(app)/get-cover")
    : path === "/operations" ? import("./operations")
    : path === "/backups" ? import("./backups")
    : path === "/status" ? import("./status")
    : null;
  if (path === "/operations" || path === "/backups") {
    const browser = window.navigator as Navigator & { userAgentData?: { mobile?: boolean } };
    if (supportsNocLayout(window.screen?.width || window.innerWidth, window.screen?.height || window.innerHeight,
      browser?.userAgent, browser?.userAgentData?.mobile)) {
      const panel = path === "/operations" ? import("@/src/features/operations/OperationsScreen")
        : import("@/src/features/backups/BackupHost");
      void panel.catch(() => undefined); // silent-ok: the mounted screen handles import failure
    }
  }
  if (route) {
    void route.catch(() => undefined); // silent-ok: normal navigation handles the actual load failure
  }
}

/** Restart the app's JavaScript after a crash that "Try again" did not clear (ErrorBoundary). On a phone this is the
 * equivalent of reloading the page; it throws in a development build, and the crash screen then says to close the app. */
async function restartApp() {
  const Updates = await import("expo-updates");
  await Updates.reloadAsync();
}

LogBox.ignoreAllLogs(true);
registerServiceWorker();  // web, production, HTTPS only: installable and fast to reopen (public/sw.js)
if (Platform.OS === "web") installFocusFrames();  // framed fields carry the focus ring, not the input inside (#1132)

SplashScreen.preventAutoHideAsync();

// -----------------------------------------------------------------------------
// Web safety net: swallow @expo/vector-icons -> expo-font -> fontfaceobserver
// 6000ms timeout rejections. These fire when Metro's dev server (or the icon
// CDN) is momentarily slow to serve a .ttf file. The failure is transient and
// self-heals (icons render as boxes for a beat, then swap in once the font
// arrives), but the raw promise rejection surfaces in the RN Web error overlay
// as "Uncaught Error: 6000ms timeout exceeded" which looks like a crash to
// the user. Filter those specific rejections out so real errors still bubble.
// -----------------------------------------------------------------------------
if (Platform.OS === "web" && typeof window !== "undefined") {
  const looksLikeFontTimeout = (payload: unknown): boolean => {
    if (!payload) return false;
    const anyP = payload as any;
    const msg =
      (typeof payload === "string" ? payload : anyP?.message) ||
      String(payload);
    const stack: string = anyP?.stack || "";
    return (
      typeof msg === "string" &&
      (msg.includes("ms timeout exceeded") ||
        stack.includes("fontfaceobserver"))
    );
  };
  window.addEventListener("unhandledrejection", (event) => {
    if (looksLikeFontTimeout((event as any).reason)) {
      event.preventDefault();
      (event as any).stopImmediatePropagation?.();
    }
  });
  window.addEventListener("error", (event) => {
    if (
      looksLikeFontTimeout((event as any).error) ||
      looksLikeFontTimeout((event as any).message)
    ) {
      event.preventDefault();
      (event as any).stopImmediatePropagation?.();
    }
  });
  // Expo Dev Client's red-box overlay hooks into React Native's global
  // ErrorUtils.reportError / reportFatalError. Wrap those so the same
  // font-timeout swallow rule applies before the overlay ever renders.
  const eu: any = (globalThis as any).ErrorUtils;
  if (eu && typeof eu.setGlobalHandler === "function") {
    const prevHandler = eu.getGlobalHandler ? eu.getGlobalHandler() : null;
    eu.setGlobalHandler((error: any, isFatal?: boolean) => {
      if (looksLikeFontTimeout(error)) return;
      if (typeof prevHandler === "function") prevHandler(error, isFatal);
      else if (isFatal) throw error;
    });
  }
}

// Uncaught errors and unhandled rejections are reported to the server's System log (#290). Installed after the
// font-timeout filter above, which stops those harmless rejections before they reach this.
setReportContext({ app_version: Constants.expoConfig?.version });
installGlobalErrorReports();

// -----------------------------------------------------------------------------
// Web: react-native-web's Alert.alert does nothing, so every error, success and
// confirmation shown with it was invisible in the browser (179 call sites). Show
// it in the themed dialog instead (never the browser's own boxes, #252).
// -----------------------------------------------------------------------------
if (Platform.OS === "web" && typeof window !== "undefined") {
  Alert.alert = webAlert;
}

// Debug logging stays out of production builds (APP-14); warnings and errors are kept.
if (!__DEV__) {
  console.log = () => {};
}

// Push notification: foreground handler (module scope)
if (Platform.OS !== "web") {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowAlert: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
      shouldShowBanner: true,
      shouldShowList: true,
    }),
  });
}

// Android channel (module scope)
if (Platform.OS === "android") {
  Notifications.setNotificationChannelAsync("default", {
    name: "Default",
    importance: Notifications.AndroidImportance.MAX,
    sound: "default",
  });
}

// "+not-found": an address the app doesn't have shows its own page, never a silent jump to Home or sign-in (#415).
const PUBLIC_ROUTES = new Set(["kredo-api", "privacy", "share", "support", "why", "+not-found"]);

/** Opened with no signal: this device is still signed in, so it says what is wrong instead of asking for a password (#1499). */
function CantReach() {
  const { retryStart, signInInstead } = useAuth();
  const [asking, setAsking] = useState(false);
  const again = () => { setAsking(true); void retryStart().finally(() => setAsking(false)); };
  return (
    <View style={StyleSheet.absoluteFill}>
      <FullNotice testID="cant-reach" title="Can’t reach TradeApp"
        text="Check your signal. TradeApp opens by itself as soon as the connection is back."
        action={{ label: asking ? "Trying…" : "Try again", testID: "cant-reach-retry", onPress: again, disabled: asking }}
        other={{ label: "Sign in instead", testID: "cant-reach-sign-in", onPress: signInInstead }} />
    </View>
  );
}

function RootNavigation() {
  const { user, loading, unreachable } = useAuth();
  const router = useRouter();
  const segments = useSegments();
  const pathname = usePathname();
  const params = useGlobalSearchParams();
  const { colors } = useTheme();
  const inApp = segments[0] === "(app)" || (["operations", "backups", "status"].includes(segments[0] ?? "") && user?.role === "admin");
  const wasSignedIn = useRef(false); // losing the session after this is a sign-out, not a link opened signed out
  // The address stays as it was opened, so it opens once the server answers. Sign-in and public pages show as ever.
  const cantReach = unreachable && !user && segments[0] !== "(auth)" && !PUBLIC_ROUTES.has(segments[0] || "");

  useEffect(() => {
    setReportContext({ screen: "/" + segments.join("/") });  // an error report says which screen it came from
  }, [segments]);

  useEffect(() => {
    if (loading || cantReach) return;
    if (isHelpdesk(user?.role) && !PUBLIC_ROUTES.has(segments[0] || "")) {
      wasSignedIn.current = true;
      clearReturn();
      if (segments[0] !== "helpdesk") router.replace("/helpdesk" as never);
      return;
    }
    if (user?.role === "regional_manager" && !PUBLIC_ROUTES.has(segments[0] || "") && segments[0] !== "(app)") {
      wasSignedIn.current = true;
      router.replace("/(app)" as never);
      return;
    }
    // Public, unauthenticated routes that are always accessible: never bounce a public visitor.
    // The one navigation owner around signing in (#337, navigation/returnTo): to log in, then back to a texted scan
    // link opened while signed out (cold or warm), or home; the sign-in screens don't navigate themselves.
    const to = rootRedirect({
      signedIn: !!user, wasSignedIn: wasSignedIn.current,
      inAuth: segments[0] === "(auth)",
      inApp,
      inPublic: PUBLIC_ROUTES.has(segments[0] || ""),
      canCover: !!(user?.is_cover_agent ?? user?.is_pricing_agent),
      isAdmin: user?.role === "admin",
      pathname, params: params as Record<string, string>,
    });
    wasSignedIn.current = !!user;
    // Cover session restoration and sign-ins that skipped warming. Never mount a second screen or start its data reads.
    if (Platform.OS === "web" && user?.role === "dealer" && to === HOME) {
      void import("./(app)/index").catch(() => undefined); // silent-ok: the router owns loading and displaying any error
    }
    if (to) router.replace(to as never);
  }, [user, loading, cantReach, segments, inApp, router, pathname, params]);

  // A tapped notification (kept by pushOpen.ts) opens once the app is ready: signed in and on an app screen, after the
  // redirect above. Tried again when another tap is kept and when the app returns to the foreground.
  usePushOpen(!loading && !!user && user.role !== "regional_manager" && !isHelpdesk(user.role) && inApp, user?.id,
    (url) => { if (url !== pathname) router.push(url as any); });

  // The boundary of every screen, also those inside the app's own layouts (#1499).
  return (
    <>
      <Stack unstable_screenErrorBoundary={ScreenUnavailable}
        screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.bg } }} />
      {cantReach ? <CantReach /> : null}
    </>
  );
}

function ThemedStatusBar() {
  const { mode } = useTheme();
  return <StatusBar style={mode === "dark" ? "light" : "dark"} />;
}

export default function RootLayout() {
  const [loaded, error] = useIconFonts();
  const router = useRouter(); // the crash screen's "Go home" (main); dropped by the merge

  useEffect(() => {
    if (loaded || error) {
      SplashScreen.hideAsync();
    }
  }, [loaded, error]);

  // Safety net: on slow connections icon fonts can take 20+ seconds to arrive
  // from jsdelivr on Expo Go. Force-hide splash after 2.5s so users see the
  // app immediately; icons will fade in when the fonts finish loading.
  useEffect(() => {
    const t = setTimeout(() => {
      SplashScreen.hideAsync().catch(() => {});  // silent-ok: the splash screen was already hidden or never shown
    }, 2500);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    checkForRequiredUpdate();
  }, []);

  useEffect(() => {
    // A notification carries only an event id. Its details come from the server with the current session, so a
    // notification delivered late, or to a phone or browser now signed in as someone else, opens nothing (#37 RR-7).
    // Every tap is kept first and opened by RootNavigation once the app is ready (pushOpen.ts); signed out, that is
    // right after the next sign-in.
    const openEvent = (eventId: unknown) => { void notePushTap(eventId); };
    if (Platform.OS === "web") {
      // Web push (#178): the service worker opens the app with ?push_event=<id>, or messages an open window.
      if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;
      const params = new URLSearchParams(window.location.search);
      const fromUrl = params.get("push_event");
      if (fromUrl) {
        params.delete("push_event");
        const rest = params.toString();
        window.history.replaceState(null, "", window.location.pathname + (rest ? `?${rest}` : ""));
        openEvent(fromUrl);
      }
      const onMessage = (e: MessageEvent) => {
        if (e.data?.type === "tradeapp-push-open") openEvent(e.data.event_id);
      };
      navigator.serviceWorker.addEventListener("message", onMessage);
      return () => navigator.serviceWorker.removeEventListener("message", onMessage);
    }
    // A live tap and the tap that launched the app: each kept once, then consumed (not reported at the next start).
    const tapSub = Notifications.addNotificationResponseReceivedListener((r) => { void noteResponse(r, Notifications); });
    void noteLaunchTap(Notifications);

    // Denied-permission weekly nudge — when the user has denied push
    // permission and can no longer be re-prompted (`canAskAgain === false`),
    // once per week show a dialog with an "Open Settings" CTA that deep-
    // links to the OS settings so they can flip the toggle back on.
    (async () => {
      try {
        const { status, canAskAgain } = await Notifications.getPermissionsAsync();
        if (status !== "denied" || canAskAgain) return;
        const lastNudge = await AsyncStorage.getItem("pushNudgeAt");
        const oneWeekMs = 7 * 24 * 60 * 60 * 1000;
        if (lastNudge && Date.now() - Number(lastNudge) <= oneWeekMs) return;
        Alert.alert(
          "Enable notifications",
          "Turn on push notifications to get instant alerts when your vehicles are priced and when Cover offers land — you can pick which types in Profile.",
          [
            {
              text: "Later",
              style: "cancel",
              onPress: () => {
                AsyncStorage.setItem("pushNudgeAt", String(Date.now())).catch(() => {});  // silent-ok: the weekly nudge may come back sooner; nothing else depends on it
              },
            },
            {
              text: "Open Settings",
              onPress: () => {
                AsyncStorage.setItem("pushNudgeAt", String(Date.now())).catch(() => {});  // silent-ok: the weekly nudge may come back sooner; nothing else depends on it
                Linking.openSettings().catch(reportCaught("open the phone's settings"));
              },
            },
          ],
        );
      } catch (caught) { reportCaught("show the push settings nudge")(caught); }
    })();

    return () => {
      tapSub.remove();
    };
  }, []);

  // Do NOT block the whole tree on font loading — on slow networks the CDN
  // icon fonts can take 20+ seconds. Render the app immediately; icons will
  // fall back to Unicode boxes until the ttf files arrive, then re-render.
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <KeyboardProvider>
        <SafeAreaProvider>
          <ThemeProvider>
            <ThemedStatusBar />
            <AuthProvider>
              <SessionKeeper>
                <ErrorBoundary goHome={() => router.replace("/")} restart={restartApp}>
                  <RootNavigation />
                </ErrorBoundary>
              </SessionKeeper>
              <PwaBanners />
              <DialogHost />
              <PasskeyOffer />
            </AuthProvider>
            <ToastHost />
            <WebTooltips />
          </ThemeProvider>
        </SafeAreaProvider>
      </KeyboardProvider>
    </GestureHandlerRootView>
  );
}
