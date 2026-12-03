/** Pieces shared by the signed-out pages (sign in #1a/#1c, request access #1b, Why TradeApp #3d). */
import React from "react";
import { Platform, Text, useWindowDimensions, View } from "react-native";

import { Wordmark } from "@/src/components/brand/Wordmark";
import { body, useRedesignAssets } from "../fonts";
import { COLUMN, useTokens } from "../tokens";

/** Wide web layout, as the dealer pages decide it. */
export function useWide() {
  const { width } = useWindowDimensions();
  return Platform.OS === "web" && width >= COLUMN.wideFrom;
}

/** Signed-out pages load the design's fonts themselves (the dealer layout isn't mounted); blank until they're in. */
export function FontGate({ children }: { children: React.ReactNode }) {
  const t = useTokens();
  const ready = useRedesignAssets(true);
  return ready ? <>{children}</> : <View style={{ flex: 1, backgroundColor: t.bg }} />;
}

export function BrandMark({ height }: { height: number }) {
  const t = useTokens();
  return <Wordmark height={height} tone={t.mode === "dark" ? "onDark" : "onLight"} />;
}

/** A labelled text field (`.field`): 12/18.6 label at 70%, 5 below. */
export function Labelled({ label, children }: { label: string; children: React.ReactNode }) {
  const t = useTokens();
  return (
    <View style={{ gap: 5, flex: 1, minWidth: 0 }}>
      <Text style={[body(400), { fontSize: 12, lineHeight: 18.6, color: t.text70 }]}>{label}</Text>
      {children}
    </View>
  );
}

/** An underlined link; `accent` underlines in the accent with a 4px offset, as "Request dealer access". */
export function TextLink({ label, onPress, accent, size = 14, testID }: { label: string; onPress: () => void; accent?: boolean; size?: number; testID?: string }) {
  const t = useTokens();
  return (
    <Text onPress={onPress} testID={testID} accessibilityRole="link"
      style={[body(400), { fontSize: size, lineHeight: size * 1.55, color: t.text, textDecorationLine: "underline" },
        accent ? ({ textDecorationColor: t.accent, textUnderlineOffset: 4 } as any) : null]}>
      {label}
    </Text>
  );
}
