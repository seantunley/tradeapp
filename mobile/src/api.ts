import { Platform } from "react-native";
import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";
import { storage } from "@/src/utils/storage";
import { configureErrorReports, reportError, retryErrorReports } from "@/src/utils/reportError";
import { authGeneration, bumpAuthGeneration } from "@/src/context/authGeneration";
import { apiTarget, clock, configureClientPerformance, PERF_ENABLED, recordPerf } from "@/src/utils/clientPerformance";

const BASE_URL = process.env.EXPO_PUBLIC_BACKEND_URL;
export const TOKEN_KEY = "app.auth.token";
/** A read started before a successful write cannot be shared with a later reader. */
export let committedWriteVersion = 0;

/**
 * SEC-11 (#71): in the browser with EXPO_PUBLIC_WEB_SESSION_COOKIE=true the session lives in an HttpOnly cookie the
 * server sets (backend core/session_cookie.py), so no script on the page can read it. It needs the app and the API
 * on one site (app. and api.tradeapp.co.za) and WEB_SESSION_COOKIE on the server. Phones keep a bearer token.
 */
export const COOKIE_SESSION = Platform.OS === "web" && process.env.EXPO_PUBLIC_WEB_SESSION_COOKIE === "true";

/** A request's session: the cookie (sent with credentials, and the header that proves it came from the app), plus
 *  a bearer token if one is stored (always on phones; on the web only if the server still answers with tokens). */
export async function withSession(init: RequestInit = {}): Promise<RequestInit> {
  const headers: Record<string, string> = { ...((init.headers as Record<string, string>) || {}) };
  const token = await storage.secureGet<string>(TOKEN_KEY, "");
  if (token) headers["Authorization"] = `Bearer ${token}`;
  if (!COOKIE_SESSION) return { ...init, headers };
  return { ...init, headers: { ...headers, "X-Session-Transport": "cookie" }, credentials: "include" };
}

/** Keeps the session token an answer carried (sign-in, step-up, factor changes). In cookie mode there is none:
 *  the server already set the cookie. */
export async function keepSession(token?: string | null) {
  bumpAuthGeneration(); // a new session: whatever the last one left open is stale
  if (token) await storage.secureSet(TOKEN_KEY, token);
}

/** Ends this device's session: forgets the token, and in cookie mode asks the server to expire the cookie. */
export async function endSession() {
  bumpAuthGeneration();
  await storage.secureRemove(TOKEN_KEY);
  if (COOKIE_SESSION) {
    await fetch(`${BASE_URL}/api/auth/logout`, await withSession({ method: "POST" })).catch(() => undefined);
  }
}

// Error reports go straight to fetch, not through apiFetch, so a failing report can never report itself.
// A refusal or a server error is a failed send (with its status), so reportError keeps the report and sends it again.
// A report kept for later carries the session it happened in. If the session has changed by the time it is sent
// (signed out, someone else signed in, another dealership), it goes with no session, so the server never names the
// person signed in now on a report from someone else's screen.
configureErrorReports(async (body, sameSession) => {
  const captured = authGeneration();
  // No session unless it is still the right one. "omit" also keeps the browser from adding the session cookie on its
  // own: on the web the API is the same origin, where fetch sends cookies unless told not to.
  const plain: RequestInit = { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), credentials: "omit" };
  let init = plain;
  if (sameSession) {
    const withIt = await withSession(plain);
    if (captured === authGeneration()) init = withIt;  // still the same session after the token was read
  }
  const res = await fetch(`${BASE_URL}/api/client-errors`, init);
  if (!res.ok) throw Object.assign(new Error(`Error report refused (HTTP ${res.status})`), { status: res.status });
}, Platform.OS, authGeneration);

configureClientPerformance(async (events, generation, signal) => {
  const init = await withSession({ method: "POST", signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ events }) });
  if (generation !== authGeneration() || signal.aborted) return;
  if (!(init.headers as Record<string, string>)["Authorization"] && !COOKIE_SESSION) return;
  return (await fetch(`${BASE_URL}/api/operations/client-performance`, init)).status;
});

// Called when the server rejects the session (401) mid-use, so the app returns to the login screen
// instead of every call failing. Registered by AuthProvider.
// It gets the server's reason (e.g. "Sign in again with your passkey or authenticator code.") to show there.
let onUnauthorized: ((reason?: string) => void) | null = null;
export function setUnauthorizedHandler(handler: ((reason?: string) => void) | null) {
  onUnauthorized = handler;
}

// Dealer groups: the dealership a group manager is working in, or "all" (see features/groups). Sent with every
// request; the server checks it is one of theirs and ignores it for everyone else.
let actingDealership: string | null = null;
const actingListeners = new Set<() => void>();
export function getActingDealership() {
  return actingDealership;
}
export function setActingDealership(id: string | null) {
  if (id === actingDealership) return;
  bumpAuthGeneration(); // requests now act for another dealership
  actingDealership = id;
  actingListeners.forEach((l) => l());
}
// In "all" view the server accepts changes only for the dealership named, so a screen showing one record (a
// vehicle) names that record's dealership for the changes made from it. Reads keep "all".
let recordDealership: string | null = null;
export function setRecordDealership(id: string | null) {
  recordDealership = id;
}
export function subscribeActingDealership(listener: () => void) {
  actingListeners.add(listener);
  return () => {
    actingListeners.delete(listener);
  };
}

/** A request not sent because the session changed after it was asked for (#252). Quiet: toast.error skips it. */
export class SessionChanged extends Error {
  status = 0;
  cancelled = true;
  constructor() {
    super("The session changed, so this wasn't sent.");
    this.name = "SessionChanged";
  }
}

/** `generation`: the session generation (src/context/authGeneration.ts) the action was decided under, e.g. when a
 * confirmation opened; the request is refused if the session has changed since. Without it, the generation at the
 * call is used. Either way the request goes out with the session and dealership it was asked for, or not at all. */
export async function apiFetch(path: string, { generation, ...options }: RequestInit & { generation?: number } = {}) {
  const asked = generation ?? authGeneration();
  const writing = (options.method || "GET").toUpperCase() !== "GET";
  const forRequest = actingDealership === "all" && writing && recordDealership ? recordDealership : actingDealership;
  if (asked !== authGeneration()) throw new SessionChanged();
  const init = await withSession({
    ...options,
    headers: {
      // FormData sets its own multipart Content-Type (with the boundary); JSON is the default otherwise.
      ...(options.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
      ...((options.headers as Record<string, string>) || {}),
    },
  });
  if (asked !== authGeneration()) throw new SessionChanged(); // signed in, out or switched while the token was read
  const headers = init.headers as Record<string, string>;
  const signedIn = !!headers["Authorization"] || COOKIE_SESSION;
  if (forRequest && !headers["X-Dealership-Id"]) headers["X-Dealership-Id"] = forRequest;
  // Nothing fails silently (#290): a request that got no answer, or a server error, is reported to the server's
  // System log whatever the calling screen does with it. Never the body or the query string.
  const action = `${(options.method || "GET").toUpperCase()} ${path.split("?")[0]}`;
  const target = PERF_ENABLED && signedIn && !writing ? apiTarget(path) : null;
  const start = target ? clock() : 0;
  let res: Response;
  try {
    res = await fetch(`${BASE_URL}${path}`, init);
  } catch (e: any) {
    // the report belongs to the session the request was sent with, even if someone else has signed in since
    if (target) recordPerf("api", target, "network", e?.name === "AbortError" ? "cancelled" : "failed", start, asked);
    if (e?.name !== "AbortError") reportError("request", e, { action, status: 0, session: asked });
    throw e;
  }
  const text = await res.text().catch((e) => {
    if (target) recordPerf("api", target, "network", e?.name === "AbortError" ? "cancelled" : "failed", start, asked);
    throw e;
  });
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  if (target) recordPerf("api", target, "network", res.ok ? "ok" : res.status >= 500 ? "failed" : "refused", start, asked, res.status);
  if (!res.ok) {
    // Only the session this request was sent under can be ended by its 401: a late 401 from an old session must
    // never sign out whoever is signed in now.
    if (res.status === 401 && signedIn && asked === authGeneration() && !path.startsWith("/api/auth/login")) {
      onUnauthorized?.(data?.detail);
    }
    if (res.status >= 500) {
      reportError("request", data?.detail || `HTTP ${res.status}`, { action, status: res.status, requestId: res.headers?.get?.("x-request-id") || "", session: asked });
    }
    const err = new Error(data?.detail || data?.message || `HTTP ${res.status}`);
    (err as any).status = res.status;
    (err as any).data = data;
    // Asked with no session: signed out, or a screen reloading as its user signs out. The sign-in screen is already
    // the answer, so the error is quiet (toast.error skips it). Sign-in steps themselves (/api/auth/...) still report.
    if (res.status === 401 && !signedIn && !path.startsWith("/api/auth/")) (err as any).cancelled = true;
    throw err;
  }
  if (writing) committedWriteVersion++;
  void retryErrorReports();  // the server answered: any error report that couldn't be sent goes now
  return data;
}


/**
 * Build a fully-qualified URL for a backend asset (PDF, image, etc.).
 * Used when opening a file in a new tab / hitting a Response endpoint
 * that isn't going through the JSON `apiFetch` helper.
 *
 * Example: `buildAssetUrl("/api/submissions/xyz/valuation.pdf")`
 * → `"https://api.example.com/api/submissions/xyz/valuation.pdf"`
 */
/** A URL for a signed-in document that opens outside the app (in-app browser, file download), which can't send
 *  the sign-in header. It carries a five-minute grant for this one path, never the sign-in token itself. */
export async function grantedUrl(path: string, query = ""): Promise<string> {
  const [bare, own] = path.split("?");
  const { token } = await apiFetch("/api/auth/download-grant", { method: "POST", body: JSON.stringify({ path: bare }) });
  const params = [own, query, `access_token=${encodeURIComponent(token)}`].filter(Boolean).join("&");
  return `${BASE_URL}${bare}?${params}`;
}

export function buildAssetUrl(path: string): string {
  const base = (BASE_URL || "").replace(/\/$/, "");
  if (!path) return base;
  return `${base}${path.startsWith("/") ? path : `/${path}`}`;
}

/** An image a light list names by link (`image_url`, an API path with its grant, #592), or carries inline. */
export const listImageUri = (x: { image_url?: string | null; image_base64?: string | null }) =>
  (x.image_url ? buildAssetUrl(x.image_url) : x.image_base64) || null;


/**
 * Fetch an authenticated PDF from the backend and open it: a new browser tab on web, the system PDF viewer /
 * share sheet on iOS and Android. Handles the Bearer-token auth that `window.open()` can't attach.
 */
export async function openAuthedPdf(path: string, filename?: string): Promise<void> {
  const session = await withSession();
  if (Platform.OS !== "web") {
    // Native (APP-7): there is no window to open a blob in. Download with the sign-in header into the cache,
    // then hand the file to the system viewer / share sheet. The token travels in a header, never the URL.
    const name = (filename || "document.pdf").replace(/[^A-Za-z0-9._-]+/g, "_");
    const dl = await FileSystem.downloadAsync(buildAssetUrl(path), `${FileSystem.cacheDirectory}${name}`, {
      headers: session.headers as Record<string, string>,
    });
    if (dl.status !== 200) throw new Error(`Failed to fetch PDF (HTTP ${dl.status})`);
    if (!(await Sharing.isAvailableAsync())) throw new Error("This device can't open PDFs from the app.");
    await Sharing.shareAsync(dl.uri, { mimeType: "application/pdf", UTI: "com.adobe.pdf", dialogTitle: name });
    return;
  }
  const res = await fetch(buildAssetUrl(path), session);
  if (!res.ok) {
    throw new Error(`Failed to fetch PDF (HTTP ${res.status})`);
  }
  const blob = await res.blob();
  if (typeof window !== "undefined" && (window as any).URL?.createObjectURL) {
    const url = (window as any).URL.createObjectURL(blob);
    const win = (window as any).open?.(url, "_blank");
    if (!win) {
      // Popup blocked — fall back to a download link.
      const a = (window as any).document.createElement("a");
      a.href = url;
      a.download = filename || "document.pdf";
      a.click();
    }
    // Release the object URL after a delay so the tab has time to load.
    setTimeout(() => { try { (window as any).URL.revokeObjectURL(url); } catch (e) { console.warn("Ignored error:", e); } }, 60_000);
  }
}
