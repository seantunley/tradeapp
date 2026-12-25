/** The two ways to the page that completes a car loaded "Vehicle unseen" (CompleteVehicle, #1533). Apart from that page,
 *  so a car's own page doesn't load Submit's steps. */
import React from "react";
import { Text, View } from "react-native";
import { useRouter } from "expo-router";

import { dialog } from "@/src/components/feedback/dialog";
import { TYPE } from "../fonts";
import { C } from "../tokens";
import { Btn } from "../ui";

type Router = Pick<ReturnType<typeof useRouter>, "push">;
const open = (id: string, router: Router) => router.push(`/vehicle/complete/${encodeURIComponent(id)}` as never);

/** Asked once, when a car loaded unseen is marked Deal done. Skip leaves the car as it is. */
export async function offerCompletion(id: string, router: Router) {
  if (await dialog.confirm({
    title: "Add the condition and recon?",
    message: "This vehicle was loaded unseen. If you have seen it now, you can add its recon, service history and condition. "
      + "The valuation and the deal stay as they are. Any dealers who covered it will be told.",
    confirmLabel: "Add details", cancelLabel: "Skip",
  })) open(id, router);
}

/** In Condition & recon, for a dealership that skipped it. */
export function CompleteVehicleButton({ id }: { id: string }) {
  const router = useRouter();
  return (
    <View style={{ gap: 8, alignItems: "flex-start", paddingBottom: 6 }}>
      <Text style={[TYPE.textSm, { color: C.sand }]}>This vehicle was loaded unseen. Once you have seen it, add its recon, service history and condition. Any dealers who covered it will be told.</Text>
      <Btn small label="Add condition and recon" onPress={() => open(id, router)} testID="complete-vehicle" style={{ minHeight: 44 }} />
    </View>
  );
}
