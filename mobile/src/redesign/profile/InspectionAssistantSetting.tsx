import React, { useEffect, useState } from "react";
import { Platform, Text, View } from "react-native";
import { readAppConfig } from "@/src/utils/appConfig";
import { useInspectionMode } from "@/src/features/submit/inspectionModePreference";
import { InspectionModeOptions } from "../submit/InspectionModeOptions";
import { TYPE } from "../fonts";
import { C } from "../tokens";
import { phone as p } from "../Phone";

/** This is the phone-browser preference; keep unavailable/native/production profile layouts unchanged. */
export function InspectionAssistantSetting({ userId }: { userId: string }) {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    if (Platform.OS !== "web") return;
    let current = true;
    void readAppConfig().then(config => { if (current) setEnabled(config.features?.guided_inspection === true); },
      () => { if (current) setEnabled(false); });
    return () => { current = false; };
  }, []);
  return enabled ? <Preference userId={userId} /> : null;
}
function Preference({ userId }: { userId: string }) {
  const preference = useInspectionMode(userId);
  return <View style={[p.edge, { gap: 9, paddingBottom: 12 }]} testID="profile-inspection-assistant">
    <Text style={p.label}>Ava · Automotive Valuation Assistant</Text>
    <Text style={[TYPE.textXs, { color: C.sand }]}>Remember your preferred assistant on this device. Switch again before the next voice session.</Text>
    <InspectionModeOptions mode={preference.mode} onChange={preference.select} disabled={!preference.ready}
      saving={preference.saving} saveError={preference.saveError} testID="profile-inspection-mode" />
  </View>;
}
