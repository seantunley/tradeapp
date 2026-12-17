import { Platform } from "react-native";
import { apiFetch } from "@/src/api";
import { reportError } from "@/src/utils/reportError";
import { storage } from "@/src/utils/storage";
import { emptyForm, Form } from "./model";

const KEY = "tradeapp.dealer-onboarding.capability.v1";
type Draft = { token?: string; revision: number; step: number; data: Form; submitted?: boolean; reference?: string;
  email_verification?: boolean; verified_email?: string;
  documents?: UploadedDocument[]; documents_available?: boolean };
type Command = { action: "start" | "read" | "save" | "discard" | "send_link" | "resume" | "send_code" | "verify_email";
  token?: string; data?: Form; step?: number; revision?: number; grant?: string; code?: string };

export function draftCommand(command: Command, headers?: Record<string, string>): Promise<Draft> {
  return apiFetch("/api/access-requests/draft", { method: "POST", headers, body: JSON.stringify(command) });
}
export async function loadCapability() { return storage.secureGet(KEY, ""); }
export async function keepCapability(token: string) { return storage.secureSet(KEY, token); }
export async function forgetCapability() { return storage.secureRemove(KEY); }
export function initialForm(referral: string): Form {
  return { ...emptyForm, regions: [], additional_sites: [], referral_code: /^[A-Za-z0-9-]{1,20}$/.test(referral) ? referral.toUpperCase() : "" };
}
export function errorMessage(e: unknown) {
  if (e instanceof Error && e.message && e.message !== "[object Object]" && !e.message.includes("[object Object]")) return e.message;
  return "We couldn't complete that action. Check your details and connection, then try again.";
}

/** Supporting documents (#728): each file goes up on its own, as its bytes, with the draft's capability in a header
 * (never the URL). The server checks it, seals it in private storage and lists it on the draft. The applicant never
 * reads a file back; admins open them from the application review. Off (informational only) without private storage. */
export type DocumentKind = "registration" | "address" | "other";
export type UploadedDocument = { id: string; kind: DocumentKind; label: string; type: string; size: number; uploaded_at: string };
export const DOCUMENT_KINDS: { kind: DocumentKind; title: string; note: string }[] = [
  { kind: "registration", title: "Company registration documents (where applicable)", note: "Confirms the registered business and its legal identity." },
  { kind: "address", title: "Proof of dealership trading address", note: "Confirms the location from which your dealership trades." },
  { kind: "other", title: "Other verification documents", note: "Anything else that helps us verify your dealership." },
];
export const MAX_DOCUMENTS = 8;
export const MAX_DOCUMENT_MB = 10;

/** Upload one file. With `onProgress` it goes by XMLHttpRequest, the only way a browser or the app reports how much of
 *  a body has been sent (#1151): the share sent, 0 to 1. The request is the same either way: the file's own bytes, the
 *  capability in a header, no sign-in (the draft is anonymous). A server error is reported as apiFetch would (#290). */
export async function uploadDocument(token: string, kind: DocumentKind, body: Blob, onProgress?: (sent: number) => void, where: DocumentsFor = "draft"): Promise<UploadedDocument[]> {
  const path = `/api/access-requests/${where}/documents?kind=${kind}`;
  const headers: Record<string, string> = { "Content-Type": body.type || "application/octet-stream", [where === "draft" ? "X-Draft-Token" : "X-Reply-Token"]: token };
  const r = onProgress && typeof XMLHttpRequest !== "undefined"
    ? await sendWithProgress(path, body, headers, onProgress)
    : await apiFetch(path, { method: "POST", body, headers });
  if (!r?.document?.id || !Array.isArray(r.documents)) throw new Error("The upload finished without a reference. Please try again.");
  return r.documents;  // the whole list as the server has it now, other windows' changes included
}

const UPLOAD_TIMEOUT_MS = 10 * 60_000; // a 10 MB file on a very slow connection

function sendWithProgress(path: string, body: Blob, headers: Record<string, string>, onProgress: (sent: number) => void): Promise<any> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${process.env.EXPO_PUBLIC_BACKEND_URL ?? ""}${path}`);
    for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
    if (Platform.OS === "ios" || Platform.OS === "android") xhr.setRequestHeader("X-TradeApp-Platform", Platform.OS);
    xhr.timeout = UPLOAD_TIMEOUT_MS;
    xhr.upload.onprogress = (e) => { if (e.lengthComputable && e.total > 0) onProgress(Math.min(1, e.loaded / e.total)); };
    const lost = () => {
      reportError("request", "upload got no answer", { action: "POST " + path.split("?")[0], status: 0 });
      reject(new Error("The upload didn't finish. Check your connection, then try again."));
    };
    xhr.onerror = lost;
    xhr.ontimeout = lost;
    xhr.onload = () => {
      let data: any = null;
      try { data = xhr.responseText ? JSON.parse(xhr.responseText) : null; } catch { data = null; }
      if (xhr.status >= 200 && xhr.status < 300) { onProgress(1); resolve(data); return; }
      if (xhr.status >= 500) reportError("request", data?.detail || `HTTP ${xhr.status}`, { action: "POST " + path.split("?")[0], status: xhr.status });
      const detail = typeof data?.detail === "string" ? data.detail : "";
      reject(Object.assign(new Error(detail || `HTTP ${xhr.status}`), { status: xhr.status }));
    };
    xhr.send(body);
  });
}
export async function removeDocument(token: string, id: string, where: DocumentsFor = "draft"): Promise<UploadedDocument[]> {
  const r = await apiFetch(`/api/access-requests/${where}/documents/delete`, { method: "POST", body: JSON.stringify({ token, id }) });
  return r.documents;
}
export function documentSize(bytes: number) {
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** The Review step's line for supporting documents: files the draft holds are always shown, even when uploads are
 *  off on the server, because they will be sent (#728 review). Null hides the card. */
export function documentSummary(documents: UploadedDocument[], available: boolean): string | null {
  if (documents.length) return `${documents.length} ${documents.length === 1 ? "file" : "files"} uploaded`;
  return available ? "None uploaded (optional)" : null;
}

/** Whose files: an open draft's, or the answer to a question from the TradeAPP team (#724). */
export type DocumentsFor = "draft" | "reply";

/** A one-time link's secret (#724, #727). It travels in the URL fragment, which the browser never sends to a server,
 *  so no server log, proxy or analytics sees it. Read once and then wiped from the address bar and history, so a
 *  shared screen or a reload never shows or reuses it. "" when the fragment holds none. */
export function grantFromHash(hash: string, name: "resume" | "token" | "purchase"): string {
  const found = new RegExp(`(?:^#|&)${name}=([a-f0-9]{64})(?:&|$)`).exec(hash || "");
  return found ? found[1] : "";
}
export function readGrant(name: "resume" | "token" | "purchase"): string {
  if (Platform.OS !== "web" || typeof window === "undefined") return "";
  return grantFromHash(window.location.hash, name);
}
/** Wipe the fragment once its secret is held in memory (called from an effect, after the first render). */
export function forgetHash() {
  if (Platform.OS !== "web" || typeof window === "undefined" || !window.location.hash) return;
  window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
}

/** Same-address check the server makes, as the applicant sees it: case and spaces don't matter. */
export const sameEmail = (a?: string, b?: string) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();
