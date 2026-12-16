/** How a licence disc scan ended, for the operations console's scan figures (#261). Fire and forget: never throws,
 * never waits, and sends no VIN, plate, register number or image (the server takes only these closed fields). */
import { Platform } from "react-native";
import { apiFetch } from "@/src/api";

export type ScanResult = "live" | "photo" | "upload" | "ocr" | "manual" | "cancelled";
export type ScanBrowser = "chrome" | "safari" | "firefox" | "edge" | "samsung" | "other";
export type ScanEvent = {
  result: ScanResult;
  /** From opening the scan screen to the result. */
  ms_to_result?: number | null;
  /** The camera stream on the web, "1920x1080" (each side 1 to 8192). */
  stream?: string | null;
};

/** The browser family on the web, from the user agent (checked in order: Edge and Samsung also say "Chrome/",
 * Chrome also says "Safari/"); null in the native apps. */
export function browserFamily(ua: string): ScanBrowser {
  if (/Edg(A|iOS)?\//.test(ua)) return "edge";
  if (/SamsungBrowser\//.test(ua)) return "samsung";
  if (/OPR\//.test(ua)) return "other";
  if (/(Firefox|FxiOS)\//.test(ua)) return "firefox";
  if (/(Chrome|CriOS)\//.test(ua)) return "chrome";
  if (/Version\/[\d.]+.*Safari\//.test(ua)) return "safari";
  return "other";
}

const validStream = (s: unknown): s is string => {
  const m = typeof s === "string" ? /^(\d{1,4})x(\d{1,4})$/.exec(s) : null;
  return !!m && [m[1], m[2]].every((v) => Number(v) >= 1 && Number(v) <= 8192);
};

/** `generation`: the session generation the scan happened under (src/context/authGeneration.ts); apiFetch refuses
 * to send it under any other, even one that begins while the credentials are being read. */
export function recordScan(e: ScanEvent, { generation }: { generation?: number } = {}): void {
  try {
    const web = Platform.OS !== "ios" && Platform.OS !== "android";
    const ms = e.ms_to_result;
    const body = {
      result: e.result,
      ms_to_result: typeof ms === "number" && Number.isFinite(ms) && ms >= 0 ? Math.min(Math.round(ms), 3_600_000) : null,
      platform: web ? "web" : Platform.OS,
      browser: web ? browserFamily(typeof navigator !== "undefined" ? navigator.userAgent ?? "" : "") : null,
      stream: validStream(e.stream) ? e.stream : null,
    };
    apiFetch("/api/scan-events", { method: "POST", body: JSON.stringify(body), generation }).catch(() => {});  // silent-ok: scan measurements are best effort, and apiFetch reports a failed request
  } catch { /* silent-ok: measurement never gets in the way of a scan */ }
}
