/**
 * Nothing fails silently (#290): a crash, an unhandled rejection or a request that failed on the phone or in the
 * browser is reported to the server (POST /api/client-errors), where it lands in the admin System log.
 *
 * This module imports nothing, so anything may import it. api.ts supplies how to send (configureErrorReports).
 * A report never throws and never blocks the caller. To keep a broken screen from flooding the server, the same
 * report is sent at most once a minute and at most MAX_A_MINUTE reports go out a minute; the server limits too.
 * No request body, response body or query string is ever included.
 *
 * A report that can't be sent is kept and sent later, because the network or the server being down is exactly when
 * a report matters. It waits in memory only (never on disk, so nothing personal outlives the app), at most
 * MAX_WAITING of them. They go out again after RETRY_AFTER_MS[n], when the browser says it is back online, and
 * whenever any other request succeeds (api.ts calls retryErrorReports). A report is tried MAX_TRIES times. What is
 * given up (over the cap, or out of tries) is counted, and the count is itself reported once sending works again.
 * Sending goes straight to the sender, never through reportError, so a failing report can't report itself.
 */
export type ErrorKind = "crash" | "unhandled" | "request";
type Body = {
  kind: ErrorKind; message: string; platform: "web" | "ios" | "android"; app_version: string; screen: string;
  action: string; status?: number; request_id: string; stack: string;
};
type Extra = { action?: string; status?: number; requestId?: string };
type Waiting = { body: Body; tries: number };

const MAX_A_MINUTE = 10;
const SAME_EVERY_MS = 60_000;
export const MAX_WAITING = 20;
export const MAX_TRIES = 5;
export const RETRY_AFTER_MS = [5_000, 15_000, 60_000, 300_000];
let send: ((body: Body) => Promise<unknown>) | null = null;
const context = { platform: "web" as Body["platform"], app_version: "", screen: "" };
const lastSent = new Map<string, number>();
let minute = 0;
let sentThisMinute = 0;
let installed = false;
let waiting: Waiting[] = [];
let givenUp = 0;
let failuresInARow = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
let flushing = false;

/** Reports waiting to be sent again, and how many were given up: for tests and for a diagnostics screen. */
export function errorReportBacklog() {
  return { waiting: waiting.length, givenUp };
}

/** Whether a failed send is worth another try: no answer, the server failing, or the server asking us to slow down.
 * Any other refusal (a malformed report) would be refused again. */
function worthRetrying(why: unknown): boolean {
  const status = (why as { status?: unknown } | null)?.status;
  return typeof status !== "number" || status >= 500 || status === 429 || status === 408;
}

function keep(item: Waiting) {
  waiting.push(item);
  while (waiting.length > MAX_WAITING) { waiting.shift(); givenUp += 1; }
}

function schedule() {
  if (timer || !waiting.length) return;
  const wait = RETRY_AFTER_MS[Math.min(failuresInARow, RETRY_AFTER_MS.length) - 1] ?? RETRY_AFTER_MS[0];
  timer = setTimeout(() => { timer = null; void retryErrorReports(); }, wait);
  (timer as any)?.unref?.();  // never keeps a test or a script alive
}

function failed(item: Waiting, why: unknown) {
  item.tries += 1;
  if (!worthRetrying(why) || item.tries >= MAX_TRIES) {
    givenUp += 1;
    console.warn("[report] an error report was given up", why);
    return;
  }
  keep(item);
  console.warn("[report] an error report could not be sent; it will be sent again", why);
}

async function deliver(item: Waiting): Promise<boolean> {
  try {
    await send!(item.body);
    failuresInARow = 0;
    return true;
  } catch (why) {
    failuresInARow += 1;
    failed(item, why);
    return false;
  }
}

/**
 * Send the reports that are waiting, oldest first. Called on a timer, when the browser comes back online, and by
 * api.ts after any request succeeds. Stops at the first failure and waits for the next signal. Never throws.
 */
export async function retryErrorReports(): Promise<number> {
  if (flushing || !send || (!waiting.length && !givenUp)) return 0;
  flushing = true;
  let sent = 0;
  try {
    if (timer) { clearTimeout(timer); timer = null; }
    const batch = waiting;
    waiting = [];
    while (batch.length) {
      const item = batch.shift() as Waiting;
      if (await deliver(item)) { sent += 1; continue; }
      waiting = [...batch, ...waiting].slice(-MAX_WAITING);  // the rest keep their order, behind nothing
      break;
    }
    if (!waiting.length && givenUp) {
      const lost = givenUp;
      givenUp = 0;
      const told = await deliver({ tries: MAX_TRIES - 1, body: {
        kind: "unhandled", message: `${lost} error report(s) could not be sent and were given up`, platform: context.platform,
        app_version: context.app_version, screen: "", action: "", request_id: "", stack: "",
      } });
      if (!told) givenUp += lost - 1;  // failed() counted the notice itself
    }
  } catch (why) {
    console.warn("[report] retrying error reports failed", why);
  } finally {
    flushing = false;
    schedule();
  }
  return sent;
}

/** How reports are sent, and on which platform: called once by api.ts. */
export function configureErrorReports(sender: (body: Body) => Promise<unknown>, platform: string) {
  send = sender;
  context.platform = platform === "ios" || platform === "android" ? platform : "web";
}

/** What every report carries: the app's version and the screen the person is on. */
export function setReportContext(next: { app_version?: string | null; screen?: string | null }) {
  if (next.app_version) context.app_version = String(next.app_version).slice(0, 40);
  if (next.screen) context.screen = String(next.screen).slice(0, 120);
}

/** Report one error. Safe to call anywhere: it never throws. Returns whether a report was sent (for tests). */
export function reportError(kind: ErrorKind, error: unknown, extra: Extra = {}): boolean {
  try {
    if (!send) return false;
    const e = error as { message?: unknown; stack?: unknown } | null;
    const message = (typeof error === "string" ? error : String(e?.message ?? error ?? "")).trim().slice(0, 500) || "Unknown error";
    const action = (extra.action || "").split("?")[0].slice(0, 120);
    const key = `${kind}|${action}|${extra.status ?? ""}|${message}`;
    const now = Date.now();
    if (now - (lastSent.get(key) ?? 0) < SAME_EVERY_MS) return false;
    const thisMinute = Math.floor(now / 60_000);
    if (thisMinute !== minute) { minute = thisMinute; sentThisMinute = 0; }
    if (sentThisMinute >= MAX_A_MINUTE) return false;
    sentThisMinute += 1;
    lastSent.set(key, now);
    if (lastSent.size > 200) lastSent.delete(lastSent.keys().next().value as string);
    const screen = context.screen || (typeof window !== "undefined" ? window.location?.pathname || "" : "");
    const body: Body = {
      kind, message, platform: context.platform, app_version: context.app_version, screen: screen.slice(0, 120), action,
      request_id: (extra.requestId || "").slice(0, 64), stack: typeof e?.stack === "string" ? e.stack.slice(0, 4000) : "",
      ...(extra.status === undefined ? {} : { status: extra.status }),
    };
    // A report that can't be sent now (offline, the server down) is kept and sent again: see retryErrorReports.
    const item: Waiting = { body, tries: 0 };
    void deliver(item).then((ok) => { if (ok) void retryErrorReports(); else schedule(); });
    return true;
  } catch (why) {
    console.warn("[report] an error report could not be built", why);
    return false;
  }
}

/** Report uncaught errors and unhandled promise rejections: the browser's events, and React Native's global handler
 * (which keeps calling whatever handler was there before). Once. */
export function installGlobalErrorReports() {
  if (installed) return;
  installed = true;
  const g = globalThis as any;
  if (typeof g.window?.addEventListener === "function") {
    g.window.addEventListener("error", (event: any) => reportError("crash", event?.error ?? event?.message));
    g.window.addEventListener("unhandledrejection", (event: any) => reportError("unhandled", event?.reason));
    g.window.addEventListener("online", () => { void retryErrorReports(); });  // the browser says the network is back
  }
  const eu = g.ErrorUtils;
  if (eu && typeof eu.setGlobalHandler === "function") {
    const previous = typeof eu.getGlobalHandler === "function" ? eu.getGlobalHandler() : null;
    eu.setGlobalHandler((error: unknown, isFatal?: boolean) => {
      reportError(isFatal ? "crash" : "unhandled", error);
      if (typeof previous === "function") previous(error, isFatal);
    });
  }
}

/** Tests: forget what was sent and how. */
export function resetErrorReports() {
  send = null;
  lastSent.clear();
  minute = 0;
  sentThisMinute = 0;
  installed = false;
  context.app_version = "";
  context.screen = "";
  waiting = [];
  givenUp = 0;
  failuresInARow = 0;
  flushing = false;
  if (timer) clearTimeout(timer);
  timer = null;
}
