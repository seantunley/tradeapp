/** Covers received and accept (redesign #211, screen 04). Dealers always get it (#621); admins the vehicle screen. */
import React from "react";
import { Platform, Text, useWindowDimensions, View } from "react-native";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { Redirect, useLocalSearchParams } from "expo-router";

import { CoversDesktop } from "@/src/redesign/covers/CoversDesktop";
import { CoversMobile } from "@/src/redesign/covers/CoversMobile";
import { useCoversScreen } from "@/src/redesign/covers/useCoversScreen";
import { useAuth } from "@/src/context/AuthContext";
import { COLUMN, useTokens } from "@/src/redesign/tokens";

export default function CoversReceived() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { user } = useAuth();
  if (user?.role === "admin") return <Redirect href={`/vehicle/${id}` as never} />;
  return <Screen id={id} />;
}

function Screen({ id }: { id: string }) {
  const x = useCoversScreen(id);
  const t = useTokens();
  const { width } = useWindowDimensions();
  if (!x.sub) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: t.bg }}>
        {x.error ? <Text style={{ color: t.text }}>{x.error}</Text> : <TradeAppLoading color={t.text} />}
      </View>
    );
  }
  return Platform.OS === "web" && width >= COLUMN.wideFrom ? <CoversDesktop x={x} /> : <CoversMobile x={x} />;
}
