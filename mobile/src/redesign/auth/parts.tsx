/** Pieces shared by the signed-out pages (sign in, request access, Why TradeApp). */
import React, { useEffect, useState } from "react";
import { View } from "react-native";

import { Wordmark } from "@/src/components/brand/Wordmark";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { useRedesignAssets } from "../fonts";
import { useToastPill } from "@/src/components/feedback/ToastHost";
import { C, useDesk } from "../tokens";

export { Labelled, TextLink } from "../ui";

/** Wide web layout, as the dealer pages decide it (960 and up). */
export const useWide = useDesk;

/**
 * Signed-out pages load the design's fonts themselves (the dealer layout isn't mounted). Until they're in, the loading mark
 * (drawn, so it needs no font) rather than a blank screen; after 3 seconds the page shows in the system font and
 * switches to the design's fonts when they arrive (#394).
 */
export function FontGate({ children }: { children: React.ReactNode }) {
  const ready = useRedesignAssets(true);
  useToastPill(true);
  const [late, setLate] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setLate(true), 3000);
    return () => clearTimeout(id);
  }, []);
  if (ready || late) return <>{children}</>;
  return (
    <View style={{ flex: 1, backgroundColor: C.void, alignItems: "center", justifyContent: "center" }} testID="font-gate">
      <TradeAppLoading size="large" />
    </View>
  );
}

export function BrandMark({ height }: { height: number }) {
  return <Wordmark height={height} tone="onDark" />;
}
