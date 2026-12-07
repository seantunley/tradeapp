/** Pieces shared by the signed-out pages (sign in, request access, Why TradeApp). */
import React from "react";
import { View } from "react-native";

import { Wordmark } from "@/src/components/brand/Wordmark";
import { useRedesignAssets } from "../fonts";
import { useToastPill } from "@/src/components/feedback/ToastHost";
import { C, useDesk } from "../tokens";

export { Labelled, TextLink } from "../ui";

/** Wide web layout, as the dealer pages decide it (960 and up). */
export const useWide = useDesk;

/** Signed-out pages load the design's fonts themselves (the dealer layout isn't mounted); blank until they're in. */
export function FontGate({ children }: { children: React.ReactNode }) {
  const ready = useRedesignAssets(true);
  useToastPill(true);
  return ready ? <>{children}</> : <View style={{ flex: 1, backgroundColor: C.void }} />;
}

export function BrandMark({ height }: { height: number }) {
  return <Wordmark height={height} tone="onDark" />;
}
