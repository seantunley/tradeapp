import { apiFetch } from "@/src/api";
import { storage } from "@/src/utils/storage";
import { emptyForm, Form } from "./model";

const KEY = "tradeapp.dealer-onboarding.capability.v1";
type Draft = { token?: string; revision: number; step: number; data: Form; submitted?: boolean; reference?: string;
  documents?: UploadedDocument[]; documents_available?: boolean };
type Command = { action: "start" | "read" | "save" | "discard"; token?: string; data?: Form; step?: number; revision?: number };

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

export async function uploadDocument(token: string, kind: DocumentKind, body: Blob): Promise<UploadedDocument[]> {
  const r = await apiFetch(`/api/access-requests/draft/documents?kind=${kind}`, {
    method: "POST", body, headers: { "Content-Type": body.type || "application/octet-stream", "X-Draft-Token": token },
  });
  if (!r?.document?.id || !Array.isArray(r.documents)) throw new Error("The upload finished without a reference. Please try again.");
  return r.documents;  // the whole list as the server has it now, other windows' changes included
}
export async function removeDocument(token: string, id: string): Promise<UploadedDocument[]> {
  const r = await apiFetch("/api/access-requests/draft/documents/delete", { method: "POST", body: JSON.stringify({ token, id }) });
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
