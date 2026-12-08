// Recording money (payments, refunds) must never happen twice because of a retry. Every attempt carries an
// idempotency key; the server records once per key and refuses the key for different details. When an attempt
// ends without a definite answer (network error, server error), its key and details are kept on the device and
// offered again the next time the form opens, even after an app restart (#37 RR-3, RR-10, RR-12).
import { storage } from "@/src/utils/storage";

export type MoneyAttempt<Body> = { key: string; body: Body };

export const newAttemptKey = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

/** No definite answer from the server: the money may or may not have been recorded (a 408 timed out, #243). */
export const isUnconfirmed = (e: any) => !e?.status || e.status === 408 || e.status >= 500;

export async function loadUnconfirmed<Body>(store: string): Promise<MoneyAttempt<Body> | null> {
  const raw = await storage.getItem<string>(store, "");
  if (!raw) return null;
  try {
    return JSON.parse(raw) as MoneyAttempt<Body>;
  } catch {
    await storage.removeItem(store);
    return null;
  }
}

export const keepUnconfirmed = <Body>(store: string, attempt: MoneyAttempt<Body>) =>
  storage.setItem(store, JSON.stringify(attempt));

export const clearUnconfirmed = (store: string) => storage.removeItem(store);
