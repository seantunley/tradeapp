import { manualMonitoring } from "@/src/features/operations/economy";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, ActivityIndicator, ScrollView } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { webDeskStyles } from "@/src/features/submissions/webDeskStyles";
import type { WebDeskTab } from "@/src/features/submissions/deskTypes";
import { DeskSubmissionRows } from "@/src/features/submissions/sections/DeskSubmissionRows";
import { DeskColumnHeaders } from "@/src/features/submissions/sections/DeskColumnHeaders";
import { DeskFilters } from "@/src/features/submissions/sections/DeskFilters";
import type { DashboardScreenVM } from "@/src/features/submissions/useDashboardScreen";

/** The dealer desktop view: filters, sortable column headers and rows (wide web). */
export function SubmissionsDesk({ view }: { view: DashboardScreenVM }) {
  const {
    items,
    router,
    webDeskTabCounts,
    webDeskTab,
    setWebDeskTab,
    setWebDeskSearch,
    setWebDeskFilterNoOffer,
    setWebDeskFilterMissingDetails,
    webDeskFilteredItems,
    loading,
    filtersActive,
  } = view;
  return (
    <SafeAreaView style={webDeskStyles.safe} edges={["top"]}>
        <ScrollView contentContainerStyle={webDeskStyles.scroll}>
          {/* Header */}
          <View
            style={webDeskStyles.headerRow}
            testID="web-submissions-header"
          >
            <View style={{ flex: 1, minWidth: 240 }}>
              <Text style={webDeskStyles.title}>My Submissions</Text>
              <Text style={webDeskStyles.count}>
                {items.length} {items.length === 1 ? "vehicle" : "vehicles"}
              </Text>
              <Text style={webDeskStyles.subtitle}>
                Review your vehicles, offers and deal progress.
              </Text>
            </View>
            <TouchableOpacity
              testID="header-new-submission-button"
              onPress={() => router.push("/(app)/submit" as any)}
              style={webDeskStyles.newBtn}
              activeOpacity={0.85}
            >
              <Ionicons name="add" size={16} color="#0C0C0C" />
              <Text style={webDeskStyles.newBtnText}>New submission</Text>
            </TouchableOpacity>
          </View>

      {manualMonitoring() ? (
        <View testID="economy-manual-refresh" style={{ padding: 10, backgroundColor: "#FFF3CD", borderRadius: 6, marginVertical: 6 }}>
          <Text style={{ color: "#664D03", fontSize: 12 }}>Development economy mode: automatic refresh is off.</Text>
          <TouchableOpacity accessibilityRole="button" onPress={view.onRefresh} style={{ alignSelf: "flex-start", paddingVertical: 6 }}>
            <Text style={{ color: "#664D03", fontWeight: "700" }}>Refresh now</Text>
          </TouchableOpacity>
        </View>
      ) : null}

          {/* Tabs */}
          <View style={webDeskStyles.tabsRow}>
            {(
              [
                { key: "all", label: "All", n: webDeskTabCounts.all },
                { key: "pending", label: "Pending", n: webDeskTabCounts.pending },
                { key: "deal_done", label: "Deal done", n: webDeskTabCounts.deal_done },
                { key: "no_deal", label: "No deal", n: webDeskTabCounts.no_deal },
              ] as { key: WebDeskTab; label: string; n: number }[]
            ).map((t) => {
              const active = webDeskTab === t.key;
              const slug =
                t.key === "deal_done"
                  ? "deal-done"
                  : t.key === "no_deal"
                    ? "no-deal"
                    : t.key;
              return (
                <TouchableOpacity
                  key={t.key}
                  testID={`web-submissions-tabs-${slug}`}
                  onPress={() => setWebDeskTab(t.key)}
                  activeOpacity={0.8}
                  style={[
                    webDeskStyles.tab,
                    active && webDeskStyles.tabActive,
                  ]}
                >
                  <Text
                    style={[
                      webDeskStyles.tabLabel,
                      active && webDeskStyles.tabLabelActive,
                    ]}
                  >
                    {t.label}
                  </Text>
                  <View style={webDeskStyles.tabCount}>
                    <Text style={webDeskStyles.tabCountTxt}>{t.n}</Text>
                  </View>
                </TouchableOpacity>
              );
            })}
          </View>

          {/* Filters row */}
          <DeskFilters view={view} />

          {/* Showing N count */}
          <Text style={webDeskStyles.showingLine}>
            Showing {webDeskFilteredItems.length} submission
            {webDeskFilteredItems.length === 1 ? "" : "s"}
          </Text>

          {/* Loading / empty states */}
          {loading ? (
            <View style={webDeskStyles.center}>
              <ActivityIndicator color="#E5E5E5" />
            </View>
          ) : items.length === 0 ? (
            <View
              style={webDeskStyles.emptyCard}
              testID="web-submissions-empty-no-submissions"
            >
              <Ionicons name="car-outline" size={48} color="#B9B9B9" />
              <Text style={webDeskStyles.emptyTitle}>No submissions yet</Text>
              <Text style={webDeskStyles.emptyBody}>
                Submit your first vehicle for pricing.
              </Text>
              <TouchableOpacity
                onPress={() => router.push("/(app)/submit" as any)}
                style={webDeskStyles.newBtn}
                activeOpacity={0.85}
              >
                <Ionicons name="add" size={16} color="#0C0C0C" />
                <Text style={webDeskStyles.newBtnText}>Submit a vehicle</Text>
              </TouchableOpacity>
            </View>
          ) : webDeskFilteredItems.length === 0 ? (
            <View
              style={webDeskStyles.emptyCard}
              testID="web-submissions-empty-no-matches"
            >
              <Ionicons name="search" size={40} color="#B9B9B9" />
              <Text style={webDeskStyles.emptyTitle}>No matches</Text>
              <Text style={webDeskStyles.emptyBody}>
                Try a different search or clear the active filters.
              </Text>
              {filtersActive ? (
                <TouchableOpacity
                  onPress={() => {
                    setWebDeskSearch("");
                    setWebDeskFilterNoOffer(false);
                    setWebDeskFilterMissingDetails(false);
                    setWebDeskTab("pending");
                  }}
                  style={webDeskStyles.resetBtn}
                  activeOpacity={0.85}
                >
                  <Text style={webDeskStyles.resetBtnTxt}>Reset filters</Text>
                </TouchableOpacity>
              ) : null}
            </View>
          ) : (
            <>
              {/* Column header row */}
              <DeskColumnHeaders view={view} />

              {/* Rows */}
              <DeskSubmissionRows view={view} />
            </>
          )}

          {/* Footer */}
          <View style={webDeskStyles.footer} testID="web-submissions-footer">
            <Text style={webDeskStyles.footerTxt}>
              © TradeAPP · My Submissions
            </Text>
            <Text style={webDeskStyles.footerTxt}>
              {items.length} total vehicle{items.length === 1 ? "" : "s"}
            </Text>
          </View>
        </ScrollView>
      </SafeAreaView>
  );
}
