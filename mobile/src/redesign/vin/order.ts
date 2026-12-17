/** Sending one press of Order, shared by the redesigned and the classic VIN reports screens (#510 review). Orders cost
 * supplier money, so each press is one attempt with its own key and a payload that never changes: a lost answer is
 * looked up by that key, and Try again resends the same key and payload, so the server returns the order already
 * made instead of ordering twice (#244). */
import { apiFetch } from "@/src/api";
import { ambiguous, refusal, type Order } from "./model";

/** One press of Order: its key and what it asked for (resent unchanged by Try again). */
export type Attempt = { readonly id: string; readonly body: Readonly<Record<string, unknown>> };

/** Where an attempt ended: an order the server has (placed, ready, failed or expired), a refusal in the server's own
 * words, or unsure (the answer was lost and the order can't be found yet). */
export type Outcome = { order: Order } | { refused: [string, string] } | { unsure: true };

/** Look the attempt's order up by its key. Not found, or no answer, is still unsure: never a failure. */
export async function findAttempt(a: Attempt): Promise<Outcome> {
  try {
    const r: any = await apiFetch(`/api/vin-reports/request/${encodeURIComponent(a.id)}`, {
      headers: { Accept: "application/json; view=summary" },
    });
    return r?.order ? { order: r.order } : { unsure: true };
  } catch {
    return { unsure: true };
  }
}

/** Send the attempt. A refusal (4xx) is final; a lost answer (no status, 408, 5xx) is looked up by its key. */
export async function sendAttempt(a: Attempt): Promise<Outcome> {
  try {
    const r: any = await apiFetch("/api/vin-reports/order", {
      method: "POST", headers: { Accept: "application/json; view=summary" },
      body: JSON.stringify({ ...a.body, request_id: a.id }),
    });
    return { order: r?.order ?? { id: "", status: r?.async_pending ? "pending" : "completed" } };
  } catch (e) {
    return ambiguous(e) ? findAttempt(a) : { refused: refusal(e) };
  }
}
