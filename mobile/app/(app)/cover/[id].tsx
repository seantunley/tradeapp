/**
 * A car to cover (#621): dealers get the Car Feed car page for a covering dealer (redesign/give/CoverCar, prototype
 * `cover/<id>`); admins keep the classic vehicle page in cover mode.
 *
 * Every opening of a car is its own page (review of #626): a new car, the same car again (A → B → A), another user or
 * acting dealership remounts CoverCar, so no sheet, report, cover form or late answer carries over from an earlier
 * opening. Previous / Next's queue lives here, so it still loads once per user and dealership, not per car.
 */
import React, { useEffect } from "react";
import { View, StyleSheet } from "react-native";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { useLocalSearchParams, useRouter } from "expo-router";

import { useAuth } from "@/src/context/AuthContext";
import { GivingSide } from "@/src/redesign/GivingSide";
import { CoverCar, useQueue } from "@/src/redesign/give/CoverCar";
import { useScopeKey } from "@/src/redesign/useScopeKey";
import { useThemeColors } from "@/src/theme/ThemeContext";

export default function CoverDetail() {
  const { id, tab, from } = useLocalSearchParams<{ id: string; tab?: string; from?: string }>();
  const { user } = useAuth();
  if (!user || !id) return null; // a cold link waits for the account: nothing is read or redirected before it
  if (user.role !== "admin") return <GivingSide><CoverOpening id={id} reportsTab={tab === "reports"} fromDesk={from === "trading-desk"} /></GivingSide>;
  return <AdminRedirect id={id} />;
}

function CoverOpening({ id, reportsTab, fromDesk }: { id: string; reportsTab: boolean; fromDesk: boolean }) {
  const scope = useScopeKey();
  const queue = useQueue(scope);
  const opening = `${scope}|${id}`; // a change remounts the page; so does A after B (B's page replaced A's)
  const ids = queue.ids.filter(car => car === id || !queue.declined.includes(car));
  return <CoverCar key={`${opening}|${reportsTab}`} id={id} opening={opening} queue={ids} saved={queue.saved} onDecline={() => queue.decline(id)} openReportsOnLoad={reportsTab} fromDesk={fromDesk} />;
}

function AdminRedirect({ id }: { id?: string }) {
  const router = useRouter();
  const colors = useThemeColors();
  useEffect(() => {
    if (!id) return;
    router.replace({ pathname: "/vehicle/[id]", params: { id, cover: "1" } });
  }, [id, router]);
  return (
    <View style={[styles.center, { backgroundColor: colors.bg }]}>
      <TradeAppLoading color={colors.primary} />
    </View>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
});
