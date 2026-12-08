/**
 * A car to cover (#621): dealers get the Car Feed car page for a covering dealer (redesign/give/CoverCar, prototype
 * `cover/<id>`); admins keep the classic vehicle page in cover mode.
 */
import React, { useEffect } from "react";
import { View, ActivityIndicator, StyleSheet } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";

import { useAuth } from "@/src/context/AuthContext";
import { CoverCar } from "@/src/redesign/give/CoverCar";
import { useThemeColors } from "@/src/theme/ThemeContext";

export default function CoverDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { user } = useAuth();
  if (user && user.role !== "admin" && id) return <CoverCar id={id} />; // one page across Previous / Next: the queue loads once
  return <AdminRedirect id={id} />;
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
      <ActivityIndicator color={colors.primary} />
    </View>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
});
