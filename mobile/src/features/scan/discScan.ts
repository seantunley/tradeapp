/**
 * Licence disc scanning shared by the scan screens: decode a barcode string or a photo on the server (falling back to the
 * on-device parser for a barcode), hand the result to Submit, a car's "attach disc" or a VIN report through storage,
 * and where to go back to.
 *
 * The hand-over (#240) is one stored entry, tagged with the signed-in user, this app session, the screen it is for
 * (scanTarget) and the time. takeScan gives it only to that user, in this session, on that screen, within STASH_MS,
 * and removes it as it reads. Every storage operation (stash, clear, take) runs through one queue, in the order
 * called, so a clear or a take can't interleave with a write. Sign-out (endScanSession) starts a new session and
 * clears the entry: a write still queued from before is dropped, and nothing written earlier can be read after.
 */
import { apiFetch } from "@/src/api";
import { decodeLicenseDisk, type LicenseDiskInfo } from "@/src/utils/licenseDisk";
import { storage } from "@/src/utils/storage";

const STASH_KEY = "app.scan.stash";
// The three keys used before the stash: removed with it, so nothing an older build left behind is ever read.
const OLD_KEYS = ["app.scan.buffer", "app.scan.parsed", "app.scan.photo"];
const STASH_MS = 10 * 60 * 1000;

/** `vinCheck`: the VIN was read from the printed text, not the barcode (#266): the dealer checks it against the disc
 * before carrying on. `wmiMatchesMake`: whether its first three characters fit the make (null: unknown). */
export type DiscScan = { raw: string; parsed: LicenseDiskInfo | null; photo: string | null; vinCheck?: { wmiMatchesMake: boolean | null };
  /** "ocr": a photo the server read by its printed text, not its barcode. */
  source?: string };

/** Something worth carrying on with: at least a VIN or a registration. */
export function usableDisc(d: DiscScan | null | undefined): d is DiscScan {
  const p: any = d?.parsed ?? {};
  return [p.vin, p.licenseNumber, p.licenceNo, p.registration].some((v) => typeof v === "string" && v.trim() !== "");
}

/** The barcode string read by the camera: the server's parser names the fields as Submit expects; offline, the
 * on-device parser does. `generation`: the session the scan began in (src/context/authGeneration.ts); under any
 * other the request isn't sent and this throws (no fallback: the scan is over). */
export async function decodeRaw(raw: string, photo: string | null, generation?: number): Promise<DiscScan> {
  try {
    const json: any = await apiFetch("/api/vehicles/license-disk/decode", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ raw }), generation,
    });
    if (json?.parsed) return { raw, parsed: json.parsed, photo };
  } catch (e: any) {
    if (e?.cancelled) throw e; // the session changed: not "offline"
    // otherwise fall through to the on-device parser
  }
  return { raw, parsed: decodeLicenseDisk(raw), photo };
}

/** A photo of the disc: the server reads the barcode (or the printed text). Throws when nothing usable comes back.
 * `generation`: as for decodeRaw, the photo is sent only under the session the scan began in. */
export async function decodePhoto(dataUrl: string, generation?: number): Promise<DiscScan> {
  const json: any = await apiFetch("/api/vehicles/license-disk/decode", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ image_base64: dataUrl }), generation,
  });
  const d: DiscScan = { raw: json?.raw || "", parsed: json?.parsed ?? null, photo: dataUrl, ...(json?.source === "ocr" && { source: "ocr" }) };
  if (!usableDisc(d)) throw new Error("No VIN or registration could be read from that photo.");
  // Only when the server asks (an older server sends neither field: nothing to confirm).
  if (json?.vin_needs_confirmation === true && d.parsed?.vin) d.vinCheck = { wmiMatchesMake: json?.vin_checks?.wmi_matches_make ?? null };
  return d;
}

let queue: Promise<unknown> = Promise.resolve();
/** Run `op` after every storage operation queued before it. */
function serial<T>(op: () => Promise<T>): Promise<T> {
  const next = queue.then(op);
  queue = next.catch(() => null);  // silent-ok: the caller gets this promise and its error; this copy only keeps the queue going
  return next;
}

let session = Math.random().toString(36).slice(2);

async function removeAll() {
  for (const k of [STASH_KEY, ...OLD_KEYS]) await storage.removeItem(k);
}

/** The screen a scan is handed to: a car's attach disc, a VIN report, the TransUnion value lookup, or Submit (the default). */
export function scanTarget(params: { returnPath?: string; submissionId?: string }): string {
  if (params?.returnPath === "attachDisk" && params?.submissionId) return `attach:${params.submissionId}`;
  return params?.returnPath === "vinReports" || params?.returnPath === "tuLookup" ? params.returnPath : "submit";
}

/** Leave the scan for `owner` on the screen `target`. `current` is asked when the write's turn comes: a scan
 * superseded meanwhile (Re-scan, the screen left) is not written. Throws when the write fails. */
export function stashScan(scan: DiscScan, to: { owner: string | null | undefined; target: string; current?: () => boolean }): Promise<boolean> {
  const mine = session;
  return serial(async () => {
    if (!to.owner || mine !== session || (to.current && !to.current())) return false;
    const ok = await storage.setItem(STASH_KEY, JSON.stringify({ owner: to.owner, session: mine, target: to.target, at: Date.now(), ...scan }));
    if (ok === false) throw new Error("The scan couldn't be saved on this device.");
    return true;
  });
}

export function clearScan(): Promise<void> {
  return serial(removeAll);
}

/** Sign-out: a new session, and the entry cleared after anything already queued. */
export function endScanSession(): Promise<void> {
  session = Math.random().toString(36).slice(2);
  return clearScan();
}

/** The scan left for `owner` on the screen `target`, removed as it is read. Null when there is none, or it was left
 * by someone else, in an earlier session, for another screen, or more than STASH_MS ago. */
export function takeScan(owner: string | null | undefined, target: string): Promise<DiscScan | null> {
  return serial(async () => {
    const text = await storage.getItem<string>(STASH_KEY, "");
    await removeAll();
    let e: any = null;
    try { e = text ? JSON.parse(text) : null; } catch { e = null; }
    if (!e || !owner || e.owner !== owner || e.session !== session || e.target !== target || !(Date.now() - e.at < STASH_MS)) return null;
    return { raw: e.raw || "", parsed: e.parsed ?? null, photo: e.photo ?? null } as DiscScan;
  });
}

/**
 * A scan left for `owner`'s VIN report or TransUnion value lookup (takeScan, which removes it): the VIN, make and
 * printed plate (the licence number, never the eNaTIS register number). Null when nothing was left for them.
 */
export async function takeScannedDisc(owner: string | null | undefined, target: "vinReports" | "tuLookup" = "vinReports"): Promise<{ vin: string; make: string; plate: string } | null> {
  const scan = await takeScan(owner, target);
  if (!scan) return null;
  const buf = scan.raw;
  let p: any = scan.parsed;
  if (!p && buf) { try { p = decodeLicenseDisk(buf); } catch { p = null; } }
  // A short string with no disc separators is a bare VIN.
  const vin = p?.vin || (buf && buf.length >= 6 && buf.length <= 25 && !buf.includes("%") ? buf : "");
  // The plate is the licence number only: `registration` is the server's legacy alias for the eNaTIS register
  // number (#273), and a wrong plate silently fails the NaTIS lookup where an empty one asks the dealer.
  return { vin: String(vin).toUpperCase(), make: String(p?.make || "").trim(), plate: String(p?.licenseNumber || p?.licenceNo || "").toUpperCase() };
}

/** Where a finished scan goes back to: attaching a disc to a car, Submit, or a new VIN report (null: just go back). */
export function scanReturnTarget(params: { returnPath?: string; submissionId?: string }): any {
  if (params?.returnPath === "attachDisk" && params?.submissionId) {
    return { pathname: "/(app)/vehicle/[id]", params: { id: String(params.submissionId), attach: "1" } };
  }
  return params?.returnPath === "submit" ? "/(app)/submit" : params?.returnPath === "vinReports" ? "/(app)/vin-reports/new" : null;
}
