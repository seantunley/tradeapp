/**
 * Passkeys in the browser: the server's WebAuthn options (JSON, base64url) to `navigator.credentials` and the
 * result back to JSON for the server to verify.
 *
 * ponytail: web only. Native iOS/Android passkeys need the live domain to serve apple-app-site-association and
 * assetlinks.json, an associated-domains entitlement and a device build with a passkey module; the buttons are
 * hidden there until then (authenticator-app codes work everywhere).
 */
import { Platform } from "react-native";

const toBuf = (s: string): ArrayBuffer => {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0)).buffer;
};

const toB64u = (buf: ArrayBuffer): string =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

const ids = (list?: { id: string }[]) => (list || []).map((c) => ({ ...c, id: toBuf(c.id) }));

export const passkeysAvailable = (): boolean =>
  Platform.OS === "web" && typeof window !== "undefined" && !!(window as any).PublicKeyCredential;

export async function createPasskey(o: any) {
  const cred = (await navigator.credentials.create({
    publicKey: { ...o, challenge: toBuf(o.challenge), user: { ...o.user, id: toBuf(o.user.id) }, excludeCredentials: ids(o.excludeCredentials) },
  })) as PublicKeyCredential;
  const r = cred.response as AuthenticatorAttestationResponse;
  return {
    id: cred.id, rawId: toB64u(cred.rawId), type: cred.type,
    response: { clientDataJSON: toB64u(r.clientDataJSON), attestationObject: toB64u(r.attestationObject), transports: r.getTransports?.() ?? [] },
  };
}

export async function getPasskey(o: any) {
  const cred = (await navigator.credentials.get({
    publicKey: { ...o, challenge: toBuf(o.challenge), allowCredentials: ids(o.allowCredentials) },
  })) as PublicKeyCredential;
  const r = cred.response as AuthenticatorAssertionResponse;
  return {
    id: cred.id, rawId: toB64u(cred.rawId), type: cred.type,
    response: {
      clientDataJSON: toB64u(r.clientDataJSON), authenticatorData: toB64u(r.authenticatorData),
      signature: toB64u(r.signature), userHandle: r.userHandle ? toB64u(r.userHandle) : null,
    },
  };
}

/** The browser's "cancelled / timed out" error, which needs no error message. Browsers give the same answer when the
 *  device has no passkey for the site, on purpose, so the two can't be told apart. */
export const passkeyCancelled = (e: any) => e?.name === "NotAllowedError" || e?.name === "AbortError";

/** Creating a passkey this device already holds for the account (the server lists existing ones to exclude). */
export const passkeyAlreadyHere = (e: any) => e?.name === "InvalidStateError";

/** A built-in authenticator (Face ID, fingerprint, Windows Hello, screen lock), not only a security key. */
export async function platformPasskeys(): Promise<boolean> {
  if (!passkeysAvailable()) return false;
  try {
    return !!(await (window as any).PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable?.());
  } catch {
    return false;
  }
}

/** A plain name for the passkey this device makes, shown in Profile's list ("iPhone", "Windows computer"). */
export function deviceName(agent: string = typeof navigator === "undefined" ? "" : navigator.userAgent): string {
  if (/iPhone/.test(agent)) return "iPhone";
  if (/iPad/.test(agent) || (/Macintosh/.test(agent) && typeof navigator !== "undefined" && navigator.maxTouchPoints > 1)) return "iPad";
  if (/Android/.test(agent)) return /Mobile/.test(agent) ? "Android phone" : "Android tablet";
  if (/Macintosh|Mac OS X/.test(agent)) return "Mac";
  if (/Windows/.test(agent)) return "Windows computer";
  if (/CrOS/.test(agent)) return "Chromebook";
  return "This device";
}
