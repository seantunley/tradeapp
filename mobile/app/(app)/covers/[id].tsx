/** Covers received and accept (redesign #211, screen 04). Dealers always get it (#621); admins the vehicle screen. */
import React from "react";
import { Platform, Text, useWindowDimensions, View } from "react-native";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { Redirect, useLocalSearchParams, useRouter } from "expo-router";

import { CoversDesktop } from "@/src/redesign/covers/CoversDesktop";
import { OutcomeSheets } from "@/src/redesign/vehicle/parts";
import { titleOf } from "@/src/redesign/vehicle/model";
import { CoversMobile } from "@/src/redesign/covers/CoversMobile";
import { useCoversScreen } from "@/src/redesign/covers/useCoversScreen";
import { useAuth } from "@/src/context/AuthContext";
import { useScopeKey } from "@/src/redesign/useScopeKey";
import { COLUMN, useTokens } from "@/src/redesign/tokens";
import { Btn } from "@/src/redesign/ui";
import { useVehicleSupport } from "@/src/redesign/dealerDialogContext";
import { useDeskBack } from "@/src/redesign/trading-desk/useDeskBack";

export default function CoversReceived() {
  const { id, from, focus } = useLocalSearchParams<{ id: string; from?: string; focus?: string }>();
  const { user } = useAuth();
  const scope = useScopeKey();
  if (!user || !id) return null;
  if (user?.role === "admin") return <Redirect href={`/vehicle/${id}` as never} />;
  return <Screen key={`${scope}|${id}|${focus ?? ""}`} id={id} fromDesk={from === "trading-desk"} focus={focus} />;
}

function Screen({ id, fromDesk, focus }: { id: string; fromDesk: boolean; focus?: string }) {
  const x = useCoversScreen(id, focus);
  useVehicleSupport(x.sub?.reference, "Covers received");
  const router = useRouter();
  const backToDesk = useDeskBack(fromDesk);
  const goBack = fromDesk ? backToDesk : () => router.replace("/submissions");
  const t = useTokens();
  const { width } = useWindowDimensions();
  if (!x.sub) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: t.bg, gap: 12, padding: 20 }}>
        {x.error ? <>
          <Text role="alert" style={{ color: t.text, textAlign: "center" }}>{x.error}</Text>
          {x.unavailable ? null : <Btn kind="primary" label="Retry" onPress={x.reload} testID="covers-retry" />}
          <Btn label={fromDesk ? "Back to Trading desk" : "Back to My Valuations"} onPress={goBack} />
        </> : <TradeAppLoading color={t.text} accessibilityLabel="Loading the vehicle and its covers" />}
      </View>
    );
  }
  const deskBack = fromDesk ? backToDesk : undefined;
  return <>
    {Platform.OS === "web" && width >= COLUMN.wideFrom ? <CoversDesktop x={x} deskBack={deskBack} /> : <CoversMobile x={x} deskBack={deskBack} />}
    {x.sheet.which === "nodeal" && <OutcomeSheets x={{ outcome: x.outcome, title: titleOf(x.sub), sub: x.sub }} which="nodeal" onClose={x.sheet.close} />}
  </>;
}
