/** Pieces shared by the signed-out pages (sign in #1a/#1c, request access #1b, Why TradeApp #3d). */
import React, { cloneElement, isValidElement, useEffect, useState } from "react";
import { Platform, Text, useWindowDimensions, View } from "react-native";

import { Wordmark } from "@/src/components/brand/Wordmark";
import { body, useRedesignAssets } from "../fonts";
import { COLUMN, useTokens } from "../tokens";

/** Wide web layout, as the dealer pages decide it. */
export function useWide() {
  const { width } = useWindowDimensions();
  return Platform.OS === "web" && width >= COLUMN.wideFrom;
}

/**
 * Signed-out pages load the design's fonts themselves (the dealer layout isn't mounted). Until they're in, the wordmark
 * (drawn, so it needs no font) rather than a blank screen; after 3 seconds the page shows in the system font and
 * switches to Barlow when it arrives (#394). Scrollbars stay visible on these pages (#400).
 */
export function FontGate({ children }: { children: React.ReactNode }) {
  const t = useTokens();
  const ready = useRedesignAssets(false);
  const [late, setLate] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setLate(true), 3000);
    return () => clearTimeout(id);
  }, []);
  if (ready || late) return <>{children}</>;
  return (
    <View style={{ flex: 1, backgroundColor: t.bg, alignItems: "center", justifyContent: "center" }} testID="font-gate">
      <BrandMark height={32} />
    </View>
  );
}

export function BrandMark({ height }: { height: number }) {
  const t = useTokens();
  return <Wordmark height={height} tone={t.mode === "dark" ? "onDark" : "onLight"} />;
}

/**
 * A labelled text field (`.field`): 12/18.6 label at 70%, 5 below. The label is also the field's accessible name, so
 * screen readers announce it (#392); a field's own `accessibilityLabel` wins.
 */
export function Labelled({ label, children }: { label: string; children: React.ReactNode }) {
  const t = useTokens();
  const field = isValidElement<{ accessibilityLabel?: string }>(children)
    ? cloneElement(children, { accessibilityLabel: children.props.accessibilityLabel ?? label })
    : children;
  return (
    <View style={{ gap: 5, minWidth: 0 }}>
      <Text style={[body(400), { fontSize: 12, lineHeight: 18.6, color: t.text70 }]}>{label}</Text>
      {field}
    </View>
  );
}

/**
 * An underlined link; `accent` underlines in the accent with a 4px offset, as "Request dealer access"; `plain` drops the
 * underline (phone "Forgot password?"). Padding makes the tap area 44 high and a matching negative margin keeps the
 * layout as drawn (#397).
 */
export function TextLink({ label, onPress, accent, plain, size = 14, testID }: {
  label: string; onPress: () => void; accent?: boolean; plain?: boolean; size?: number; testID?: string;
}) {
  const t = useTokens();
  const lineHeight = size * 1.55;
  const pad = Math.max(0, (44 - lineHeight) / 2);
  return (
    <Text onPress={onPress} testID={testID} accessibilityRole="link"
      style={[body(400), { fontSize: size, lineHeight, color: t.text, paddingVertical: pad, marginVertical: -pad },
        plain ? null : { textDecorationLine: "underline" },
        accent ? ({ textDecorationColor: t.accent, textUnderlineOffset: 4 } as any) : null]}>
      {label}
    </Text>
  );
}
