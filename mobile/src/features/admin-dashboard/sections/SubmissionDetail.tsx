import { useState } from "react";
import { ScrollView, View } from "react-native";
import type { WebAdminDashboardVM } from "@/src/features/admin-dashboard/useWebAdminDashboard";
import HandCoins from "lucide-react-native/icons/hand-coins";
import { Card, EmptyState, Tabs, useAdminUi } from "@/src/features/admin-shell/ui";
import { SubmissionActions } from "./SubmissionActions";
import { SubmissionAiAnalysis } from "./SubmissionAiAnalysis";
import { SubmissionConditionAndPhotos } from "./SubmissionConditionAndPhotos";
import { SubmissionCoversAndPricing } from "./SubmissionCoversAndPricing";
import { SubmissionHeader } from "./SubmissionHeader";
import { SubmissionOverview } from "./SubmissionOverview";
import { SubmissionRightRail } from "./SubmissionRightRail";
import { SubmissionOwnershipReport } from "./SubmissionOwnershipReport";
import { SubmissionVendorReports } from "./SubmissionVendorReports";

type Tab = "vehicle" | "photos" | "reports" | "deal";

/**
 * An open submission: header across the top, the car's information in tabs on the left, and the price panel on the
 * right, kept in view while the left side scrolls.
 */
export function SubmissionDetail({ screen }: { screen: WebAdminDashboardVM }) {
  const { c } = useAdminUi();
  const { selected, isWideGrid, coverOffers } = screen;
  // The tab belongs to one submission: opening another starts on "Vehicle" again.
  const [picked, setPicked] = useState<{ id?: string; tab: Tab }>({ tab: "vehicle" });
  const tab: Tab = picked.id === selected?.id ? picked.tab : "vehicle";
  const setTab = (next: Tab) => setPicked({ id: selected?.id, tab: next });
  // Side-by-side only when there is room for both columns; otherwise the price panel goes first, above the tabs.
  const [areaWidth, setAreaWidth] = useState(0);
  const sideBySide = isWideGrid && areaWidth >= 940;
  if (!selected) return null;
  const photoCount = Object.values(selected.photos ?? {}).filter(Boolean).length;

  const content = (
    <View style={{ gap: 16 }}>
      <SubmissionOverview screen={screen} part="notices" />
      <Tabs
        label="Submission details"
        value={tab}
        onChange={setTab}
        options={[
          { value: "vehicle", label: "Vehicle", testID: "admin-detail-tab-vehicle" },
          { value: "photos", label: "Photos", count: photoCount, testID: "admin-detail-tab-photos" },
          { value: "reports", label: "Reports and market", testID: "admin-detail-tab-reports" },
          {
            value: "deal",
            label: "Covers and deal",
            count: coverOffers?.length || undefined,
            testID: "admin-detail-tab-deal",
          },
        ]}
      />
      {tab === "vehicle" ? (
        <>
          <SubmissionOverview screen={screen} part="details" />
          <SubmissionConditionAndPhotos screen={screen} part="history" />
        </>
      ) : null}
      {tab === "photos" ? <SubmissionConditionAndPhotos screen={screen} part="photos" /> : null}
      {tab === "reports" ? (
        <>
          <SubmissionOwnershipReport screen={screen} />
          <SubmissionVendorReports screen={screen} />
          <SubmissionAiAnalysis screen={screen} />
        </>
      ) : null}
      {tab === "deal" ? (
        coverOffers?.length || (selected as { deal?: unknown }).deal ? (
          <SubmissionCoversAndPricing screen={screen} />
        ) : (
          <Card>
            <EmptyState
              icon={HandCoins}
              title="No cover offers yet"
              detail="Offers from other dealers to cover this car, and the deal's outcome, appear here."
            />
          </Card>
        )
      ) : null}
      {/* Narrow layouts have no right rail, so the valuation sits at the end here. */}
      <SubmissionActions screen={screen} />
    </View>
  );

  return (
    <ScrollView style={{ flex: 1, backgroundColor: c.bg }} contentContainerStyle={{ padding: 24, paddingBottom: 64 }}>
      <View
        style={{ width: "100%" }}
        onLayout={(e) => setAreaWidth(e.nativeEvent.layout.width)}
      >
        <SubmissionHeader screen={screen} />
        {sideBySide ? (
          <View style={{ flexDirection: "row", gap: 16, alignItems: "flex-start", marginTop: 16 }}>
            <View style={{ flex: 1, minWidth: 0 }}>{content}</View>
            <View
              testID="admin-price-panel"
              style={[{ width: 320, gap: 16 }, { position: "sticky", top: 0 } as object]}
            >
              <SubmissionRightRail screen={screen} />
            </View>
          </View>
        ) : (
          <View style={{ gap: 20, marginTop: 20 }}>
            {isWideGrid ? (
              <View testID="admin-price-panel" style={{ flexDirection: "row", flexWrap: "wrap", gap: 16 }}>
                <SubmissionRightRail screen={screen} layout="row" />
              </View>
            ) : null}
            {content}
          </View>
        )}
      </View>
    </ScrollView>
  );
}
