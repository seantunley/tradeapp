import { Platform } from "react-native";

/** The browser knows it has no connection. False says nothing: a phone with bars but no data still reads as online. */
export const offline = () => Platform.OS === "web" && typeof navigator !== "undefined" && navigator.onLine === false;

/** Web only: the site itself answers now. HEAD goes past the copies the service worker keeps. */
export async function siteAnswers(waitMs = 8000): Promise<boolean> {
  if (offline()) return false;
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), waitMs);
  try {
    return (await fetch("/", { method: "HEAD", cache: "no-store", signal: stop.signal })).ok;
  } catch {
    return false; // silent-ok: no answer is the answer
  } finally { clearTimeout(timer); }
}
