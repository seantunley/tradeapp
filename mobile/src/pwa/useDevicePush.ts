/** Whether this browser or Home Screen app gets push, and turning it on (#1386) or off (#1613). Used by the dealer's Notifications card
 *  and the admin's NOC status page. Web only: the phone apps ask at sign-in. */
import { useEffect, useState } from "react";

import { toast } from "@/src/components/feedback/toast";
import { releaseThisDevice } from "@/src/context/AuthContext";
import { reportCaught } from "@/src/utils/reportError";
import { enableWebPush, keepWebPushOff, webPushState, type WebPushState } from "./webPush";

const isApple = () => typeof navigator !== "undefined" && /iPhone|iPad|iPod/.test(navigator.userAgent || "");

export function deviceLine(state: WebPushState): string {
  switch (state) {
    case "on": return "Push notifications are on for this device.";
    case "default": return "This device doesn't get push notifications yet.";
    case "off": return "Push notifications are off for this device.";
    case "denied": return "Notifications are blocked for TradeApp on this device. Allow them in this browser's site settings, then come back here.";
    default: return isApple()
      ? "On an iPhone or iPad, add TradeApp to your Home Screen first, then open it from there to turn on notifications."
      : "This browser can't receive push notifications. Use Chrome, Edge or Firefox, or TradeApp from your Home Screen.";
  }
}

/** From a tap on any Turn on. A failed subscribe or registration (offline, or the browser's push service refuses) is
 *  reported and the user is told; null then, and Turn on stays to try again (#1499). */
export async function turnOnPush(): Promise<WebPushState | null> {
  const next = await enableWebPush().catch(reportCaught<WebPushState | null>("turn on web push", null));
  if (!next) toast.error("Couldn't turn on notifications", undefined, "Please try again in a moment.");
  else if (next === "on") toast.success("Notifications are on for this device");
  return next;
}

/** `state` is null until it is known. */
export function useDevicePush() {
  const [state, setState] = useState<WebPushState | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (typeof document === "undefined") return; // a phone app
    let live = true;
    const read = () => { webPushState().then((s) => { if (live) setState(s); }); };
    read();
    // Back from the browser's site settings (or another tab): read again, so an unblock or a lost subscription shows.
    const onVisible = () => { if (document.visibilityState === "visible") read(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { live = false; document.removeEventListener("visibilitychange", onVisible); };
  }, []);

  const turnOn = async () => {
    setBusy(true);
    const next = await turnOnPush();
    setBusy(false);
    if (next) setState(next);
  };
  /** The same release as at sign-out: the browser drops its subscription, so nothing arrives even while offline. */
  const turnOff = async () => {
    setBusy(true);
    const kept = await keepWebPushOff();
    await releaseThisDevice();
    setBusy(false);
    setState("off");
    if (kept) toast.success("Notifications are off for this device");
    else toast.error("Notifications are off for now", undefined,
      "This browser couldn't save your choice, so they may come back when TradeApp next opens. To keep them off, block them in this browser's site settings.");
  };
  return { state, busy, turnOn, turnOff };
}
