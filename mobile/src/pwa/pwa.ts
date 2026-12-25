/**
 * The web app as an installable PWA: service worker registration, the browser's install offer, and online state.
 * Imported once from the root layout; does nothing on iOS/Android native builds.
 *
 * - The service worker (public/sw.js) registers in production web builds over HTTPS only. In development any
 *   registered worker is removed, so a development bundle is never cached.
 * - `beforeinstallprompt` fires once, early: it is captured here at start-up, before any screen mounts.
 */
import { useSyncExternalStore } from "react";
import { Platform } from "react-native";
import { atHelpdesk } from "@/src/navigation/helpdesk";
import { reportCaught } from "@/src/utils/reportError";

type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> };

const isWeb = Platform.OS === "web" && typeof window !== "undefined";
let offer: InstallEvent | null = null;
let installed = false;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

/** The two apps this site installs as: TradeApp, and the help desk at its own address (#1554). The help desk's page
 *  arrives with its own head (scripts/helpdesk-page.js); moving between them inside the app switches it here. */
const APPS = {
  tradeapp: { title: "TradeApp", short: "TradeApp", manifest: "/manifest.webmanifest", touch: "/icons/apple-touch-icon.png", tab: "/favicon.ico" },
  helpdesk: { title: "TradeApp Helpdesk", short: "Helpdesk", manifest: "/helpdesk.webmanifest",
    touch: "/icons/helpdesk/apple-touch-icon.png", tab: "/icons/helpdesk/icon-192.png" },
};

export function showApp(path: string) {
  if (!isWeb || typeof document === "undefined") return;
  const app = atHelpdesk(path) ? APPS.helpdesk : APPS.tradeapp;
  const set = (tag: string, name: string, value: string) => document.head.querySelector(tag)?.setAttribute(name, value);
  if (document.head.querySelector('link[rel="manifest"]')?.getAttribute("href") === app.manifest) return;
  set('link[rel="manifest"]', "href", app.manifest);
  set('link[rel="apple-touch-icon"]', "href", app.touch);
  set('link[rel="icon"]', "href", app.tab);
  set('meta[name="apple-mobile-web-app-title"]', "content", app.short);
  document.title = app.title;
  offer = null;  // the browser's offer was for the other app: it makes a new one for this manifest
  installed = false;
  notify();
}

export function registerServiceWorker() {
  if (!isWeb || !("serviceWorker" in navigator)) return;
  const sw = navigator.serviceWorker;
  if (__DEV__) {
    sw.getRegistrations().then((rs) => rs.forEach((r) => r.unregister())).catch(() => undefined);  // silent-ok: development only: an old worker left behind is harmless
    return;
  }
  if (location.protocol !== "https:" && location.hostname !== "localhost") return;
  const go = () => sw.register("/sw.js", { scope: "/", updateViaCache: "none" }).catch(reportCaught("register the service worker"));
  if (document.readyState === "complete") go();
  else window.addEventListener("load", go, { once: true });
}

if (isWeb) {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();  // our own, quieter prompt (InstallBanner) instead of the browser's mini-bar
    offer = e as InstallEvent;
    notify();
  });
  window.addEventListener("appinstalled", () => { offer = null; installed = true; notify(); });
  window.addEventListener("online", notify);
  window.addEventListener("offline", notify);
}

export function isStandalone(): boolean {
  if (!isWeb) return false;
  return window.matchMedia?.("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
}

/** iPhone and iPad (including iPadOS reporting as a Mac): no install prompt; Share > Add to Home Screen instead. */
export function isIos(): boolean {
  if (!isWeb) return false;
  const ua = navigator.userAgent;
  return /iphone|ipad|ipod/i.test(ua) || (/macintosh/i.test(ua) && navigator.maxTouchPoints > 1);
}

/** Android browsers that can only add a home-screen shortcut, which Android badges with the browser's own icon
 *  (#251): only Chrome and Samsung Internet install the site as an app. Brave reports a Chrome user agent, so it is
 *  told apart by navigator.brave. */
export function androidWithoutInstall(ua: string, brave: boolean): boolean {
  return /android/i.test(ua) && (brave || /firefox|edga|opr\/|opera|duckduckgo|yabrowser|ucbrowser|miuibrowser|vivaldi/i.test(ua));
}

export function isAndroidWithoutInstall(): boolean {
  return isWeb && androidWithoutInstall(navigator.userAgent, !!(navigator as { brave?: unknown }).brave);
}

/** Show the browser's install dialog; resolves true when the user accepts. */
export async function promptInstall(): Promise<boolean> {
  const e = offer;
  if (!e) return false;
  offer = null;  // a prompt can be shown once
  notify();
  await e.prompt();
  return (await e.userChoice).outcome === "accepted";
}

export type InstallState = "installed" | "prompt" | "ios" | "android-chrome" | "unavailable";

function installState(): InstallState {
  if (!isWeb) return "unavailable";
  if (installed || isStandalone()) return "installed";
  if (offer) return "prompt";
  if (isIos()) return "ios";
  return isAndroidWithoutInstall() ? "android-chrome" : "unavailable";
}

export function useInstallState(): InstallState {
  return useSyncExternalStore(subscribe, installState, () => "unavailable");
}

export function useOnline(): boolean {
  return useSyncExternalStore(subscribe, () => !isWeb || navigator.onLine !== false, () => true);
}
