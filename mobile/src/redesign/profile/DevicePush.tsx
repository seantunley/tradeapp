/**
 * "This device" at the top of the dealer's Notifications card (#1386): whether this browser or Home Screen app gets
 * push, with Turn on. The Push switches below only choose which alerts a dealer wants; this registers the device.
 * Before #1386 the only way in was the "Get notified on this device" banner, hidden while the install banner shows
 * and for 30 days after "Not now". Web only: the phone apps ask at sign-in.
 */
import React, { useEffect, useState } from "react";
import { Text, View } from "react-native";

import { toast } from "@/src/components/feedback/toast";
import { enableWebPush, webPushState, type WebPushState } from "@/src/pwa/webPush";
import { reportCaught } from "@/src/utils/reportError";
import { TYPE } from "../fonts";
import { C } from "../tokens";
import { Btn } from "../ui";

const isApple = () => typeof navigator !== "undefined" && /iPhone|iPad|iPod/.test(navigator.userAgent || "");

function line(state: WebPushState): string {
  switch (state) {
    case "on": return "Push notifications are on for this device.";
    case "default": return "This device doesn't get push notifications yet.";
    case "denied": return "Notifications are blocked for TradeAPP on this device. Allow them in this browser's site settings, then come back here.";
    default: return isApple()
      ? "On an iPhone or iPad, add TradeAPP to your Home Screen first, then open it from there to turn on notifications."
      : "This browser can't receive push notifications. Use Chrome, Edge or Firefox, or TradeAPP from your Home Screen.";
  }
}

export function DevicePush() {
  const [state, setState] = useState<WebPushState | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    const read = () => { webPushState().then((s) => { if (live) setState(s); }); };
    read();
    // Back from the browser's site settings (or another tab): read again, so an unblock or a lost subscription shows.
    const onVisible = () => { if (document.visibilityState === "visible") read(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { live = false; document.removeEventListener("visibilitychange", onVisible); };
  }, []);
  if (!state || state === "off-on-server") return null;

  const turnOn = async () => {
    setBusy(true);
    // A failed subscribe or registration leaves Turn on to try again; it is reported, and the dealer is told.
    const next = await enableWebPush().catch(reportCaught<WebPushState | null>("turn on web push", null));
    setBusy(false);
    if (!next) {
      toast.error("Couldn't turn on notifications", undefined, "Please try again in a moment.");
      return;
    }
    setState(next);
    if (next === "on") toast.success("Notifications are on for this device");
  };

  return (
    <View testID="device-push" style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 10, paddingVertical: 10,
      marginBottom: 6, borderBottomWidth: 1, borderBottomColor: C.mist }}>
      <View style={{ flex: 1, minWidth: 200, gap: 2 }}>
        <Text style={[TYPE.textMd, { color: C.white }]}>This device</Text>
        <Text testID="device-push-state" role={state === "denied" ? "alert" : undefined}
          style={[TYPE.textSm, { color: state === "on" ? C.green : C.sand }]}>{line(state)}</Text>
      </View>
      {state === "default" ? <Btn small kind="primary" label={busy ? "Turning on…" : "Turn on"} onPress={turnOn} disabled={busy}
        testID="device-push-on" accessibilityLabel="Turn on push notifications for this device" /> : null}
    </View>
  );
}
