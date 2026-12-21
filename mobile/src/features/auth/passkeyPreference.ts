/** A presentation hint for this browser, never account identity, a credential or proof of authentication.
 * Read synchronously before mounting the password widget. A shared browser can always switch accounts. */
const KEY = "app.passkey.first";

export function passkeyFirst(): boolean {
  try {
    return typeof window !== "undefined" && window.localStorage?.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

export function preferPasskey(prefer: boolean): void {
  try {
    if (typeof window === "undefined") return;
    if (prefer) window.localStorage?.setItem(KEY, "1");
    else window.localStorage?.removeItem(KEY);
  } catch { /* silent-ok: blocked storage just keeps the standard sign-in form */ }
}
