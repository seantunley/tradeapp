/**
 * Licence disc scanning shared by the scan screens: decode a barcode string or a photo on the server (falling back to the
 * on-device parser for a barcode), hand the result to Submit, a car's "attach disc" or a VIN report through storage,
 * and where to go back to.
 *
 * The hand-over (#240) is one stored entry, tagged with the signed-in user and the time: takeScan gives it only to that
 * user within STASH_MS and removes it as it reads (one reader at a time), so a disc and its photo never outlive the
 * hand-over or reach another account on a shared phone. Sign-out clears it too (AuthContext).
 */
import { apiFetch } from "@/src/api";
import { decodeLicenseDisk, type LicenseDiskInfo } from "@/src/utils/licenseDisk";
import { storage } from "@/src/utils/storage";

const STASH_KEY = "app.scan.stash";
// The three keys used before the stash: removed with it, so nothing an older build left behind is ever read.
const OLD_KEYS = ["app.scan.buffer", "app.scan.parsed", "app.scan.photo"];
const STASH_MS = 10 * 60 * 1000;

export type DiscScan = { raw: string; parsed: LicenseDiskInfo | null; photo: string | null };

/** Something worth carrying on with: at least a VIN or a registration. */
export function usableDisc(d: DiscScan | null | undefined): d is DiscScan {
  const p: any = d?.parsed ?? {};
  return [p.vin, p.licenseNumber, p.licenceNo, p.registration].some((v) => typeof v === "string" && v.trim() !== "");
}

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

/** A photo of the disc: the server reads the barcode (or the printed text). Throws when nothing usable comes back. */
export async function decodePhoto(dataUrl: string): Promise<DiscScan> {
  const json: any = await apiFetch("/api/vehicles/license-disk/decode", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ image_base64: dataUrl }),
  });
  const d = { raw: json?.raw || "", parsed: json?.parsed ?? null, photo: dataUrl };
  if (!usableDisc(d)) throw new Error("No VIN or registration could be read from that photo.");
  return d;
}

/** Leave the scan for `owner` (the signed-in user's id) to pick up with takeScan. */
export async function stashScan(scan: DiscScan, owner: string | null | undefined) {
  if (!owner) return;
  await storage.setItem(STASH_KEY, JSON.stringify({ owner, at: Date.now(), ...scan }));
}

export async function clearScan() {
  for (const k of [STASH_KEY, ...OLD_KEYS]) await storage.removeItem(k);
}

let queue: Promise<unknown> = Promise.resolve();
/** The scan left for `owner`, removed as it is read: one reader at a time, so two screens can't both take it. Null
 * when there is none, it was left by someone else, or it is older than STASH_MS. */
export function takeScan(owner: string | null | undefined): Promise<DiscScan | null> {
  const next = queue.then(async () => {
    const text = await storage.getItem<string>(STASH_KEY, "");
    await clearScan();
    let e: any = null;
    try { e = text ? JSON.parse(text) : null; } catch { e = null; }
    if (!e || !owner || e.owner !== owner || !(Date.now() - e.at < STASH_MS)) return null;
    return { raw: e.raw || "", parsed: e.parsed ?? null, photo: e.photo ?? null } as DiscScan;
  });
  queue = next.catch(() => null);
  return next;
}

/** Where a finished scan goes back to: attaching a disc to a car, Submit, or a new VIN report (null: just go back). */
export function scanReturnTarget(params: { returnPath?: string; submissionId?: string }): any {
  if (params?.returnPath === "attachDisk" && params?.submissionId) {
    return { pathname: "/(app)/vehicle/[id]", params: { id: String(params.submissionId), attach: "1" } };
  }
  return params?.returnPath === "submit" ? "/(app)/submit" : params?.returnPath === "vinReports" ? "/(app)/vin-reports/new" : null;
}
