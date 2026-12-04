/** How a licence disc scan ended, for the operations console's scan success rate (#261). Fire and forget: never
 * throws, never waits, and sends no VIN, plate, register number or image (the server takes only these fields). */
import { Platform } from "react-native";
import { apiFetch } from "@/src/api";

export type ScanResult = "live" | "photo" | "upload" | "ocr" | "manual" | "cancelled";
export type ScanEvent = {
  result: ScanResult;
  /** From opening the scan screen to the result. */
  ms_to_result?: number | null;
  /** The camera stream on the web, "1920x1080". */
  stream?: string | null;
};

/** "Chrome 131", from the user agent on the web; null elsewhere or when unrecognised. */
function browserName(): string | null {
  const ua = typeof navigator !== "undefined" ? navigator.userAgent ?? "" : "";
  // In order: Edge and Opera also say "Chrome/", Chrome also says "Safari/".
  for (const [key, name] of [["Edg", "Edge"], ["OPR", "Opera"], ["SamsungBrowser", "Samsung"], ["CriOS", "Chrome iOS"],
    ["FxiOS", "Firefox iOS"], ["Firefox", "Firefox"], ["Chrome", "Chrome"], ["Version", "Safari"]]) {
    const m = new RegExp(`${key}/(\\d+)`).exec(ua);
    if (m) return `${name} ${m[1]}`;
  }
  return null;
}

export function recordScan(e: ScanEvent): void {
  try {
    const web = Platform.OS !== "ios" && Platform.OS !== "android";
    const ms = e.ms_to_result;
    const body = {
      result: e.result,
      ms_to_result: typeof ms === "number" && Number.isFinite(ms) && ms >= 0 ? Math.min(Math.round(ms), 3_600_000) : null,
      platform: web ? "web" : Platform.OS,
      browser: web ? browserName() : null,
      stream: typeof e.stream === "string" && /^\d{1,5}x\d{1,5}$/.test(e.stream) ? e.stream : null,
    };
    apiFetch("/api/scan-events", { method: "POST", body: JSON.stringify(body) }).catch(() => {});
  } catch {
    /* measurement never gets in the way of a scan */
  }
}
