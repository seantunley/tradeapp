/**
 * Licence disc scanning shared by the scan screens: decode a barcode string or a photo on the server (falling back to the
 * on-device parser for a barcode), hand the result to Submit through storage, and where to go back to.
 */
import { apiFetch } from "@/src/api";
import { decodeLicenseDisk, type LicenseDiskInfo } from "@/src/utils/licenseDisk";
import { storage } from "@/src/utils/storage";

export const SCAN_BUFFER_KEY = "app.scan.buffer";
export const SCAN_PARSED_KEY = "app.scan.parsed";
// Base64 image (data-URL) of the licence disc so the submit screen can
// upload it alongside the decoded data — one persisted photo, whether
// the user scanned via the camera or picked from their library.
export const SCAN_PHOTO_KEY = "app.scan.photo";

export type DiscScan = { raw: string; parsed: LicenseDiskInfo | null; photo: string | null };

/** The barcode string read by the camera: the server's parser names the fields as Submit expects; offline, the
 * on-device parser does. */
export async function decodeRaw(raw: string, photo: string | null): Promise<DiscScan> {
  try {
    const json: any = await apiFetch("/api/vehicles/license-disk/decode", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ raw }),
    });
    if (json?.parsed) return { raw, parsed: json.parsed, photo };
  } catch {
    // fall through to the on-device parser
  }
  return { raw, parsed: decodeLicenseDisk(raw), photo };
}

/** A photo of the disc: the server reads the barcode (or the printed text). Throws when it can't. */
export async function decodePhoto(dataUrl: string): Promise<DiscScan> {
  const json: any = await apiFetch("/api/vehicles/license-disk/decode", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ image_base64: dataUrl }),
  });
  return { raw: json?.raw || "", parsed: json?.parsed || {}, photo: dataUrl };
}

/** Leave the scan for Submit (or the caller) to pick up on focus. */
export async function stashScan({ raw, parsed, photo }: DiscScan) {
  await storage.setItem(SCAN_BUFFER_KEY, raw);
  if (parsed && Object.keys(parsed).length) await storage.setItem(SCAN_PARSED_KEY, JSON.stringify(parsed));
  if (photo) await storage.setItem(SCAN_PHOTO_KEY, photo);
}

export async function clearScan() {
  await storage.removeItem(SCAN_BUFFER_KEY);
  await storage.removeItem(SCAN_PARSED_KEY);
  await storage.removeItem(SCAN_PHOTO_KEY);
}

/**
 * A scan left for a VIN report: the VIN, make and printed plate (the licence number, never the eNaTIS register
 * number), then the scan is cleared. Null when nothing was left.
 */
export async function takeScannedDisc(): Promise<{ vin: string; make: string; plate: string } | null> {
  const parsedRaw = await storage.getItem<string>(SCAN_PARSED_KEY, "");
  const buf = await storage.getItem<string>(SCAN_BUFFER_KEY, "");
  if (!parsedRaw && !buf) return null;
  let p: any = null;
  try { p = parsedRaw ? JSON.parse(parsedRaw) : null; } catch { p = null; }
  if (!p && buf) { try { p = decodeLicenseDisk(buf); } catch { p = null; } }
  await clearScan();
  // A short string with no disc separators is a bare VIN.
  const vin = p?.vin || (buf && buf.length >= 6 && buf.length <= 25 && !buf.includes("%") ? buf : "");
  return { vin: String(vin).toUpperCase(), make: String(p?.make || "").trim(), plate: String(p?.licenseNumber || p?.licenceNo || p?.registration || "").toUpperCase() };
}

/** Where a finished scan goes back to: attaching a disc to a car, Submit, or a new VIN report (null: just go back). */
export function scanReturnTarget(params: { returnPath?: string; submissionId?: string }): any {
  if (params?.returnPath === "attachDisk" && params?.submissionId) {
    return { pathname: "/(app)/vehicle/[id]", params: { id: String(params.submissionId), attach: "1" } };
  }
  return params?.returnPath === "submit" ? "/(app)/submit" : params?.returnPath === "vinReports" ? "/(app)/vin-reports/new" : null;
}
