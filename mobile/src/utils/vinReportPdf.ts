/**
 * A finished VIN report's PDF: opened in a tab or downloaded on the web; opened in the browser or shared on the phone.
 * It can hold owners' names, so delivery is guarded (#623 review), as openAuthedPdfWeb is for the cockpit (#468):
 * - The session generation (sign-in, sign-out, account and acting dealership: src/context/authGeneration.ts) is
 *   captured before anything is awaited; a change aborts the request at once, and a late answer is dropped.
 * - The screen says whether it still wants the PDF (`isCurrent`) and may abort it (`signal`); a dropped answer is
 *   "stale" and says nothing.
 * - The request carries the session as apiFetch sends it (header or cookie) and the acting dealership.
 * - Anything that isn't a PDF is refused. On the phone the downloaded copy is deleted when it is refused, dropped or
 *   shared (iOS), and any copy left from an earlier open is deleted before the next.
 */
import { Platform } from "react-native";
import * as WebBrowser from "expo-web-browser";
import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";

import { getActingDealership, grantedUrl, withSession } from "@/src/api";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";
import { FAILURES, openAuthedPdfWeb } from "@/src/utils/authedPdf";

type Order = { id: string; vin?: string; report_type?: string };
export type VinPdfOpts = { isCurrent?: () => boolean; signal?: AbortSignal; browser?: { controlsColor?: string; toolbarColor?: string } };

const isPdf = (type: string | null | undefined) => (type || "").toLowerCase().includes("application/pdf");
const refused = (status: number) => new Error(FAILURES[status] ?? `The report couldn't be opened (the server answered ${status}).`);

/** The copy the last phone download left in the cache (deleted before the next one). */
let leftOver: string | null = null;
const remove = (uri: string | null) => (uri ? FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => undefined) : Promise.resolve());

/** Call it straight from the press (a web "view" reserves its tab before the first await). */
export async function openVinReportPdf(order: Order, mode: "view" | "download", opts: VinPdfOpts = {}): Promise<"done" | "stale"> {
  const path = `/api/vin-reports/${encodeURIComponent(order.id)}/pdf`;
  const isCurrent = opts.isCurrent ?? (() => true);
  if (Platform.OS === "web" && mode === "view") {
    const r = await openAuthedPdfWeb(path, { isCurrent, signal: opts.signal });
    if (r === "blocked") throw new Error("Your browser blocked the new tab. Allow pop-ups for TradeAPP, or use Download.");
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
  const filename = `vin-report_${(order.report_type || "report").replace("_", "-")}_${order.vin || order.id.slice(0, 8)}.pdf`.replace(/[^A-Za-z0-9._-]+/g, "_");
  let file: string | null = null;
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
      if (!res.ok) throw refused(res.status);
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
    await remove(leftOver);
    leftOver = null;
    if (!live()) return "stale";
    file = `${cacheDir}${filename}`;
    const task = FileSystem.createDownloadResumable(`${base}${path}`, file, { headers });
    cancelNative = () => { task.cancelAsync().catch(() => undefined); };
    const dl = await task.downloadAsync();
    if (!live()) return "stale";
    if (!dl || dl.status !== 200) throw refused(dl?.status ?? 0);
    const type = dl.headers?.["Content-Type"] ?? dl.headers?.["content-type"] ?? dl.mimeType;
    if (!isPdf(type)) throw new Error("The server didn't send a PDF.");
    if (!(await Sharing.isAvailableAsync())) throw new Error("This device can't open PDFs from the app.");
    if (!live()) return "stale";
    const shared = file;
    file = null; // handed to the share sheet: kept until it is done with
    leftOver = shared;
    await Sharing.shareAsync(shared, { mimeType: "application/pdf", dialogTitle: "VIN Report", UTI: "com.adobe.pdf" });
    // ponytail: iOS resolves when the sheet closes, so the copy goes now; Android may still be reading it, so it goes
    // at the next open (or with the OS cache).
    if (Platform.OS === "ios") { await remove(shared); leftOver = null; }
    return "done";
  } catch (e) {
    if (!live()) return "stale"; // aborted, signed out or moved on: say nothing
    throw e;
  } finally {
    await remove(file); // a refused, failed or dropped download leaves nothing behind
    unsubscribe();
    opts.signal?.removeEventListener("abort", stop);
  }
}
