/**
 * Cloudflare Turnstile widget — web-only.
 *
 * This portal is a mobile-web funnel; on native (Expo Go / built app) we
 * render a soft-fail notice pointing the user at the web URL, because
 * Turnstile has no supported native SDK (a WebView-based bridge is out
 * of scope for the MVP).
 *
 * Usage:
 *   <TurnstileWidget
 *     siteKey={process.env.EXPO_PUBLIC_TURNSTILE_SITE_KEY}
 *     action="public_valuation"
 *     onVerify={(token) => setToken(token)}
 *     onExpire={() => setToken(null)}
 *   />
 *
 * The check always runs, but its box is drawn only when Cloudflare needs a click (#929): until then it takes no room.
 * `onInteractive` says when the box appears.
 */
import { useEffect, useRef, useCallback } from "react";
import { Platform, View, Text, StyleSheet } from "react-native";

declare global {
  interface Window {
    turnstile?: {
      render: (el: HTMLElement, opts: any) => string;
      remove: (id: string) => void;
      reset: (id?: string) => void;
    };
    __fbTurnstileCbCounter?: number;
  }
}

const SCRIPT_ID = "cf-turnstile-script";
const SCRIPT_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js";

let loading: Promise<void> | undefined;

// A failed script has already fired its error event. Never attach a retry to that dead node.
export function ensureScriptLoaded(): Promise<void> {
  if (window.turnstile) return Promise.resolve();
  if (loading) return loading;
  document.getElementById(SCRIPT_ID)?.remove();
  const script = document.createElement("script");
  script.id = SCRIPT_ID;
  script.src = SCRIPT_SRC + "?render=explicit";
  script.async = true;
  loading = new Promise<void>((resolve, reject) => {
    const finish = () => {
      clearTimeout(timer);
      script.onload = script.onerror = null;
      if (window.turnstile) resolve();
      else {
        script.remove();
        reject(new Error("Verification unavailable"));
      }
    };
    const timer = setTimeout(finish, 10000);
    script.onload = finish;
    script.onerror = finish;
    document.head.appendChild(script);
  }).finally(() => { loading = undefined; });
  return loading;
}

type Props = {
  siteKey: string;
  action?: string;
  theme?: "light" | "dark" | "auto";
  onVerify: (token: string) => void;
  onInteractive?: () => void;
  onExpire?: () => void;
  onError?: (err?: string) => void;
};

export default function TurnstileWidget({
  siteKey,
  action = "public_valuation",
  theme = "light",
  onVerify,
  onInteractive,
  onExpire,
  onError,
}: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);

  const setContainer = useCallback((node: any) => {
    containerRef.current = node as HTMLDivElement | null;
  }, []);

  useEffect(() => {
    if (Platform.OS !== "web") return;
    let cancelled = false;
    (async () => {
      try {
        await ensureScriptLoaded();
      } catch {
        if (!cancelled) onError?.("load");
        return;
      }
      if (cancelled) return;
      if (!window.turnstile || !containerRef.current) {
        onError?.("load");
        return;
      }
      try {
        widgetIdRef.current = window.turnstile.render(containerRef.current, {
          sitekey: siteKey,
          action,
          theme,
          retry: "never",
          "refresh-expired": "manual",
          "refresh-timeout": "manual",
          "timeout-callback": () => { if (!cancelled) onError?.("timeout"); },
          appearance: "interaction-only",
          size: "flexible", // the width of its container (300 px at least)
          "before-interactive-callback": () => { if (!cancelled) onInteractive?.(); },
          callback: (token: string) => { if (!cancelled) onVerify(token); },
          "expired-callback": () => { if (!cancelled) onExpire?.(); },
          "error-callback": () => { if (!cancelled) onError?.("widget"); return true; },
        });
      } catch {
        if (!cancelled) onError?.("widget");
      }
    })();
    return () => {
      cancelled = true;
      try {
        if (widgetIdRef.current && window.turnstile?.remove) {
          window.turnstile.remove(widgetIdRef.current);
        }
      } catch (e) { console.warn("Ignored error:", e); }
      widgetIdRef.current = null;
    };
    // We intentionally re-run only when the key/action change — callbacks
    // are captured by closure inside render() and shouldn't retrigger
    // re-init on every parent re-render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [siteKey, action, theme]);

  if (Platform.OS !== "web") {
    return (
      <View style={styles.nativeFallback}>
        <Text style={styles.nativeText}>
          For anti-abuse reasons, this form must be completed in a web browser.
          Please open the link on your phone{"\u2019"}s browser to continue.
        </Text>
      </View>
    );
  }

  // React Native Web treats a bare <View> as a <div>. To make the
  // Turnstile script happy we need a real DOM node reference — react-dom
  // gives us that via `ref` on a View which forwards to the underlying
  // div. We use a nested JSX pass-through div for maximum compatibility.
  return (
    // @ts-ignore — DOM-only prop path is fine on web
    <div ref={setContainer as any} style={{ width: "100%", lineHeight: 0 }} />
  );
}

const styles = StyleSheet.create({
  nativeFallback: {
    padding: 12,
    borderRadius: 8,
    backgroundColor: "#FFF8E1",
    borderColor: "#F0C33C",
    borderWidth: 1,
  },
  nativeText: {
    fontSize: 13,
    color: "#5D4300",
    lineHeight: 18,
  },
});
