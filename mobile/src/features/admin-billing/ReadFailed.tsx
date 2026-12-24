/** Says that a billing read failed, with a way to try again (#1499). Over figures that are still on screen by default: they
 *  are from the last read that worked, so they may be out of date. */
import React from "react";
import { Text, View } from "react-native";
import { Button, useAdminUi } from "@/src/features/admin-shell/ui";
import type { BillingRead } from "./api";

export function ReadFailed({ read, text, testID = "billing-read-failed" }: {
  read: Pick<BillingRead<unknown>, "data" | "error" | "reload">; text?: string; testID?: string;
}) {
  const { c } = useAdminUi();
  if (!read.error || !(text || read.data)) return null;
  return (
    <View testID={testID} role="alert" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10, padding: 12 }}>
      <Text style={{ flexShrink: 1, color: c.danger, fontSize: 13 }}>
        {text ?? `Couldn't read this again (${read.error.message}). It may be out of date.`}
      </Text>
      <Button size="small" label="Try again" testID={`${testID}-retry`} onPress={() => { void read.reload(); }} />
    </View>
  );
}
