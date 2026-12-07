/** A PDF the server builds for a signed-in user, opened on the web (#468, #469 review). The session goes in the
 *  header, never a link token. The tab is reserved during the click, so a browser that needs a user gesture doesn't
 *  block it; if it's blocked anyway, the PDF downloads instead. Begun under one session and one screen state: if the
 *  user signs out or switches session (authGeneration), or the screen moves on (`isCurrent`), nothing is shown and the
 *  reserved tab closes. Anything that isn't a PDF is refused. */
import { withSession } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";

export type PdfOpen = "opened" | "downloaded" | "stale";

const FAILURES: Record<number, string> = {
  401: "Your session has ended. Sign in again and retry.",
  403: "You can't open this report.",
  404: "This report isn't stored, or can't be opened.",
  409: "The report changed while it was being prepared. Try again.",
  422: "This report holds nothing that can be shown.",
  503: "The report is busy being prepared. Try again in a moment.",
};

/** Call it synchronously from the click handler: the tab is reserved before the first await. */
export async function openAuthedPdfWeb(path: string, opts: { isCurrent: () => boolean; filename: string }): Promise<PdfOpen> {
  const started = authGeneration();
  const tab = window.open("", "_blank");  // reserved during the click; null when the browser blocks it
  if (tab) {
    tab.opener = null;  // the report tab can't reach back into the cockpit
    try {
      tab.document.title = "Opening the report…";
    } catch {
      // a browser that won't let us write to the blank tab: the PDF still lands in it
    }
  }
  const live = () => opts.isCurrent() && authGeneration() === started;
  const drop = () => {
    if (tab && !tab.closed) tab.close();
  };
  try {
    const base = process.env.EXPO_PUBLIC_BACKEND_URL || "";
    const res = await fetch(`${base}${path}`, { ...(await withSession()), cache: "no-store" as RequestCache });
    if (!live()) {
      drop();
      return "stale";
    }
    if (!res.ok) throw new Error(FAILURES[res.status] ?? `The report couldn't be opened (the server answered ${res.status}).`);
    if (!(res.headers.get("content-type") || "").toLowerCase().includes("application/pdf")) {
      throw new Error("The server didn't send a PDF.");
    }
    const blob = await res.blob();
    if (!live()) {
      drop();
      return "stale";
    }
    const url = URL.createObjectURL(blob);
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    if (tab && !tab.closed) {
      tab.location.href = url;
      return "opened";
    }
    const a = document.createElement("a");  // the tab was blocked or closed: save it instead
    a.href = url;
    a.download = opts.filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    return "downloaded";
  } catch (e) {
    drop();
    if (!live()) return "stale";  // signed out or moved on meanwhile: say nothing
    throw e;
  }
}
