import { SubmissionsRedesign } from "@/src/redesign/submissions/SubmissionsRedesign";
import { manualMonitoring } from "@/src/features/operations/economy";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, Platform } from "react-native";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import BrandLogo from "@/src/components/BrandLogo";
import { LoadFailed } from "@/src/components/admin/LoadFailed";
import { spacing } from "@/src/theme";
import { useAuth } from "@/src/context/AuthContext";
import { useDashboardScreen } from "@/src/features/submissions/useDashboardScreen";
import { SubmissionsListView } from "@/src/features/submissions/sections/SubmissionsListView";
import { SubmissionsWebHeader } from "@/src/features/submissions/sections/SubmissionsWebHeader";
import { SubmissionsNativeHeader } from "@/src/features/submissions/sections/SubmissionsNativeHeader";

/** Dealers get the Car Feed board (#622: the only dealer UI); admins on a phone or narrow web keep their list. */
export default function SubmissionsScreen() {
  const { user } = useAuth();
  return user?.role === "dealer" ? <SubmissionsRedesign /> : <DashboardScreen />;
}

/** The admin submissions list (native and narrow web; the wide web admin has its own cockpit). */
function DashboardScreen() {
  const view = useDashboardScreen();
  const {
    isAdmin,
    router,
    loading,
    bucket,
    styles,
    colors,
    visibleItems,
  } = view;
  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      {/* Slim brand strip so the logo is always visible above the header. */}
      <View style={styles.brandStrip}>
        <BrandLogo size="sm" linkToHome />
      </View>
      {Platform.OS !== "web" ? (
        <SubmissionsNativeHeader view={view} />
      ) : null}
      {Platform.OS === "web" ? (
        <SubmissionsWebHeader view={view} />
      ) : null}

      {manualMonitoring() ? (
        <View testID="economy-manual-refresh" style={{ padding: 10, backgroundColor: "#FFF3CD", borderRadius: 6, marginVertical: 6 }}>
          <Text style={{ color: "#664D03", fontSize: 12 }}>Development economy mode: automatic refresh is off.</Text>
          <TouchableOpacity accessibilityRole="button" onPress={view.onRefresh} style={{ alignSelf: "flex-start", paddingVertical: 6 }}>
            <Text style={{ color: "#664D03", fontWeight: "700" }}>Refresh now</Text>
          </TouchableOpacity>
        </View>
      ) : null}

      {view.failed && !loading && view.items.length > 0 ? (
        <View style={{ paddingHorizontal: spacing.md, paddingTop: spacing.sm }}>
          <LoadFailed stale testID="submissions-stale" what="the submissions" onRetry={() => { void view.load(); }} />
        </View>
      ) : null}

      {loading ? (
        <View style={styles.center}>
          <TradeAppLoading color={colors.primary} />
        </View>
      ) : view.failed && view.items.length === 0 ? (
        <View style={{ padding: spacing.md }}>
          <LoadFailed testID="submissions-failed" what="the submissions" onRetry={() => { void view.load(); }} />
        </View>
      ) : visibleItems.length === 0 ? (
        <View style={styles.center}>
          <Ionicons name="car-outline" size={64} color={colors.textDisabled} />
          <Text style={styles.emptyTitle}>
            {isAdmin
              ? bucket === "incoming"
                ? "No incoming submissions"
                : "Nothing priced in the last 30 days"
              : "No submissions yet"}
          </Text>
          <Text style={styles.emptyText}>
            {isAdmin
              ? bucket === "incoming"
                ? "New dealer submissions will appear here"
                : "Priced vehicles appear here for 30 days then move to Archive on desktop"
              : "Submit your first vehicle for pricing"}
          </Text>
          {!isAdmin ? (
            <TouchableOpacity
              testID="empty-new-submission-button"
              style={styles.emptyBtn}
              onPress={() => router.push("/(app)/submit" as any)}
            >
              <Text style={styles.emptyBtnText}>Submit Vehicle</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      ) : (
        <SubmissionsListView view={view} />
      )}
    </SafeAreaView>
  );
}
