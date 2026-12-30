/**
 * Web push (#178): notifications to this browser or installed web app, for the user signed in here. Same rules as
 * the phone apps: the notification carries only a generic message and an event id, and the details come from the
 * server for the signed-in recipient only (/api/push/events/{id}).
 *
 * - Turning it on needs a tap (browsers refuse permission prompts that aren't): enableWebPush() from a button.
 * - At sign-in, a browser that already allowed notifications is re-registered silently, so it moves to the user
 *   now signed in (syncWebPush). At sign-out it is released and unsubscribed (AuthContext.logout).
 * - iPhone and iPad: only once the app is added to the Home Screen (iOS 16.4+); elsewhere it is unsupported.
 * - Needs the service worker, which registers in production web builds only; in development it says unavailable.
 */
import { Platform } from "react-native";
import { apiFetch } from "@/src/api";
import { storage } from "@/src/utils/storage";
import { reportCaught } from "@/src/utils/reportError";

// Shared with AuthContext, which releases the device at sign-out (phones and browsers alike).
export const PUSH_DEVICE_KEY = "app.push.device_token";
export const PUSH_SECRET_KEY = "app.push.device_secret";

/** Kept once push is turned off here (#1613). The browser still allows it, so without this the next start would turn it
 *  on again. It is the device's, so it holds for whoever signs in here, until someone selects Turn on. */
const PUSH_OFF_KEY = "app.push.turned_off";

/** "off": turned off here in Profile. "default": never turned on, or lost. Both offer Turn on. */
export type WebPushState = "unsupported" | "off-on-server" | "default" | "off" | "denied" | "on";

const isWeb = Platform.OS === "web" && typeof window !== "undefined";

export function webPushSupported(): boolean {
  return isWeb && window.isSecureContext && "serviceWorker" in navigator && "PushManager" in window
    && "Notification" in window;
}

let serverKey: Promise<string | null> | null = null;
function publicKey(): Promise<string | null> {  // asked once per page load; null when web push is off on the server
  serverKey ??= apiFetch("/api/push/web-key").then((r) => r?.public_key || null).catch(() => { serverKey = null; return null; });
  return serverKey;
}

async function registration(): Promise<ServiceWorkerRegistration | null> {
  try { return (await navigator.serviceWorker.getRegistration("/")) ?? null; } catch { return null; }
}

/** What the Profile screen and the banner show. */
export async function webPushState(): Promise<WebPushState> {
  const reg = webPushSupported() ? await registration() : null;
  if (!reg) return "unsupported";
  if (!(await publicKey())) return "off-on-server";
  if (Notification.permission === "denied") return "denied";
  if (await storage.secureGet<string>(PUSH_OFF_KEY, "")) return "off";
  if (Notification.permission !== "granted") return "default";
  if (!(await storage.secureGet<string>(PUSH_DEVICE_KEY, ""))) return "default";
  // A stored device token with no live subscription (the browser dropped it) is not "on": Turn on subscribes again (#1386).
  // silent-ok: an unreadable subscription reads as not on, which offers Turn on; turning on reports its own failures.
  return (await reg.pushManager.getSubscription().catch(() => null)) ? "on" : "default";
}

function keyBytes(b64url: string): Uint8Array {
  const raw = atob(b64url.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (b64url.length % 4)) % 4));
  return Uint8Array.from(raw, (ch) => ch.charCodeAt(0));
}

/** Subscribe this browser and bind it to the signed-in user. Needs permission already granted. */
async function subscribeAndRegister(): Promise<boolean> {
  const [reg, key] = await Promise.all([registration(), publicKey(), leaving]);
  if (!reg || !key) return false;
  // ponytail: an existing subscription is reused; if the server's VAPID key is ever rotated, sign-out (which
  // unsubscribes) and turning it on again picks up the new key.
  const sub = (await reg.pushManager.getSubscription())
    ?? await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) as BufferSource });
  const res = await apiFetch("/api/register-push", {
    method: "POST",
    body: JSON.stringify({ platform: "web", device_token: JSON.stringify(sub.toJSON()) }),
  });
  await storage.secureSet(PUSH_DEVICE_KEY, res?.device_token || "");
  if (res?.device_secret) await storage.secureSet(PUSH_SECRET_KEY, res.device_secret);
  return true;
}

/** From a tap: ask the browser, then subscribe. */
export async function enableWebPush(): Promise<WebPushState> {
  const state = await webPushState();
  if (state !== "default" && state !== "off") return state;
  if ((await Notification.requestPermission()) !== "granted") return Notification.permission === "denied" ? "denied" : state;
  // Storage answers false instead of throwing. Left behind, the mark would switch this device off again at the next start.
  if (state === "off" && !(await storage.secureRemove(PUSH_OFF_KEY))) throw new Error("couldn't clear the turned-off mark");
  return (await subscribeAndRegister()) ? "on" : "unsupported";
}

/** Before the device is released: remember that it was turned off here, so a start or a sign-in leaves it off. False when
 *  this browser couldn't store that: the next start turns it on again, so the person has to be told. */
export const keepWebPushOff = () => storage.secureSet(PUSH_OFF_KEY, "1");

/** At sign-in or start-up: re-register silently if this browser already allowed notifications. Never prompts. */
export async function syncWebPush(): Promise<void> {
  if (!webPushSupported() || Notification.permission !== "granted") return;
  if (await storage.secureGet<string>(PUSH_OFF_KEY, "")) return;
  try { await subscribeAndRegister(); } catch (caught) { reportCaught("register web push again")(caught); }
}

// The unsubscribe of the person who signed out last. The next one waits for it (a few seconds at most), or their new
// registration would be on the subscription that is being dropped.
let leaving: Promise<unknown> = Promise.resolve();

/** At sign-out, with the server release: drop the browser's subscription so nothing more arrives here. */
export async function unsubscribeWebPush(): Promise<void> {
  if (!webPushSupported()) return;
  const drop = async () => {
    try { await (await (await registration())?.pushManager.getSubscription())?.unsubscribe(); } catch { /* silent-ok: best effort: the server releases this browser too */ }
  };
  const dropped = drop();
  leaving = Promise.race([dropped, new Promise((r) => setTimeout(r, 8_000))]);
  await dropped;
}
