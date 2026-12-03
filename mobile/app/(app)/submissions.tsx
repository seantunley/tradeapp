import { TRADE_FLOW_REDESIGN } from "@/src/features/flags";
import { SubmissionsBoard } from "@/src/features/board/SubmissionsBoard";
import { useAuth } from "@/src/context/AuthContext";
import { manualMonitoring } from "@/src/features/operations/economy";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, FlatList, RefreshControl, ActivityIndicator, Image, Platform, ScrollView } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { spacing } from "@/src/theme";
import { apiFetch } from "@/src/api";
import BrandLogo from "@/src/components/BrandLogo";
import { getMakeIcon } from "@/src/utils/makeIcons";
import { DONE_DEAL_GREEN, resolveSubMmCode, type DealBucket, computeDealBucket, fmtKm, fmtMoneyZar } from "@/src/features/submissions/model";
import { v2Styles } from "@/src/features/submissions/styles";
import { webDeskStyles } from "@/src/features/submissions/webDeskStyles";
import { TextInputProxy, WebQuickKV } from "@/src/features/submissions/WebBits";
import { useDashboardScreen } from "@/src/features/submissions/useDashboardScreen";
import type { TableSortKey, WebDeskSortKey, WebDeskTab } from "@/src/features/submissions/deskTypes";
import { SubmissionsListView } from "@/src/features/submissions/sections/SubmissionsListView";
import { SubmissionsWebTable } from "@/src/features/submissions/sections/SubmissionsWebTable";
import { SubmissionsWebHeader } from "@/src/features/submissions/sections/SubmissionsWebHeader";
import { SubmissionsNativeHeader } from "@/src/features/submissions/sections/SubmissionsNativeHeader";
import { DeskSubmissionRows } from "@/src/features/submissions/sections/DeskSubmissionRows";
import { DeskColumnHeaders } from "@/src/features/submissions/sections/DeskColumnHeaders";
import { DeskFilters } from "@/src/features/submissions/sections/DeskFilters";
import { SubmissionsDesk } from "@/src/features/submissions/sections/SubmissionsDesk";

function DashboardScreen() {
  const view = useDashboardScreen();
  const {
    width,
    isAdmin,
    router,
    loading,
    bucket,
    styles,
    colors,
    visibleItems,
    isWebDesktopTable,
  } = view;
  // ─── Rev C — Dealer desktop web early return ─────────────────────
  // Entire new layout for dealers on wide web. Admin desktop still
  // falls through to the existing table below. Native + narrow web
  // never evaluate this branch (gate by width + Platform).
  if (Platform.OS === "web" && width >= 1024 && !isAdmin) {
    return (
      <SubmissionsDesk view={view} />
    );
  }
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

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={colors.primary} />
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
        <>
          {isWebDesktopTable ? (
            // Change 20d — Desktop web (≥1024px) sortable table view.
            // Reuses `visibleItems` + the exact router.push target each
            // row card already navigates to. All formatting routes
            // through the safe `fmtKm` / `fmtMoneyZar` helpers above.
            <SubmissionsWebTable view={view} />
          ) : (
          <SubmissionsListView view={view} />
          )}
        </>
      )}
    </SafeAreaView>
  );
}


/** Trade-flow redesign (#193): dealers get the pipeline board behind its flag; admins keep this list. */
export default function Submissions() {
  const { user } = useAuth();
  return TRADE_FLOW_REDESIGN && user?.role !== "admin" ? <SubmissionsBoard /> : <DashboardScreen />;
}
