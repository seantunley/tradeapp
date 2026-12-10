import React from "react";
import { StyleSheet } from "react-native";

import { Btn } from "./ui";

export function TrustReportButton({ onPress, testID, pending = false, block = false }: {
  onPress: () => void; testID: string; pending?: boolean; block?: boolean;
}) {
  return (
    <Btn small={!block} block={block} kind="primary" icon="download" accessibilityLabel="Trust Report (PDF)"
      label={pending ? "Preparing…" : "Trust Report (PDF)"} onPress={onPress} disabled={pending}
      testID={testID} style={block ? undefined : s.button} />
  );
}

const s = StyleSheet.create({
  button: { flexShrink: 0, borderRadius: 7, minHeight: 34 },
});
