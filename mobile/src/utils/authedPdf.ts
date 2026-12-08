/** A PDF the server builds for a signed-in user, opened on the web in a new tab (#468, #469 review).
 *  - The tab is reserved during the click, so a browser that needs a user gesture allows it. If the browser blocks it
 *    anyway, nothing is fetched ("blocked"): a sensitive report is never saved to disk behind the user's back.
 *  - The session goes in the header, never a link token, with the acting dealership as apiFetch sends it. The request is checked against the session it began under
 *    before it is sent, and again before anything is shown; a sign-out or session switch aborts it at once.
 *  - The screen says whether it still wants the PDF (`isCurrent`), and may abort it (`signal`).
 *  - A tab the user closed meanwhile means they changed their mind ("cancelled").
 *  - Anything that isn't a PDF is refused, and the server's refusals get plain messages. */
import { getActingDealership, withSession } from "@/src/api";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";

export type PdfOpen = "opened" | "blocked" | "cancelled" | "stale";

export const FAILURES: Record<number, string> = {
  401: "Your session has ended. Sign in again and retry.",
  403: "You can't open this report.",
  404: "This report isn't stored, or can't be opened.",
  409: "The report changed while it was being prepared. Try again.",
  422: "This report holds nothing that can be shown.",
  503: "The report is busy being prepared. Try again in a moment.",
};

/** Call it synchronously from the click handler: the tab is reserved before the first await. */
export async function openAuthedPdfWeb(
  path: string, opts: { isCurrent: () => boolean; signal?: AbortSignal },
): Promise<PdfOpen> {
  const started = authGeneration();
  const acting = getActingDealership(); // a group manager's dealership, as apiFetch sends it (with the generation above)
  const tab = window.open("", "_blank");  // reserved during the click; null when the browser blocks it
  if (!tab) return "blocked";
  tab.opener = null;  // the report tab can't reach back into the cockpit
  try {
    tab.document.title = "Opening the report…";
  } catch {
    // a browser that won't let us write to the blank tab: the PDF still lands in it
  }
  const abort = new AbortController();
  const stop = () => abort.abort();
  const unsubscribe = subscribeAuthGeneration(stop);  // a sign-out or session switch stops it at once
  opts.signal?.addEventListener("abort", stop);
  const live = () => !abort.signal.aborted && !opts.signal?.aborted && opts.isCurrent() && authGeneration() === started;
  const close = () => {
    if (!tab.closed) tab.close();
  };
  try {
    const session = await withSession();
    if (!live()) {  // the session or the screen changed while the credentials were read: send nothing
      close();
      return "stale";
    }
    const headers = { ...(session.headers as Record<string, string>) };
    if (acting && !headers["X-Dealership-Id"]) headers["X-Dealership-Id"] = acting;
    const base = process.env.EXPO_PUBLIC_BACKEND_URL || "";
    const res = await fetch(`${base}${path}`, { ...session, headers, cache: "no-store" as RequestCache, signal: abort.signal });
    if (!live()) {
      close();
      return "stale";
    }
    if (!res.ok) throw new Error(FAILURES[res.status] ?? `The report couldn't be opened (the server answered ${res.status}).`);
    if (!(res.headers.get("content-type") || "").toLowerCase().includes("application/pdf")) {
      throw new Error("The server didn't send a PDF.");
    }
    const blob = await res.blob();
    if (!live()) {
      close();
      return "stale";
    }
    if (tab.closed) return "cancelled";  // the user closed the tab meanwhile: their choice, nothing is saved
    const url = URL.createObjectURL(blob);
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    tab.location.href = url;
    return "opened";
  } catch (e) {
    close();
    if (!live()) return "stale";  // aborted, signed out or moved on: say nothing
    throw e;
  } finally {
    unsubscribe();
    opts.signal?.removeEventListener("abort", stop);
  }
}
