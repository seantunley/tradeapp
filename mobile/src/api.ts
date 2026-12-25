import { Dimensions, Platform } from "react-native";
import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";
import { storage } from "@/src/utils/storage";
import { configureErrorReports, reportError, retryErrorReports } from "@/src/utils/reportError";
import { authGeneration, bumpAuthGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";
import { markActivity } from "@/src/features/session/activity";
import { SIGNED_OUT_ELSEWHERE } from "@/src/features/session/keeperRules";
import { clearShared } from "@/src/features/session/sharedClock";
import { acceptAccess, isReference, isSplit, issuedAccess, refreshProof, reusable, type Access } from "@/src/features/session/splitSession";
import { offerClock, type StartClock } from "@/src/features/session/startClock";
import { apiTarget, clock, configureClientPerformance, PERF_ENABLED, recordPerf } from "@/src/utils/clientPerformance";

const BASE_URL = process.env.EXPO_PUBLIC_BACKEND_URL;
export const TOKEN_KEY = "app.auth.token";
// In cookie builds the same storage slot contains only a non-authorizing selector. The family portion
// lets tabs recognize a rotation. The credential portion selects exactly one HttpOnly cookie.
export const COOKIE_SESSION = Platform.OS === "web" && process.env.EXPO_PUBLIC_WEB_SESSION_COOKIE === "true";
const REFERENCE = "X-Session-Reference";
const requestSplit = COOKIE_SESSION || Platform.OS === "ios" || Platform.OS === "android";
const RESTORE = "/api/auth/me?startup=1";
const credentialSent = (headers: Record<string, string>) => headers[REFERENCE] || (headers.Authorization || "").slice(7);
/** A read started before a successful write cannot be shared with a later reader. */
export let committedWriteVersion = 0;

// A browser tab belongs to the sign-in that opened it, not whichever token another tab
// last put in shared storage. Unverified JWT claims are used ONLY for local equality;
// the server independently verifies the signature and family on every request.
let tabToken: string | undefined;
let locallyBlockedToken = "";
// A token returned by an authentication mutation is not permission to overwrite
// whatever credential is current when the caller eventually saves it.
type CredentialReceipt = { generation: number; previous: string; at: number; access?: Access; clock?: StartClock };
const credentialReceipts = new Map<string, CredentialReceipt>();
const consumedReceipts = new Set<string>();
const RECEIPT_MS = 120_000;
const PERSISTENCE_ERROR = "Could not securely save or clear your sign-in on this device. Check device storage and sign in again.";
function requireStored(ok: boolean): void {
  if (!ok) throw new Error(PERSISTENCE_ERROR);
}
function recordCredential(token: string, receipt: CredentialReceipt): void {
  for (const [key, value] of credentialReceipts) {
    if (receipt.at - value.at > RECEIPT_MS) credentialReceipts.delete(key);
  }
  consumedReceipts.delete(token);
  credentialReceipts.set(token, receipt);
  while (credentialReceipts.size > 32) credentialReceipts.delete(credentialReceipts.keys().next().value!);
}
function familyIdentity(token: string): string | null {
  if (isReference(token)) return token.split(":")[1];
  try {
    const part = token.split(".")[1];
    if (!part || typeof atob !== "function") return null;
    const claims = JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/")));
    return typeof claims.fid === "string" && typeof claims.sub === "string"
      ? JSON.stringify([claims.sub, claims.fid]) : null;
  } catch { return null; }
}
function sameSignIn(a: string, b: string): boolean {
  if (a === b) return true;
  const f = familyIdentity(a);
  return !!f && f === familyIdentity(b);
}
/** The browser's shared token is no longer this tab's. Gone: the person signed out in another tab, so this tab ends the way
 *  a 401 does, with its reason and its unfinished valuation; a page reload would lose both. Replaced: start over as whoever
 *  signed in there. */
function changedInAnotherTab(stored: string): never {
  if (!stored) onUnauthorized?.(SIGNED_OUT_ELSEWHERE);
  else if (Platform.OS === "web" && typeof window !== "undefined") window.location.reload();
  throw new SessionChanged();
}
async function boundToken(): Promise<string> {
  let stored = (await storage.secureGet<string>(TOKEN_KEY, "")) || "";
  if (Platform.OS === "web" && stored && isReference(stored) !== COOKIE_SESSION) {
    // On a transport change require fresh authentication. Never present an old bearer as the cookie session,
    // or a reference as a bearer on rollback. Retire the old credential using only its original transport.
    await underCredentialLock(() => acrossTabs(async () => {
      if (await storage.secureGet<string>(TOKEN_KEY, "") !== stored) throw new SessionChanged();
      requireStored(await storage.secureRemove(TOKEN_KEY));
      volatileLogouts.add(stored);
      clearShared();
    }));
    stored = "";
    void retryPendingLogout();
  }
  if (stored && (locallyBlockedToken && sameSignIn(locallyBlockedToken, stored))) return "";
  if (tabToken === undefined) {
    const pending = await pendingLogouts();
    if (COOKIE_SESSION && pending.some(t => !isReference(t))) {
      // Scrub pre-migration bearer proofs even when the browser starts offline with no active sign-in.
      // changePending keeps them only in memory for the next revocation attempt.
      await changePending(list => list);
      void retryPendingLogout();
    }
    // A crash or failed delete after logout must not restore a credential whose
    // revocation was durably queued. Send no authenticated request with it.
    if (stored && pending.some((t) => sameSignIn(t, stored))) {
      locallyBlockedToken = stored;
      tabToken = "";
      void retryPendingLogout();
      return "";
    }
    tabToken = stored;
  }
  if (!sameSignIn(tabToken, stored)) changedInAnotherTab(stored);
  tabToken = stored; // quiet renewal of the SAME family may be shared across tabs
  return stored;
}

// A Home or admin screen commonly starts several independent reads in one render. Read secure storage
// once for that burst. The slot closes BEFORE the storage lookup, not when the network replies. Later
// requests (including calls from another task while storage is slow) always verify the token again.
type Dispatch = { gate: Promise<unknown>; generation: number; token: Promise<string> };
let dispatch: Dispatch | undefined;
function readDispatchToken(): Promise<string> {
  const generation = authGeneration();
  if (dispatch && dispatch.generation === generation && dispatch.gate === credentials) return dispatch.token;
  const gate = credentials;
  void Promise.resolve().then(() => { if (dispatch === slot) dispatch = undefined; });
  const slot = { gate, generation, token: gate.then(boundToken) };
  dispatch = slot;
  return slot.token;
}

/** Streaming fetch keeps the same cookie selection / bearer credentials out of the URL. */
export async function openChangeStream(generation: number, channels: string, signal: AbortSignal) {
  const init = await withSession({ headers: { Accept: "text/event-stream" }, signal, cache: "no-store" });
  if (generation !== authGeneration() || signal.aborted) throw new SessionChanged();
  return fetch(`${BASE_URL}/api/changes${channels}`, init);
}

/** Cookie mode and bearer mode are mutually exclusive. An unselected cookie can never sign the page back in. */
export async function withSession(init: RequestInit = {}): Promise<RequestInit> {
  return (await prepareSession(init)).init;
}

async function prepareSession(init: RequestInit, refresh = false) {
  const generation = authGeneration();
  const headers: Record<string, string> = { ...((init.headers as Record<string, string>) || {}) };
  let token: string;
  if ((init.method || "GET").toUpperCase() === "GET") token = await readDispatchToken();
  else {
    await credentials;
    token = await boundToken();
  }
  if (generation !== authGeneration()) throw new SessionChanged();
  const short = isSplit(token) && !refresh ? await accessFor(token, generation) : undefined;
  if (generation !== authGeneration()) throw new SessionChanged();
  if (COOKIE_SESSION) {
    if (token) headers[REFERENCE] = token;
    headers["X-Session-Transport"] = "cookie";
  } else if (token) {
    headers.Authorization = "Bearer " + (short ? short.bearer : refreshProof(token));
  }
  const request: RequestInit = { ...init, headers };
  if (COOKIE_SESSION) request.credentials = "include";
  return { init: request, selected: token, short };
}

/** One change to the stored credentials at a time, in the order asked (the review of PR #717): a late renewal answer must
 *  never be written over a sign-out or a new sign-in that came after it. Each step reads the auth generation INSIDE the
 *  lock, so it sees every change made before it. */
let credentials: Promise<unknown> = Promise.resolve();
function underCredentialLock<T>(step: () => Promise<T>): Promise<T> {
  const run = credentials.then(step, step);
  credentials = run.catch(() => undefined);  // silent-ok: the caller gets this promise and its error; this copy only keeps the queue going
  return run;
}

/** Commit a returned bearer or cookie reference only for the request that obtained it. `samePerson`: the answer to a
 *  security check or a change of their own sign-in methods, sent under the session it replaces. */
export async function keepSession(token?: string | null, { samePerson = false } = {}) {
  if (!token || isReference(token) !== COOKIE_SESSION) throw new SessionChanged();
  const receipt = credentialReceipts.get(token);
  // Real session JWTs must originate from this API's authenticated response.
  // Opaque tokens are supported by local fixture/legacy callers only.
  if (!receipt && (COOKIE_SESSION || token.split(".").length === 3 || consumedReceipts.has(token))) throw new SessionChanged();
  const asked = receipt?.generation ?? authGeneration();
  await underCredentialLock(() => acrossTabs(async () => {
    if (asked !== authGeneration()) throw new SessionChanged();
    if (receipt) {
      if (credentialReceipts.get(token) !== receipt || Date.now() - receipt.at > RECEIPT_MS) throw new SessionChanged();
      const current = (await storage.secureGet<string>(TOKEN_KEY, "")) || "";
      if (asked !== authGeneration() || current !== receipt.previous) throw new SessionChanged();
      // Consume the receipt only after a durable successful write.
    }
    requireStored(await storage.secureSet(TOKEN_KEY, token));
    credentialReceipts.delete(token);
    if (receipt) {
      consumedReceipts.add(token);
      while (consumedReceipts.size > 32) consumedReceipts.delete(consumedReceipts.values().next().value!);
    }
    tabToken = token;
    locallyBlockedToken = "";
    sessionFamily = null;
    // The new credential is durable before observers learn of the generation.
    bumpAuthGeneration({ samePerson });
    access = receipt?.access;
    offerClock(receipt?.clock, authGeneration());
  }));
}

const PENDING_LOGOUT_KEY = "app.auth.pendingLogout";

/** The sign-in this screen belongs to (the server's id for it, from the session keeper): named on every change. */
let sessionFamily: string | null = null;
export const setSessionFamily = (family: string | null) => { sessionFamily = family; };

/** Sign-outs the server has not confirmed: a short list of tokens (one per sign-in), kept as JSON so another sign-out can
 *  never replace one that is still waiting. Read and changed under the credential lock. */
async function pendingLogouts(): Promise<string[]> {
  try {
    const raw = await storage.secureGet<string>(PENDING_LOGOUT_KEY, "");
    const list = JSON.parse(typeof raw === "string" && raw ? raw : "[]");
    return Array.isArray(list) ? list.filter((t): t is string => typeof t === "string" && !!t) : [];
  } catch {
    return [];
  }
}
// A failed durable write must not silently discard a revoke proof while the app is open.
const volatileLogouts = new Set<string>();
// In a cookie build a pre-migration bearer can be retried in memory only.
const persistable = (tokens: string[]) => COOKIE_SESSION ? tokens.filter(isReference) : tokens;
const changePending = (change: (list: string[]) => string[]) => underCredentialLock(() => acrossTabs(async () => {
  const next = change([...new Set([...(await pendingLogouts()), ...volatileLogouts])]);
  const durable = persistable(next);
  requireStored(durable.length ? await storage.secureSet(PENDING_LOGOUT_KEY, JSON.stringify(durable))
    : await storage.secureRemove(PENDING_LOGOUT_KEY));
  for (const token of next) if (!durable.includes(token)) volatileLogouts.add(token);
  for (const token of volatileLogouts) if (!next.includes(token)) volatileLogouts.delete(token);
}));
async function confirmLogout(token: string): Promise<void> {
  // If removal previously failed, leave the durable tombstone until the active
  // credential is actually gone. Do not clear a replacement sign-in.
  await underCredentialLock(() => acrossTabs(async () => {
    const current = (await storage.secureGet<string>(TOKEN_KEY, "")) || "";
    if (current && sameSignIn(current, token)) requireStored(await storage.secureRemove(TOKEN_KEY));
  }));
  await changePending((l) => l.filter((t) => t !== token));
}

/** Serialize auth writes where Web Locks are available. Each reply still needs its own credential check. */
const changesCredentials = (path: string, method: string) =>
  method !== "GET" && path.startsWith("/api/auth/") && !path.startsWith("/api/auth/download-grant");
// As on restore, dealer screens need the dealership and group, never the original profile pictures.
const signInSteps = new Set([
  "/api/auth/login", "/api/auth/mfa/verify", "/api/auth/mfa/enrol/confirm", "/api/auth/passkey/verify",
]);

function acrossTabs<T>(step: () => Promise<T>, name = "tradeapp-credential-storage"): Promise<T> {
  const locks = Platform.OS === "web" && typeof navigator !== "undefined" ? (navigator as any).locks : undefined;
  return locks?.request ? locks.request(name, step) : step();
}
// A separate queue from the storage lock above, which every request waits on: a sign-in request on a bad connection must
// hold up the OTHER sign-in changes, never every read. And a request that never answers lets go after this long.
const AUTH_REQUEST_MAX_MS = 20_000;
let authRequests: Promise<unknown> = Promise.resolve();
/** Cancel a request at the limit so other sign-in changes do not have to keep waiting. */
function oneAuthRequestAtATime<T>(send: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const bounded = () => {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), AUTH_REQUEST_MAX_MS);
    return send(stop.signal).finally(() => clearTimeout(timer));
  };
  // Separate lock names: network preparation awaits the storage queue. Sharing
  // one lock could deadlock when a queued storage commit is ahead of the fetch.
  const run = authRequests.then(() => acrossTabs(bounded, "tradeapp-auth-network"), () => acrossTabs(bounded, "tradeapp-auth-network"));
  authRequests = run.catch(() => undefined);  // silent-ok: the caller gets this promise and its error; this copy only keeps the queue going
  return run;
}

/** A tablet is an iPad, or an Android screen at least 600 wide on its short side (Android's own line). Read each time:
 *  a folding phone is a tablet while it is open. */
function nativeDevice(): "phone" | "tablet" {
  if (Platform.OS === "ios") return Platform.isPad ? "tablet" : "phone";
  const { width, height } = Dimensions.get("screen");
  return Math.min(width, height) >= 600 ? "tablet" : "phone";
}

// First-party API only: diagnostics, and how long a sign-in may sit unused on this device (the agent a native app sends
// is the same on a phone and a tablet). Browsers already say both, so no new CORS preflight.
function tagNativeRequest(headers: Record<string, string>) {
  if (Platform.OS !== "ios" && Platform.OS !== "android") return;
  headers["X-TradeApp-Platform"] = Platform.OS;
  headers["X-TradeApp-Device"] = nativeDevice();
}

function logoutRequest(token: string, signal?: AbortSignal) {
  const cookie = isReference(token);
  const headers: Record<string, string> = cookie
    ? { "X-Session-Transport": "cookie", [REFERENCE]: token }
    : { Authorization: `Bearer ${refreshProof(token)}` };
  tagNativeRequest(headers);
  return fetch(`${BASE_URL}/api/auth/logout`, { method: "POST", credentials: cookie ? "include" : "omit", headers, signal });
}

/** Ends this device's session: the server is told FIRST on paper (the token is kept as a pending sign-out until the server
 *  has revoked it, and sent again later if this try fails), then the token is forgotten and the family revoked, for a phone
 *  and the browser alike: a copy of the token can no longer authorize or renew. In cookie mode the answer also expires
 *  the cookie. Never held up by the network: the person is signed out here at once. */
export async function endSession() {
  access = undefined;
  offerClock(undefined, authGeneration());
  bumpAuthGeneration();
  const { sent, storageFailed } = await underCredentialLock(() => acrossTabs(async () => {
    const current = (await storage.secureGet<string>(TOKEN_KEY, "")) || "";
    const own = tabToken === undefined || sameSignIn(tabToken, current) ? current : (tabToken || locallyBlockedToken);
    let storageFailed = false;
    // Even if another tab signed in meanwhile, revoke ONLY this tab's old family.
    if (own) {
      locallyBlockedToken = own;
      volatileLogouts.add(own);
      const list = persistable([...new Set([...(await pendingLogouts()), ...volatileLogouts])]);
      if (!(await storage.secureSet(PENDING_LOGOUT_KEY, JSON.stringify(list)))) storageFailed = true;
    }
    if (sameSignIn(own, current)) {
      // Preserve the revoke proof even when disk deletion fails.
      if (!(await storage.secureRemove(TOKEN_KEY))) storageFailed = true;
      clearShared();
    }
    tabToken = "";
    return { sent: own, storageFailed };
  }));
  sessionFamily = null;
  if (!sent) {
    if (storageFailed) throw new Error(PERSISTENCE_ERROR);
    return;
  }
  void oneAuthRequestAtATime((signal) => logoutRequest(sent, signal))
    .then(async (res: Response) => {
      // Only the server's own "revoked" (200) confirms. Anything else (an error, a refusal) keeps it to be sent again.
      if (res.ok && sent) await confirmLogout(sent);
    })
    .catch(() => undefined);  // silent-ok: kept: sent again by retryPendingLogout when the server next answers
  if (storageFailed) throw new Error(PERSISTENCE_ERROR);
}

let retryingLogout = false;
/** Sign-outs the server did not confirm (offline, a database error) are sent again once it answers, so a copy of that token
 *  does not stay renewable. The kept tokens are only ever used for this, one request each, and each is dropped only when
 *  the server says it revoked it. */
async function retryPendingLogout() {
  if (retryingLogout) return;
  retryingLogout = true;
  try {
    for (const token of new Set([...(await pendingLogouts()), ...volatileLogouts])) {
      try {
        const res = await logoutRequest(token);
        if (res.ok) await confirmLogout(token);
      } catch { /* silent-ok: still not confirmed: sent again at the next answer from the server */ }
    }
  } finally {
    retryingLogout = false;
  }
}

/** The token stored right now (for a renewal to compare against). */
export async function storedToken(): Promise<string> {
  await credentials;
  return boundToken();
}

let access: Access | undefined;
let exchanging: { selected: string; generation: number; result: Promise<Access> } | undefined;

/** This exchange cannot rotate the session or extend idle time. It completes
 * before dispatch, so there is no replay of a mutation after a 401. Keep it
 * independent of the queue that serializes sign-in and renewal requests. */
async function exchangeAccess(selected: string, generation: number): Promise<Access> {
  const headers: Record<string, string> = COOKIE_SESSION
    ? { "X-Session-Transport": "cookie", [REFERENCE]: selected }
    : { Authorization: "Bearer " + refreshProof(selected) };
  if (sessionFamily) headers["X-Session-Family"] = sessionFamily;
  tagNativeRequest(headers);
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), AUTH_REQUEST_MAX_MS);
  const sent = Date.now();
  try {
    const res = await fetch(`${BASE_URL}/api/auth/access`, { method: "POST", headers, signal: stop.signal,
      credentials: COOKIE_SESSION ? "include" : "omit", cache: "no-store" });
    const data = res.ok ? JSON.parse(await res.text()) : null;
    if (generation !== authGeneration() || selected !== await storedToken() || generation !== authGeneration()) {
      throw new SessionChanged();
    }
    if (!res.ok) {
      if (res.status === 401) onUnauthorized?.("Please sign in again.");
      throw Object.assign(new Error("Could not refresh your sign-in. Please try again."), { status: res.status, notSent: true });
    }
    if (data?.token || data?.session_ref) throw new SessionChanged();
    access = acceptAccess(data, selected, COOKIE_SESSION, sent);
    return access;
  } catch (e: any) {
    if (e instanceof SessionChanged) throw e;
    // Avoid a second access exchange to authenticate its own failure report,
    // and never report parser errors that could contain credential fragments.
    const error = Object.assign(new Error("Could not refresh your sign-in. Please try again."), { status: e?.status || 0, notSent: true });
    if (!error.status || error.status >= 500) reportError("request", error, { status: error.status, action: "POST /api/auth/access", session: -1 });
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function accessFor(selected: string, generation: number): Promise<Access> {
  if (reusable(access, selected, Date.now())) return Promise.resolve(access);
  if (exchanging?.selected === selected && exchanging.generation === generation) return exchanging.result;
  const result = exchangeAccess(selected, generation).finally(() => {
    if (exchanging?.result === result) exchanging = undefined;
  });
  exchanging = { selected, generation, result };
  return result;
}

/** Foreground only. Share a needed exchange with the next tap without
 * renewing idle time, changing the stored selector or dispatching a write. */
export async function prepareAccessOnResume(): Promise<void> {
  const previous = access;
  if (!previous) return;
  const selected = previous.selected;
  if (reusable(access, selected, Date.now())) return;
  const generation = authGeneration();
  try {
    if (await storedToken() !== selected || generation !== authGeneration() || previous !== access) return;
    await accessFor(selected, generation);
  } catch {
    // silent-ok: the exchange handles a current 401. A later request can retry a transport failure.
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
  if (!credentialSent(init.headers as Record<string, string>)) return;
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
// In "all" view the server accepts changes only for the dealership named. A screen showing one of the manager's own
// cars says whose it is, and a change to THAT car (its id in the path or as the body's submission_id) names its
// dealership. Nothing else does: the car's page stays mounted behind the next tab, and a cover on another dealer's car
// or a report order must be refused until the manager chooses a dealership (#1499). Reads keep "all".
const carDealership = new Map<string, string>();
export function setRecordDealership(carId?: string | null, dealershipId?: string | null) {
  if (carId && dealershipId) carDealership.set(carId, dealershipId);
}
function dealershipOfCar(path: string, body: unknown): string | undefined {
  const inPath = path.split("?")[0].split("/").find((part) => carDealership.has(part));
  if (inPath) return carDealership.get(inPath);
  const inBody = typeof body === "string" && carDealership.size ? /"submission_id":"([^"]+)"/.exec(body)?.[1] : undefined;
  return inBody && carDealership.get(inBody);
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

/** Changes still being answered, by when they were sent. Reads don't count (a slow list must not hold a sign-out off),
 *  and a request that never gets an answer stops counting after WRITE_MAX_AGE_MS, so a hung request can't keep a
 *  session alive for ever. */
const WRITE_MAX_AGE_MS = 2 * 60_000;
const writesOnTheirWay = new Map<symbol, number>();
/** How many changes (POST/PUT/PATCH/DELETE) are on their way right now. The session keeper never ends a session under
 *  one (#714): a save that is still being answered must finish, not be cut off by a timer. */
export function requestsInFlight(now: number = Date.now()) {
  let n = 0;
  for (const sent of writesOnTheirWay.values()) if (now - sent < WRITE_MAX_AGE_MS) n += 1;
  return n;
}

/** A fresh session token for the SAME session (POST /api/auth/renew): stored, but unlike keepSession it does not move
 *  the auth generation, so nothing the person has open (a confirmation, a form) goes stale because of a quiet renewal.
 *  `generation` is the session it was asked under: if the person has signed out, in again or switched since, the late
 *  answer is dropped (returns false) and never written over the newer credentials. */
export async function renewSession(token: string | null | undefined, generation: number, expected?: string): Promise<boolean> {
  return underCredentialLock(() => acrossTabs(async () => {
    if (generation !== authGeneration()) return false;
    const current = (await storage.secureGet<string>(TOKEN_KEY, "")) || "";
    if (tabToken !== undefined && !sameSignIn(tabToken, current)) return false;
    if (expected !== undefined && current !== expected) return false;
    if (!token || isReference(token) !== COOKIE_SESSION || (familyIdentity(current) && !sameSignIn(current, token))) return false;
    const receipt = credentialReceipts.get(token);
    if (COOKIE_SESSION || isSplit(token) || isSplit(current)) {
      if (!receipt || receipt.generation !== generation || receipt.previous !== current || Date.now() - receipt.at > RECEIPT_MS) return false;
      if (isSplit(current) && !receipt.access) return false;
    }
    if (generation !== authGeneration()) return false;
    requireStored(await storage.secureSet(TOKEN_KEY, token));
    credentialReceipts.delete(token);
    access = receipt?.access;
    tabToken = token;
    return true;
  }));
}

// Signing in, step-up and renewing are not "work"; everything else the person sends is.
const notWork = (path: string) => path.startsWith("/api/auth/");

// Keep the server's wait for a repeated operation in this session. Never retain
// the query string, body, token or response, and never replay a request on a timer.
const cooldowns = new Map<string, { status: number; until: number }>();
subscribeAuthGeneration(() => cooldowns.clear());

function retryAfterMs(res: Response): number {
  if (res.status !== 429 && res.status !== 503) return 0;
  const value = res.headers?.get?.("Retry-After")?.trim();
  if (!value) return 0;
  const delay = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isSafeInteger(delay) && delay > 0 ? delay : 0;
}

// Only pure list/summary GETs, with no caller-defined transport, headers or cache directives.
// Visits, grants, signed URLs, external actions and permission checks must always take their own path.
const batchable = new Set([
  "/api/cover/mine", "/api/cover/declined-submissions", "/api/cover/saved-searches",
  "/api/cover/preferences/makes", "/api/cover/submissions?worklist=1",
  "/api/cover/submissions?worklist=1&personal=1", "/api/dealer/recent-submissions-ticker",
]);
type ReadGroup = { generation: number; gate: Promise<unknown>; controller: AbortController;
  readers: number; result: Promise<any> };
const starting = new Map<string, ReadGroup>();
const cancelledRead = () => Object.assign(new Error("Read cancelled"), { name: "AbortError" });

/** Join only calls scheduled in the SAME synchronous turn. There is no response cache, even while
 * the server is still answering. A write or credential change also ends that turn for matching purposes. */
function groupedRead(path: string, signal: AbortSignal | null | undefined, generation: number) {
  if (signal?.aborted) return Promise.reject(cancelledRead());
  let group = starting.get(path);
  if (!group || group.generation !== generation || group.gate !== credentials || group.controller.signal.aborted) {
    const controller = new AbortController();
    const fresh: ReadGroup = { generation, gate: credentials, controller, readers: 0,
      result: apiFetchInner(path, { signal: controller.signal, generation }) };
    starting.set(path, fresh);
    void Promise.resolve().then(() => { if (starting.get(path) === fresh) starting.delete(path); });
    group = fresh;
  }
  const read = group;
  const copy = read.readers > 0;
  read.readers++;
  return new Promise<any>((resolve, reject) => {
    const stop = () => {
      if (--read.readers === 0) read.controller.abort();
      reject(cancelledRead());
    };
    signal?.addEventListener("abort", stop, { once: true });
    read.result.then(data => {
      signal?.removeEventListener("abort", stop);
      if (signal?.aborted) return;
      if (generation !== authGeneration()) { reject(new SessionChanged()); return; }
      // The API returns JSON. A second reader gets independent rows even if one screen decorates them.
      try {
        resolve(copy && data !== null && typeof data === "object" ? JSON.parse(JSON.stringify(data)) : data);
      } catch (error) { reject(error); }
    }, error => {
      signal?.removeEventListener("abort", stop);
      reject(error);
    });
  });
}

// Private read bodies keep their requested scope without invalidating concurrent reads.
const bodyReads = new Set(["/api/vehicle-page", "/api/stats/deal-outcomes/page", "/api/cover/deadlines",
  "/api/trading-desk/deadlines", "/api/recon/estimate", "/api/recon/status"]);
function writesData(path: string, options: RequestInit) {
  const method = (options.method || "GET").toUpperCase();
  return method !== "GET" && !(method === "POST" && bodyReads.has(path));
}

type ApiRequest = RequestInit & { generation?: number; responseKind?: "blob" };
export async function apiFetch(path: string, options: ApiRequest = {}) {
  const writing = writesData(path, options);
  if (!writing) {
    if ((batchable.has(path) || /^\/api\/dealer\/home-analytics\?months_back=\d{1,2}$/.test(path)) &&
        Object.keys(options).every(k => k === "signal" || k === "generation" || k === "method")) {
      return groupedRead(path, options.signal, options.generation ?? authGeneration());
    }
    return apiFetchInner(path, options);
  }
  starting.clear();
  const id = Symbol(path);
  writesOnTheirWay.set(id, Date.now());
  if (!notWork(path)) markActivity();
  try {
    return await apiFetchInner(path, options);
  } finally {
    writesOnTheirWay.delete(id);
  }
}

/** `generation`: the session generation (src/context/authGeneration.ts) the action was decided under, e.g. when a
 * confirmation opened; the request is refused if the session has changed since. Without it, the generation at the
 * call is used. Either way the request goes out with the session and dealership it was asked for, or not at all. */
async function apiFetchInner(path: string, { generation, responseKind, ...options }: ApiRequest = {}) {
  const asked = generation ?? authGeneration();
  const writing = writesData(path, options);
  const method = (options.method || "GET").toUpperCase();
  const endpoint = path.split("?")[0];
  const restore = method === "GET" && path === RESTORE;
  const rotate = method === "POST" && (endpoint === "/api/auth/renew" || endpoint === "/api/auth/logout");
  let responseToken = "";
  let dispatchedAccess: Access | undefined;
  const forRequest = (actingDealership === "all" && writing && dealershipOfCar(path, options.body)) || actingDealership;
  // The credentials, the session and the dealership go on at the moment of sending, never earlier: a sign-in change waits
  // its turn in the queue (below), and what it was asked under is checked again when its turn comes.
  const prepare = async (): Promise<RequestInit> => {
    if (asked !== authGeneration()) throw new SessionChanged();
    const { init: prepared, selected, short } = await prepareSession({
      ...options,
      headers: {
        // FormData sets its own multipart Content-Type (with the boundary); JSON is the default otherwise.
        ...(options.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
        ...((options.headers as Record<string, string>) || {}),
      },
    }, restore || rotate);
    responseToken = selected;
    dispatchedAccess = short;
    if (restore && !selected) throw new SessionChanged();
    if (asked !== authGeneration()) throw new SessionChanged(); // signed in, out or switched while the token was read
    const h = prepared.headers as Record<string, string>;
    tagNativeRequest(h);
    if (forRequest && !h["X-Dealership-Id"]) h["X-Dealership-Id"] = forRequest;
    // A change names the sign-in this screen belongs to: if the browser's shared token is another one's now, the server
    // refuses it (409) instead of doing it under the new sign-in from a stale screen.
    if (sessionFamily && credentialSent(h)) h["X-Session-Family"] = sessionFamily;
    return prepared;
  };
  // Nothing fails silently (#290): a request that got no answer, or a server error, is reported to the server's
  // System log whatever the calling screen does with it. Never the body or the query string.
  const action = `${method} ${path.split("?")[0]}`;
  if (asked !== authGeneration()) throw new SessionChanged();
  const wait = cooldowns.get(action);
  if (wait) {
    const remaining = wait.until - Date.now();
    if (remaining > 0) {
      const seconds = Math.ceil(remaining / 1000);
      throw Object.assign(new Error(`Try again in ${seconds} ${seconds === 1 ? "second" : "seconds"}.`),
        { status: wait.status, retryAfterMs: remaining, notSent: true }); // never sent: nothing was stored
    }
    cooldowns.delete(action);
  }
  let target: ReturnType<typeof apiTarget> = null;
  let start = 0;
  let sentAt = 0;
  let res: Response;
  let init: RequestInit = {};
  const send = async (limit?: AbortSignal) => {
    init = await prepare();
    if (!writing && init.signal?.aborted) throw cancelledRead();
    if (PERF_ENABLED && !writing && credentialSent(init.headers as Record<string, string>)) {
      target = apiTarget(path);
      start = target ? clock() : 0;  // from the moment it is sent, never the wait before it
    }
    let url = method === "POST" && signInSteps.has(path) ? path + "?startup=1" : path;
    if (restore && isSplit(responseToken)) {
      // Validate and mint the first access proof in one request, without sliding the idle window.
      url = "/api/auth/access?startup=1";
      init.method = "POST";
      init.cache = "no-store";
    } else if (requestSplit && changesCredentials(path, method) && endpoint !== "/api/auth/logout" && endpoint !== "/api/auth/access") {
      url += url.includes("?") ? "&split=1" : "?split=1";
    }
    sentAt = Date.now();
    return fetch(`${BASE_URL}${url}`, limit ? { ...init, signal: init.signal ?? limit } : init);
  };
  try {
    res = changesCredentials(path, method) ? await oneAuthRequestAtATime(send) : await send();
  } catch (e: any) {
    if (e instanceof SessionChanged || e?.notSent) throw e;
    // the report belongs to the session the request was sent with, even if someone else has signed in since
    if (target) recordPerf("api", target, "network", e?.name === "AbortError" ? "cancelled" : "failed", start, asked);
    if (e?.name !== "AbortError") reportError("request", e, { action, status: 0, session: asked });
    throw e;
  }
  const signedIn = !!responseToken;
  const binary = res.ok && responseKind === "blob";
  const text = binary ? "" : await res.text().catch((e) => {
    if (target) recordPerf("api", target, "network", e?.name === "AbortError" ? "cancelled" : "failed", start, asked);
    throw e;
  });
  let data: any = binary ? await res.blob() : null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }
  }
  if (target) recordPerf("api", target, "network", res.ok ? "ok" : res.status >= 500 ? "failed" : "refused", start, asked, res.status);
  if (!res.ok) {
    // Only the session this request was sent under can be ended by its 401: a late 401 from an old session must
    // never sign out whoever is signed in now.
    // A 401 for a token that has been renewed since it was sent (it ran out while the answer was on its way) says nothing
    // about the session now: the renewed one is fine, so it is not signed out (review of PR #717).
    // An access exchange can replace an expired short proof without rotating
    // the underlying refresh selector. A late 401 from that proof is stale too.
    const replaced = dispatchedAccess && dispatchedAccess !== access &&
      dispatchedAccess.until <= Date.now() && access?.selected === responseToken;
    const staleToken = res.status === 401 && signedIn && (replaced || responseToken !== (await storage.secureGet<string>(TOKEN_KEY, "")));
    const staleSession = staleToken || asked !== authGeneration();
    if (res.status === 401 && signedIn && asked === authGeneration() && !path.startsWith("/api/auth/login") && !staleToken) {
      onUnauthorized?.(data?.detail);
    }
    // The person signed in again in another window: this screen is the old sign-in's. Start over from the shared sign-in.
    if (res.status === 409 && typeof data?.detail === "string" && data.detail.startsWith("You signed in again") &&
        Platform.OS === "web" && typeof window !== "undefined") window.location.reload();
    if (res.status >= 500) {
      reportError("request", data?.detail || `HTTP ${res.status}`, { action, status: res.status, requestId: res.headers?.get?.("x-request-id") || "", session: asked });
    }
    const err = new Error(data?.detail || data?.message || `HTTP ${res.status}`);
    const delay = retryAfterMs(res);
    if (delay) {
      (err as any).retryAfterMs = delay;
      if (asked === authGeneration() && !notWork(path) && !path.startsWith("/api/billing/")) {
        const current = cooldowns.get(action);
        const until = Date.now() + delay;
        if (!current || current.until < until) cooldowns.set(action, { until, status: res.status });
        if (cooldowns.size > 64) cooldowns.delete(cooldowns.keys().next().value!);
      }
    }
    (err as any).status = res.status;
    (err as any).data = data;
    // Asked with no session: signed out, or a screen reloading as its user signs out. The sign-in screen is already
    // the answer, so the error is quiet (toast.error skips it). Sign-in steps themselves (/api/auth/...) still report.
    if (res.status === 401 && (staleSession || (!signedIn && !path.startsWith("/api/auth/")))) (err as any).cancelled = true;
    throw err;
  }
  if (writing) committedWriteVersion++;  // the server saved it, whoever is signed in now
  // A successful response can also be stale. Never deliver old-account data to a new screen.
  if (asked !== authGeneration()) throw new SessionChanged();
  const stored = (await storage.secureGet<string>(TOKEN_KEY, "")) || "";
  if (responseToken && !sameSignIn(responseToken, stored)) {
    // An opaque test/legacy token may have been quietly renewed in this tab; the
    // generation still fences sign-in changes, while signed JWTs identify real families.
    if (familyIdentity(responseToken) || tabToken !== stored) changedInAnotherTab(stored);
  }
  // Record the exact dispatch credential, not the one a later UI callback happens to see.
  if (asked !== authGeneration()) throw new SessionChanged();
  if (endpoint.startsWith("/api/auth/") && endpoint !== "/api/auth/download-grant") {
    const initial = data?.session_info && data?.user?.id === data.session_info.user_id
      ? { info: data.session_info, asked: sentAt } : undefined;
    if (COOKIE_SESSION && data?.access_token != null) throw new Error("Web sign-in is unavailable. Reload and try again.");
    if (restore) {
      if (data?.token || data?.session_ref || responseToken !== stored) throw new SessionChanged();
      if (isSplit(responseToken)) {
        access = acceptAccess(data, responseToken, COOKIE_SESSION, sentAt);
        delete data.access_token;
      }
      offerClock(initial, asked);
    }
    if (COOKIE_SESSION && (data?.token || data?.session === "cookie")) {
      // Existing callers handle the returned selector exactly as a credential receipt. No bearer fallback.
      if (data.token !== null || data.session !== "cookie" || typeof data.session_ref !== "string" || !isReference(data.session_ref)) {
        throw new Error("Web sign-in is unavailable. Reload and try again.");
      }
      data.token = data.session_ref;
    }
    if (typeof data?.token === "string" && data.token) {
      const issued = issuedAccess(data, COOKIE_SESSION, sentAt);
      if (issued) {
        data.token = issued.selected;
        delete data.access_token;
      }
      if (COOKIE_SESSION || issued || endpoint !== "/api/auth/renew") {
        recordCredential(data.token, { generation: asked, previous: responseToken, at: Date.now(), access: issued, clock: initial });
      }
    }
  }
  void retryErrorReports();  // the server answered: any error report that couldn't be sent goes now
  void retryPendingLogout(); // and any sign-out it hadn't confirmed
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
 * `mimeType`: on a phone, the type handed to the share sheet (a verification image, #728); the web never uses it.
 */
export async function openAuthedPdf(path: string, filename?: string, mimeType = "application/pdf"): Promise<void> {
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
    await Sharing.shareAsync(dl.uri, { mimeType, UTI: mimeType === "application/pdf" ? "com.adobe.pdf" : "public.jpeg", dialogTitle: name });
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
