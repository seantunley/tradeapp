import React, { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import { crossChecks } from "@/src/features/ava/checks";
import { useAvaFeatures } from "@/src/features/ava/settings";
import { C } from "../tokens";
import { TYPE } from "../fonts";
import { Btn } from "../ui";

type Destination = 3 | 4 | 5;
const labels = { 3: "Recon", 4: "Service", 5: "Condition" };

export function AvaChecks({ vm, step, edit }: { vm: SubmitVehicleVM; step: number; edit: (step: Destination) => void }) {
  const { cross_checks } = useAvaFeatures();
  const [open, toggle] = useState(false);
  const items = cross_checks ? crossChecks(vm, step !== 3) : [];
  if (!items.length) return null;
  const title = items.length === 1 ? "1 item to check" : items.length + " items to check";
  return <View style={{ marginVertical: 10, paddingHorizontal: 12, borderColor: C.mist, borderWidth: 1, borderRadius: 12 }}>
    <Pressable testID="ava-checks" accessibilityRole="button" accessibilityState={{ expanded: open }}
      onPress={() => toggle(!open)} style={{ flexDirection: "row", alignItems: "center", minHeight: 48 }}>
      <Text style={[TYPE.textMd, { color: C.paper, flex: 1 }]}>Ava · {title}</Text>
      <Text style={[TYPE.textSm, { color: C.sand }]}>{open ? "Hide" : "Show"}</Text>
    </Pressable>
    {open ? <View style={{ paddingBottom: 12, gap: 10 }}>
      {items.map(item => <Text key={item.message} style={[TYPE.textMd, { color: C.paper }]}>{item.message}</Text>)}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {[...new Set(items.map(item => item.step))].filter(n => n !== step).map(n =>
          <Btn key={n} small label={"Edit " + labels[n]} onPress={() => edit(n)} style={{ minHeight: 44 }} />)}
      </View>
    </View> : null}
  </View>;
}
