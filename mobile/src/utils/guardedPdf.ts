/**
 * A PDF the server builds for the signed-in user (a VIN report, a covering dealer's copy of a seller's report, an
 * expired car's snapshot): opened in a tab or downloaded on the web; opened in the browser or shared on the phone.
 * It can hold owners' names, so delivery is guarded (#623 and #621 reviews), as openAuthedPdfWeb is for the cockpit
 * (#468). One helper for every such PDF, so each gets the same safeguards:
 * - The session generation (sign-in, sign-out, account and acting dealership: src/context/authGeneration.ts) is
 *   captured before anything is awaited; a change aborts the request at once, and a late answer is dropped.
 * - The screen says whether it still wants the PDF (`isCurrent`) and may abort it (`signal`); a dropped answer is
 *   "stale" and says nothing.
 * - The request carries the session as apiFetch sends it (header or cookie) and the acting dealership.
 * - Anything that isn't a PDF is refused. On the phone the downloaded copy is deleted when it is refused, dropped or
 *   shared (iOS), and any copy an Android share kept is deleted at a later open. Each opening downloads into its own
 *   folder, so two openings never share, overwrite or delete each other's file.
 */
import { Platform } from "react-native";
import * as WebBrowser from "expo-web-browser";
import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";

import { getActingDealership, grantedUrl, withSession } from "@/src/api";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";
import { FAILURES, openAuthedPdfWeb, refusal } from "@/src/utils/authedPdf";

export type PdfOpts = {
  isCurrent?: () => boolean; signal?: AbortSignal; title?: string;
  browser?: { controlsColor?: string; toolbarColor?: string };
  /** The screen has a Download button beside this one, so a blocked tab may point to it. */
  hasDownload?: boolean;
};

/** What a blocked tab says: Download is named only where the screen has that button (#1499). */
export const tabBlocked = (hasDownload?: boolean) =>
  `Your browser blocked the new tab. Allow pop-ups for TradeApp${hasDownload ? ", or use Download." : ", then try again."}`;

const isPdf = (type: string | null | undefined) => (type || "").toLowerCase().includes("application/pdf");
const refused = (status: number) => new Error(FAILURES[status] ?? `The report couldn't be opened (the server answered ${status}).`);

/** Folders an Android share was handed and may still be reading: each goes at a later open (or with the OS cache). */
const sharedEarlier = new Set<string>();
const remove = (uri: string | null) => (uri ? FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => undefined) : Promise.resolve());  // silent-ok: a temporary file left behind goes at a later open or with the OS cache
let openings = 0;

/** `path` on the API, saved or shared as `name` (made file-safe). Call it straight from the press (a web "view"
 *  reserves its tab before the first await). "stale": the session or the screen moved on; say nothing. */
export async function openGuardedPdf(path: string, name: string, mode: "view" | "download", opts: PdfOpts = {}): Promise<"done" | "stale"> {
  const isCurrent = opts.isCurrent ?? (() => true);
  if (Platform.OS === "web" && mode === "view") {
    const r = await openAuthedPdfWeb(path, { isCurrent, signal: opts.signal });
    if (r === "blocked") throw new Error(tabBlocked(opts.hasDownload));
    return r === "opened" ? "done" : "stale";
  }
  const started = authGeneration();
  const acting = getActingDealership();
  const abort = new AbortController();
  let cancelNative: (() => void) | null = null;
  const stop = () => { abort.abort(); cancelNative?.(); };
  const unsubscribe = subscribeAuthGeneration(stop); // signed out, someone else, another dealership: stop at once
  opts.signal?.addEventListener("abort", stop);
  const live = () => !abort.signal.aborted && !opts.signal?.aborted && isCurrent() && authGeneration() === started;
  const filename = name.replace(/[^A-Za-z0-9._-]+/g, "_");
  let dir: string | null = null; // this opening's own cache folder (phone): its file, and only it, is cleaned up
  try {
    if (Platform.OS !== "web" && mode === "view") {
      const url = await grantedUrl(path); // a five-minute grant for this one path (apiFetch checks the session)
      if (!live()) return "stale";
      await WebBrowser.openBrowserAsync(url, { dismissButtonStyle: "close", enableBarCollapsing: true, ...opts.browser });
      return "done";
    }
    const session = await withSession();
    if (!live()) return "stale"; // the session or the screen changed while the credentials were read: send nothing
    const headers = { ...(session.headers as Record<string, string>) };
    if (acting) headers["X-Dealership-Id"] = acting;
    const base = process.env.EXPO_PUBLIC_BACKEND_URL || "";

    if (Platform.OS === "web") {
      const res = await fetch(`${base}${path}`, { ...session, headers, cache: "no-store" as RequestCache, signal: abort.signal });
      if (!live()) return "stale";
      if (!res.ok) throw await refusal(res);
      if (!isPdf(res.headers.get("content-type"))) throw new Error("The server didn't send a PDF.");
      const blob = await res.blob();
      if (!live()) return "stale";
      const objectUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = objectUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
      return "done";
    }

    const cacheDir = FileSystem.cacheDirectory || FileSystem.documentDirectory;
    if (!cacheDir) throw new Error("No cache directory available.");
    for (const old of [...sharedEarlier]) { sharedEarlier.delete(old); await remove(old); } // never this opening's
    if (!live()) return "stale";
    // A folder of its own per opening, so the friendly file name stays: a close and reopen, or another order of the
    // same VIN and type, never writes, shares or deletes another opening's file.
    openings += 1;
    dir = `${cacheDir}vin-report-${Date.now().toString(36)}-${openings}-${Math.random().toString(36).slice(2, 8)}/`;
    await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
    if (!live()) return "stale";
    const file = `${dir}${filename}`;
    const task = FileSystem.createDownloadResumable(`${base}${path}`, file, { headers });
    cancelNative = () => { task.cancelAsync().catch(() => undefined); };  // silent-ok: cancelling a download that already ended has nothing to do
    const dl = await task.downloadAsync();
    if (!live()) return "stale";
    if (!dl || dl.status !== 200) throw refused(dl?.status ?? 0);
    const type = dl.headers?.["Content-Type"] ?? dl.headers?.["content-type"] ?? dl.mimeType;
    if (!isPdf(type)) throw new Error("The server didn't send a PDF.");
    if (!(await Sharing.isAvailableAsync())) throw new Error("This device can't open PDFs from the app.");
    if (!live()) return "stale";
    const shared = dir;
    dir = null; // handed to the share sheet: kept until it is done with
    if (Platform.OS !== "ios") sharedEarlier.add(shared);
    try {
      await Sharing.shareAsync(file, { mimeType: "application/pdf", dialogTitle: opts.title ?? "Report", UTI: "com.adobe.pdf" });
    } finally {
      // ponytail: iOS resolves when the sheet closes, so the copy goes now; Android may still be reading it, so its
      // folder goes at a later open (or with the OS cache).
      if (Platform.OS === "ios") await remove(shared);
    }
    return "done";
  } catch (e) {
    if (!live()) return "stale"; // aborted, signed out or moved on: say nothing
    throw e;
  } finally {
    await remove(dir); // a refused, failed or dropped download leaves nothing behind: its own folder, nothing else
    unsubscribe();
    opts.signal?.removeEventListener("abort", stop);
  }
}
