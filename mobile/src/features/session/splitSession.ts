/**
 * The selected sign-in is always the durable credential. Only a browser selector or
 * the native refresh proof is stored. A short access proof lives in memory. This
 * module chooses the transport, never whether somebody may use the account.
 */
export const isReference = (value: string) => /^web2?:[a-f0-9]{32}:[a-f0-9]{32}$/.test(value);
const NATIVE = "refresh:";
export const isSplit = (value: string) => value.startsWith(NATIVE) || value.startsWith("web2:");
export const refreshProof = (value: string) => value.startsWith(NATIVE) ? value.slice(NATIVE.length) : value;

export type Access = { selected: string; bearer: string; sent: number; until: number };
const compact = (s: unknown): s is string => typeof s === "string" && /^[\w-]+\.[\w-]+\.[\w-]+$/.test(s);
const unavailable = () => new Error("Could not verify your sign-in. Please try again.");

/** Older servers send only one token. Never interpret an incomplete split answer
 * as a legacy sign-in or use its refresh proof as an access token. */
export function acceptAccess(data: any, selected: string, cookie: boolean, sent: number): Access {
  const seconds = data?.access_seconds;
  const bearer = data?.access_token;
  if (!isSplit(selected) || !Number.isFinite(seconds) || seconds <= 0 ||
      (cookie ? !isReference(selected) || bearer != null :
        !selected.startsWith(NATIVE) || !compact(bearer) || bearer === refreshProof(selected))) throw unavailable();
  return { selected, bearer: cookie ? "" : bearer, sent, until: sent + seconds * 1000 };
}

export function issuedAccess(data: any, cookie: boolean, sent: number): Access | undefined {
  if (!isSplit(data.token) && data.access_seconds === undefined && data.access_token === undefined) return;
  if (!cookie && !compact(data.token)) throw unavailable();
  return acceptAccess(data, cookie ? data.token : NATIVE + data.token, cookie, sent);
}

/** Avoid dispatching close to expiry, including after a device clock reset. */
export function reusable(access: Access | undefined, selected: string, now: number): access is Access {
  return !!access && access.selected === selected && now >= access.sent && now + 15_000 < access.until;
}
