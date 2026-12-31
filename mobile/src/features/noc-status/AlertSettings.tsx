import React, { useState } from "react";
import { Switch, View } from "react-native";
import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { AdminText as Text } from "@/src/features/admin-shell/AdminText";
import { Button } from "@/src/features/admin-shell/ui";
import { deviceLine, useDevicePush } from "@/src/pwa/useDevicePush";
import { usePrefs } from "@/src/redesign/profile/usePrefs";
import { useCockpitColors } from "@/src/theme/cockpit";
import { reportCaught } from "@/src/utils/reportError";

const KEY = "noc_alerts"; // backend routes/account.NOTIFICATION_PREF_KEYS

/** Who gets told what: this device, the two switches, and a test to the signed-in administrator only. */
/** `bare`: inside a pop-up that already has the title. */
export function AlertSettings({ bare }: { bare?: boolean }) {
  const c = useCockpitColors();
  const { state, busy, turnOn } = useDevicePush();
  const prefs = usePrefs();
  const [testing, setTesting] = useState(false);
  const body = { color: c.text, fontSize: 15, lineHeight: 21 } as const;
  const muted = { color: c.textSecondary, fontSize: 14, lineHeight: 20 } as const;
  const row = { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 48, borderTopWidth: 1, borderTopColor: c.border, paddingVertical: 8 } as const;

  const test = async () => {
    setTesting(true);
    try {
      const r = await apiFetch("/api/operations/panels/test-alert", { method: "POST" });
      if (!r.delivered && !r.email) {
        toast.info("Nothing was sent", "Turn on push for a device, or switch email on.");
        return;
      }
      const push = r.delivered ? `Push sent to ${r.delivered === 1 ? "1 device" : r.delivered + " devices"}.`
        : r.devices ? "Push didn't reach a device." : "No device gets your push yet.";
      toast.info("Test sent", push + (r.email ? " The email is on its way." : " No email: it's switched off."));
    } catch (e: any) {
      if (e?.status === 429) toast.info("Just sent", "Wait a minute before sending another test.");
      else {
        reportCaught("send a test NOC alert")(e);
        toast.error("Couldn't send the test", undefined, "Please try again in a moment.");
      }
    } finally {
      setTesting(false);
    }
  };

  const line = (id: string, title: string, note: string) => (
    <View style={row}>
      <View style={{ flex: 1 }}>
        <Text style={[body, { fontWeight: "600" }]}>{title}</Text>
        <Text style={muted}>{note}</Text>
      </View>
      <Switch testID={"noc-alert-" + id.split(":")[0]} accessibilityLabel={title} value={!!prefs.shown[id]} disabled={!(id in prefs.shown)}
        trackColor={{ true: c.primary, false: c.borderLight }} onValueChange={() => prefs.flip(id)} />
    </View>
  );

  return (
    <View testID="noc-alerts" style={{ gap: 12 }}>
      <View style={{ gap: 4 }}>
        {bare ? null : <Text accessibilityRole="header" style={{ color: c.text, fontSize: 18, lineHeight: 24, fontWeight: "700" }}>Alerts</Text>}
        <Text style={muted}>You get a message when a panel turns red, and another when it clears.</Text>
      </View>
      {prefs.loadError ? (
        <View style={row}>
          <Text accessibilityRole="alert" style={[body, { flex: 1 }]}>Couldn&apos;t load your alert settings.</Text>
          <Button label="Try again" onPress={prefs.retry} />
        </View>
      ) : (
        <View>
          {state ? (
            <View style={row}>
              <View style={{ flex: 1 }}>
                <Text style={[body, { fontWeight: "600" }]}>This device</Text>
                <Text testID="noc-device-state" style={[muted, state === "on" && { color: c.ok }]}>
                  {state === "off-on-server" ? "Browser push isn't set up on this server yet." : deviceLine(state)}
                </Text>
              </View>
              {state === "default" || state === "off" ? <Button testID="noc-device-on" variant="primary" label="Turn on" loading={busy} onPress={turnOn}
                accessibilityLabel="Turn on push notifications for this device" /> : null}
            </View>
          ) : null}
          {line("main:" + KEY, "Push", "To every device where you turned it on.")}
          {line("email:" + KEY, "Email", "Security findings already have their own email, so that panel sends none here.")}
          {prefs.saveErrors[KEY] ? <Text accessibilityRole="alert" style={[muted, { color: c.danger }]}>Couldn&apos;t save that. Please try again.</Text> : null}
        </View>
      )}
      <View style={{ flexDirection: "row" }}>
        <Button testID="noc-alert-test" label="Send me a test" loading={testing} onPress={() => void test()} />
      </View>
    </View>
  );
}
