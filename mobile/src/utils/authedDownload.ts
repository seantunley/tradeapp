/** A file an admin downloads but the browser must never show (#728 review): a dealer's verification document. The file
 *  is fetched with the session in the header (never a link token), checked against the session it began under, and
 *  saved through a download link. It is never opened in a tab: a blob URL in a tab would drop the server's attachment
 *  and sandbox headers. Phones hand the file to the share sheet (api.openAuthedPdf's native branch). */
import { getActingDealership, withSession } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";

const ALLOWED = ["application/pdf", "image/jpeg"];

/** "saved", or "stale" when the session changed meanwhile (nothing is saved then). Throws on a refusal. */
export async function downloadAuthedWeb(path: string, filename: string): Promise<"saved" | "stale"> {
  const started = authGeneration();
  const session = await withSession();
  if (authGeneration() !== started) return "stale";
  const headers = { ...(session.headers as Record<string, string>) };
  const acting = getActingDealership();
  if (acting && !headers["X-Dealership-Id"]) headers["X-Dealership-Id"] = acting;
  const base = process.env.EXPO_PUBLIC_BACKEND_URL || "";
  const res = await fetch(`${base}${path}`, { ...session, headers, cache: "no-store" as RequestCache });
  if (authGeneration() !== started) return "stale";
  if (!res.ok) throw Object.assign(new Error(res.status === 404 ? "This document is no longer available." :
    `The document couldn't be downloaded (the server answered ${res.status}).`), { status: res.status });
  const type = (res.headers.get("content-type") || "").toLowerCase().split(";")[0].trim();
  if (!ALLOWED.includes(type)) throw new Error("The server sent an unexpected file type.");
  const blob = await res.blob();
  if (authGeneration() !== started) return "stale";
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
  return "saved";
}
