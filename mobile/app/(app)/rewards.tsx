import { useMemo } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Redirect } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import ScreenBackButton from "@/src/components/ScreenBackButton";
import { useAuth } from "@/src/context/AuthContext";
import { deferScreen } from "@/src/features/admin-shell/deferScreen";
import { RewardsRedesign } from "@/src/redesign/rewards/RewardsRedesign";
import { spacing, fonts } from "@/src/theme";
import { useThemeColors, type Palette } from "@/src/theme/ThemeContext";
import { useFeatures } from "@/src/utils/features";

// A static import here would put the panel in every web launch.
const AdminRewardsScreen = deferScreen(() => import("@/src/components/AdminRewardsScreen").then(module => module.default));

/** Dealers get the Car Feed Rewards (#2d; #622: the only dealer UI). An admin on a phone or narrow web gets the
 *  cockpit's Rewards: the voucher requests, which a balance page never showed them (#1499). */
export default function RewardsEntry() {
  const { rewards, loaded } = useFeatures(); // a module switched on later (#440): off, its address goes home
  const { user } = useAuth();
  if (!rewards) return loaded ? <Redirect href="/" /> : null;
  if (!user) return null; // still loading after a reload: decide once the account is known
  if (user.role === "dealer") return <RewardsRedesign />;
  return user.role === "admin" ? <AdminRewards /> : <Redirect href="/" />;
}

function AdminRewards() {
  const colors = useThemeColors();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  return (
    <SafeAreaView style={styles.container} edges={["top"]}>
      <View style={styles.header}>
        <ScreenBackButton />
        <Text style={styles.title}>Rewards</Text>
        <View style={{ width: 32 }} />
      </View>
      <AdminRewardsScreen />
    </SafeAreaView>
  );
}

const makeStyles = (colors: Palette) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: spacing.md,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderLight,
    backgroundColor: colors.paper,
  },
  title: {
    color: colors.text,
    fontSize: 18,
    fontWeight: "800",
    fontFamily: fonts.heading,
    letterSpacing: 0.3,
  },
});
