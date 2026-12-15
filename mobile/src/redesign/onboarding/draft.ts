import { apiFetch } from "@/src/api";
import { storage } from "@/src/utils/storage";
import { emptyForm, Form } from "./model";

const KEY = "tradeapp.dealer-onboarding.capability.v1";
type Draft = { token?: string; revision: number; step: number; data: Form; submitted?: boolean; reference?: string };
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

/** Verification uploads require an approved, scoped document grant and quarantine pipeline.
 * No public storage URL or arbitrary file bytes are accepted by the current onboarding API.
 * The verification step can enable its document picker once that service is implemented.
 */
export const onboardingDocuments = {
  available: false,
  required: ["Company registration documents (where applicable)", "Proof of dealership trading address", "Other verification documents requested by TradeAPP"],
} as const;
