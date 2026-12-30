/**
 * "This device" at the top of the dealer's Notifications card (#1386): whether this browser or Home Screen app gets
 * push, with Turn on or Turn off (#1613). The Push switches below only choose which alerts a dealer wants; this registers the device.
 * Before #1386 the only way in was the "Get notified on this device" banner, hidden while the install banner shows
 * and for 30 days after "Not now". Web only: the phone apps ask at sign-in.
 */
import React from "react";
import { Text, View } from "react-native";

import { deviceLine, useDevicePush } from "@/src/pwa/useDevicePush";
import { TYPE } from "../fonts";
import { C } from "../tokens";
import { Btn } from "../ui";

export function DevicePush() {
  const { state, busy, turnOn, turnOff } = useDevicePush();
  if (!state || state === "off-on-server") return null;

  return (
    <View testID="device-push" style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 10, paddingVertical: 10,
      marginBottom: 6, borderBottomWidth: 1, borderBottomColor: C.mist }}>
      <View style={{ flex: 1, minWidth: 200, gap: 2 }}>
        <Text style={[TYPE.textMd, { color: C.white }]}>This device</Text>
        <Text testID="device-push-state" role={state === "denied" ? "alert" : undefined}
          style={[TYPE.textSm, { color: state === "on" ? C.green : C.sand }]}>{deviceLine(state)}</Text>
      </View>
      {state === "on" ? <Btn small label={busy ? "Turning off…" : "Turn off"} onPress={turnOff} disabled={busy}
        testID="device-push-off" accessibilityLabel="Turn off push notifications for this device" /> : null}
      {state === "default" || state === "off" ? <Btn small kind="primary" label={busy ? "Turning on…" : "Turn on"} onPress={turnOn} disabled={busy}
        testID="device-push-on" accessibilityLabel="Turn on push notifications for this device" /> : null}
    </View>
  );
}
