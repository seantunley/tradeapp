/** Shared provider-backed check for a new standard photo candidate. No voice dependency. */
import type { PhotoKey } from "./options";

export type PhotoCheckStatus = "checking" | "ok" | "retake" | "uncertain" | "unavailable" | "duplicate" | "rejected";
export type PhotoCheck = { uri: string; status: PhotoCheckStatus; message: string };
const MESSAGES: Record<string,string> = {
  wrong_view: "This may be the wrong angle. Check the required view.",
  cropped_vehicle: "Part of the vehicle may be cut off. Step back and retake.",
  not_vehicle: "Photo rejected: no vehicle is visible. Retake the required vehicle photograph.",
  obstructed: "Something appears to obstruct the vehicle.",
  unclear: "The view may not be clear enough.",
};
export const duplicateMessage = "Same photo as another slot. Please retake.";
export const unavailableMessage = "View check unavailable. Review the photo yourself.";

export function duplicatePhoto(photos: Partial<Record<PhotoKey,string>>, slot: PhotoKey, uri: string): boolean {
  return !!uri && Object.entries(photos).some(([key,value]) => key !== slot && value === uri);
}
export function photoCheckResult(uri: string, result: unknown): PhotoCheck {
  const res = result as { status?: string; issues?: unknown } | null;
  if (res?.status === "ok" && Array.isArray(res.issues) && res.issues.length === 0)
    return { uri, status: "ok", message: "View looks suitable." };
  if (res?.status === "retake" && Array.isArray(res.issues) && res.issues.length &&
      res.issues.every(i => typeof i === "string" && Object.prototype.hasOwnProperty.call(MESSAGES,i)))
    return res.issues.includes("not_vehicle")
      ? { uri, status: "rejected", message: MESSAGES.not_vehicle }
      : { uri, status: "retake", message: [...new Set(res.issues)].map(i => MESSAGES[i]).join(" ") };
  if (res?.status === "uncertain" && Array.isArray(res.issues) && res.issues.length === 0)
    return { uri, status: "uncertain", message: "View could not be confirmed. Review it yourself." };
  return { uri, status: "unavailable", message: unavailableMessage };
}
export async function smallInspectionPhoto(uri: string, { maxEdge = 640, maxBytes = 350_000, quality = .72 } = {}): Promise<Blob> {
  if (!uri.startsWith("data:image/")) throw new Error("Choose a new photo first");
  const image = new window.Image();
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("Photo unavailable")), 5000);
    image.onload = () => { clearTimeout(t); resolve(); };
    image.onerror = () => { clearTimeout(t); reject(new Error("Photo unavailable")); };
    image.src = uri;
  });
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, maxEdge / Math.max(image.naturalWidth, image.naturalHeight));
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Photo unavailable");
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  return await new Promise<Blob>((resolve, reject) => canvas.toBlob(b => b && b.size <= maxBytes ? resolve(b) : reject(new Error("Photo unavailable")), "image/jpeg", quality));
}

/** The photo cannot be staged while the candidate is pending or definitively invalid.
 * Other view warnings and the existing uncertain/unavailable fallback remain advisory.
 */
export function mayStagePhoto(check: PhotoCheck): boolean {
  return check.status !== "checking" && check.status !== "rejected" && check.status !== "duplicate";
}

export async function inspectionPhotoDigest(blob: Blob): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer())),
    b => b.toString(16).padStart(2, "0")).join("");
}

/** A rejected replacement must not imply that the previous accepted photo failed. */
export function candidateMessage(check: Pick<PhotoCheck, "status" | "message">, hasPrevious: boolean): string {
  if (check.status === "rejected") return hasPrevious
    ? "New photo rejected: no vehicle is visible. Retake the required vehicle photograph. Your previous photo is kept."
    : MESSAGES.not_vehicle;
  if (check.status === "duplicate") return hasPrevious
    ? "New photo is the same as another slot. Please retake. Your previous photo is kept."
    : duplicateMessage;
  return check.message;
}
