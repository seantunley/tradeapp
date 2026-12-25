/**
 * The code of each web page, by address. The router opens a page in the same frame when its code is already here.
 * When it isn't, React shows the loading mark and then holds the finished page back for up to 300 ms (#1444).
 * So the code is fetched early: at launch for the address being opened, and when idle for the pages a dealer can reach.
 * Code only. Nothing here mounts a screen or reads anyone's data.
 */
import { Platform } from "react-native";

type Load = () => Promise<unknown>;

/** Everyday dealer pages, in the order they are worth having. */
const DEALER: Record<string, Load> = {
  "/": () => import("../../app/(app)/index"),
  "/cover": () => import("../../app/(app)/cover"),
  "/get-cover": () => import("../../app/(app)/get-cover"),
  "/submissions": () => import("../../app/(app)/submissions"),
  "/my-covers": () => import("../../app/(app)/my-covers"),
  "/history": () => import("../../app/(app)/history"),
  "/vehicle/[id]": () => import("../../app/(app)/vehicle/[id]"),
  "/cover/[id]": () => import("../../app/(app)/cover/[id]"),
  "/covers/[id]": () => import("../../app/(app)/covers/[id]"),
  "/trading-desk": () => import("../../app/(app)/trading-desk"),
  "/vin-reports": () => import("../../app/(app)/vin-reports/index"),
  "/vin-reports/new": () => import("../../app/(app)/vin-reports/new"),
  "/rewards": () => import("../../app/(app)/rewards"),
  "/more": () => import("../../app/(app)/more"),
  "/profile": () => import("../../app/(app)/profile"),
  "/deal-outcomes": () => import("../../app/(app)/deal-outcomes"),
  "/saved-drafts": () => import("../../app/(app)/saved-drafts"),
  "/suppliers": () => import("../../app/(app)/suppliers"),
  "/external-dealers": () => import("../../app/(app)/external-dealers"),
  "/support": () => import("../../app/support"),
  "/submit": () => import("../../app/(app)/submit"),
  "/scan": () => import("../../app/(app)/scan"),
};

const OTHER: Record<string, Load> = {
  "/login": () => import("../../app/(auth)/login"),
  "/operations": () => import("../../app/operations"),
  "/backups": () => import("../../app/backups"),
  "/status": () => import("../../app/status"),
  "/helpdesk": () => import("../../app/helpdesk"),
  "/dealers": () => import("../../app/(app)/dealers"),
  "/governance": () => import("../../app/(app)/governance"),
  "/partner-api": () => import("../../app/(app)/partner-api"),
  "/regional": () => import("../../app/(app)/regional"),
  "/since": () => import("../../app/(app)/since"),
  "/vehicle/complete/[id]": () => import("../../app/(app)/vehicle/complete/[id]"),
};

/** The page an address opens, or undefined for one this list doesn't know. */
export function pageFor(path: string): string | undefined {
  const page = path.replace(/^\/(vehicle\/complete|vehicle|covers?)\/[^/]+$/, "/$1/[id]");
  return Object.hasOwn(DEALER, page) || Object.hasOwn(OTHER, page) ? page : undefined;
}

/** Fetch one page's code. */
export function loadPage(path: string): Promise<unknown> | undefined {
  const page = pageFor(path);
  return page ? (DEALER[page] ?? OTHER[page])().catch(() => undefined) : undefined; // silent-ok: the visit itself asks again and shows the error
}

/** False on a phone app, and where the reader is saving data or on a very slow line. */
export function canWarm(): boolean {
  if (Platform.OS !== "web" || typeof window === "undefined") return false;
  const line = (window.navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } })?.connection;
  return !line?.saveData && !line?.effectiveType?.endsWith("2g");
}

/** Fetch the other dealer pages one at a time while the browser is idle. Returns a stop. */
export function warmDealerPages(): () => void {
  if (!canWarm()) return () => {};
  const pages = Object.keys(DEALER);
  let stopped = false;
  const next = () => {
    const page = pages.shift();
    if (stopped || !page) return;
    void DEALER[page]().then(() => {
      if (typeof requestIdleCallback === "function") requestIdleCallback(next, { timeout: 2_000 });
      else setTimeout(next, 200);
    }, () => undefined); // silent-ok: offline, or a newer version is out and these files are gone. Stop asking.
  };
  const timer = setTimeout(next, 1_500); // after the opened page's own reads
  return () => { stopped = true; clearTimeout(timer); };
}
