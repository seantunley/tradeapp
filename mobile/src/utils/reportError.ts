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
 *
 * A report belongs to the session it happened in. It remembers that session (a number api.ts supplies, which changes
 * at every sign-in, sign-out and switch; for a failed request, the session the request was sent with), and the
 * sender is told whether it is still the same one. If it is not, the
 * report goes out with no session at all: a report from one person's screen, sent late, must never be recorded under
 * the name of whoever signed in afterwards.
 */
export type ErrorKind = "crash" | "unhandled" | "request";
type Body = {
  kind: ErrorKind; message: string; platform: "web" | "ios" | "android"; app_version: string; screen: string;
  action: string; status?: number; request_id: string; stack: string;
};
/** `session`: the session the failed work belonged to, when it is known (api.ts passes the one a request was sent
 * with). A request sent as one person can fail after someone else has signed in: its report belongs to the first. */
type Extra = { action?: string; status?: number; requestId?: string; session?: number };
type Waiting = { body: Body; tries: number; session: number };
/** How a report is sent. `sameSession` is false when the session has changed since the error happened: the sender
 * must then send it with no session. */
type Sender = (body: Body, sameSession: boolean) => Promise<unknown>;
type Outcome = "sent" | "retry" | "gone";

const MAX_A_MINUTE = 10;
const SAME_EVERY_MS = 60_000;
export const MAX_WAITING = 20;
export const MAX_TRIES = 5;
export const RETRY_AFTER_MS = [5_000, 15_000, 60_000, 300_000];
let send: Sender | null = null;
let session: () => number = () => 0;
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

/** Put reports in the queue, oldest first. Over the cap the oldest give way, and each one is counted. */
function keep(...items: Waiting[]) {
  waiting.push(...items);
  while (waiting.length > MAX_WAITING) { waiting.shift(); givenUp += 1; }
}

function schedule() {
  if (timer || (!waiting.length && !givenUp)) return;  // also when only the count of lost reports is left to send
  const wait = RETRY_AFTER_MS[Math.min(failuresInARow, RETRY_AFTER_MS.length) - 1] ?? RETRY_AFTER_MS[0];
  timer = setTimeout(() => { timer = null; void retryErrorReports(); }, wait);
  (timer as any)?.unref?.();  // never keeps a test or a script alive
}

/** Try to send one report. "retry": it failed and is worth another try (the caller puts it back in the queue).
 * "gone": it was given up (refused for good, or out of tries) and counted. */
async function deliver(item: Waiting): Promise<Outcome> {
  try {
    await send!(item.body, item.session === session());
    failuresInARow = 0;
    return "sent";
  } catch (why) {
    failuresInARow += 1;
    item.tries += 1;
    if (!worthRetrying(why) || item.tries >= MAX_TRIES) {
      givenUp += 1;
      console.warn("[report] an error report was given up", why);
      return "gone";
    }
    console.warn("[report] an error report could not be sent; it will be sent again", why);
    return "retry";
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
    waiting = [];  // reports made while this pass runs queue up behind the batch
    while (batch.length) {
      const outcome = await deliver(batch[0]);
      if (outcome !== "retry") batch.shift();
      if (outcome === "sent") { sent += 1; continue; }
      break;
    }
    if (batch.length) {  // what was not sent goes back in front, in its order; anything over the cap is counted
      const arrived = waiting;
      waiting = [];
      keep(...batch, ...arrived);
    }
    if (!waiting.length && givenUp) {
      const lost = givenUp;
      givenUp = 0;
      const told = await deliver({ tries: MAX_TRIES - 1, session: -1, body: {
        kind: "unhandled", message: `${lost} error report(s) could not be sent and were given up`, platform: context.platform,
        app_version: context.app_version, screen: "", action: "", request_id: "", stack: "",
      } });
      if (told !== "sent") givenUp += lost - 1;  // deliver counted the notice itself; the timer tries again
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
export function configureErrorReports(sender: Sender, platform: string, currentSession: () => number = () => 0) {
  send = sender;
  session = currentSession;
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
    // the session the error happened in: the one the request was sent with, or else the one signed in now
    const item: Waiting = { body, tries: 0, session: extra.session ?? session() };
    void deliver(item).then((outcome) => {
      if (outcome === "sent") { void retryErrorReports(); return; }
      if (outcome === "retry") keep(item);
      schedule();
    });
    return true;
  } catch (why) {
    console.warn("[report] an error report could not be built", why);
    return false;
  }
}

/** A handler for an error the code catches and gets past, but someone should know about (#323): it reports the error
 * (`action` says what was being done) and returns `fallback`. `promise.catch(reportCaught("open a listing"))`, or
 * `catch (e) { reportCaught("read the scanned disc")(e); }`. A caught error that is right to hide carries
 * `silent-ok: <reason>` instead (__tests__/silentCatches.test.ts). */
export function reportCaught<T = undefined>(action: string, fallback?: T): (error: unknown) => T {
  return (error: unknown) => {
    reportError("unhandled", error, { action });
    return fallback as T;
  };
}

/** `reportCaught` for a step that holds something private (#323 review): a link with a set-up secret or a sign-in
 * code. Only the fixed words "Could not <action>" are sent; the error's message and stack never are, because an
 * operating system's "can't open" error quotes the link it was given. Use it wherever a link is opened. */
export function reportCaughtWithoutDetail<T = undefined>(action: string, fallback?: T): (error: unknown) => T {
  return () => {
    reportError("unhandled", `Could not ${action}`, { action });
    return fallback as T;
  };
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
      // On the web, Metro's on-demand import first tries the module synchronously and reports that miss here before
      // it loads the chunk (#1238). Not a crash: a chunk that really fails rejects the import, and a miss nothing
      // catches still reaches the window's error event.
      if (!(context.platform === "web" && /^Requiring unknown module/.test((error as any)?.message ?? ""))) {
        reportError(isFatal ? "crash" : "unhandled", error);
      }
      if (typeof previous === "function") previous(error, isFatal);
    });
  }
}

/** Tests: forget what was sent and how. */
export function resetErrorReports() {
  send = null;
  session = () => 0;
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
