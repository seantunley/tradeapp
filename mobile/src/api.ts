import { Platform } from "react-native";
import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";
import { storage } from "@/src/utils/storage";

const BASE_URL = process.env.EXPO_PUBLIC_BACKEND_URL;
export const TOKEN_KEY = "app.auth.token";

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

export async function apiFetch(path: string, options: RequestInit = {}) {
  const token = await storage.secureGet<string>(TOKEN_KEY, "");
  const headers: Record<string, string> = {
    // FormData sets its own multipart Content-Type (with the boundary); JSON is the default otherwise.
    ...(options.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
    ...((options.headers as Record<string, string>) || {}),
  };
  if (token) headers["Authorization"] = `Bearer ${token}`;
  const writing = (options.method || "GET").toUpperCase() !== "GET";
  const forRequest = actingDealership === "all" && writing && recordDealership ? recordDealership : actingDealership;
  if (forRequest && !headers["X-Dealership-Id"]) headers["X-Dealership-Id"] = forRequest;
  const res = await fetch(`${BASE_URL}${path}`, { ...options, headers });
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    if (res.status === 401 && token && !path.startsWith("/api/auth/login")) onUnauthorized?.(data?.detail);
    const err = new Error(data?.detail || data?.message || `HTTP ${res.status}`);
    (err as any).status = res.status;
    (err as any).data = data;
    throw err;
  }
  return data;
}


/**
 * Build a fully-qualified URL for a backend asset (PDF, image, etc.).
 * Used when opening a file in a new tab / hitting a Response endpoint
 * that isn't going through the JSON `apiFetch` helper.
 *
 * Example: `buildAssetUrl("/api/admin/dealerships/xyz/statement.pdf")`
 * → `"https://api.example.com/api/admin/dealerships/xyz/statement.pdf"`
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


/**
 * Fetch an authenticated PDF from the backend and open it: a new browser tab on web, the system PDF viewer /
 * share sheet on iOS and Android. Handles the Bearer-token auth that `window.open()` can't attach.
 */
export async function openAuthedPdf(path: string, filename?: string): Promise<void> {
  const token = await storage.secureGet<string>(TOKEN_KEY, "");
  if (Platform.OS !== "web") {
    // Native (APP-7): there is no window to open a blob in. Download with the sign-in header into the cache,
    // then hand the file to the system viewer / share sheet. The token travels in a header, never the URL.
    const name = (filename || "document.pdf").replace(/[^A-Za-z0-9._-]+/g, "_");
    const dl = await FileSystem.downloadAsync(buildAssetUrl(path), `${FileSystem.cacheDirectory}${name}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (dl.status !== 200) throw new Error(`Failed to fetch PDF (HTTP ${dl.status})`);
    if (!(await Sharing.isAvailableAsync())) throw new Error("This device can't open PDFs from the app.");
    await Sharing.shareAsync(dl.uri, { mimeType: "application/pdf", UTI: "com.adobe.pdf", dialogTitle: name });
    return;
  }
  const res = await fetch(buildAssetUrl(path), {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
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
