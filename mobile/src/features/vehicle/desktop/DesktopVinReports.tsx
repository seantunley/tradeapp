import { View, Text } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import VinLinkedReportsCard from "@/src/components/vehicle/VinLinkedReportsCard";
import { webStyles } from "@/src/features/vehicle/webStyles";
import type { VehicleDetailView } from "@/src/features/vehicle/useVehicleDetail";

/** VIN-linked reports for this vehicle (desktop). */
export function DesktopVinReports({ view }: { view: VehicleDetailView }) {
  const {
    sub,
    isAdmin,
    isCoverMode,
    router,
    colors,
    styles,
    isOpen,
    toggleSection,
    isBimmerSupported,
    isMbSupported,
    isOutvinSupported,
    outvinReportLabel,
    isLandroverSupported,
    isPorscheSupported,
    isFerrariSupported,
    REPORT_CATALOG,
    orderedReportTypes,
    orderingReportType,
    cartrust,
    cartrustLoading,
    setViewingReport,
    canOrderReports,
    showNoManagerAlert,
    setConfirmReport,
    openCartrust,
  } = view;
  return (
    <View style={webStyles.card} testID="web-vehicle-vin-reports">
            <View style={webStyles.cardHeadRow}>
              <View style={webStyles.cardHeadLeft}>
                <Ionicons
                  name="document-text-outline"
                  size={22}
                  color="#E5E5E5"
                />
                <Text style={webStyles.cardTitle}>VIN-Linked Reports</Text>
              </View>
            </View>
            <VinLinkedReportsCard
              sub={sub}
              isAdmin={isAdmin}
              isCoverMode={isCoverMode}
              isBimmerSupported={isBimmerSupported}
              isMbSupported={isMbSupported}
              isOutvinSupported={isOutvinSupported}
              outvinReportLabel={outvinReportLabel}
              isLandroverSupported={isLandroverSupported}
              isPorscheSupported={isPorscheSupported}
              isFerrariSupported={isFerrariSupported}
              reportCatalog={REPORT_CATALOG}
              orderedReportTypes={orderedReportTypes}
              orderingReportType={orderingReportType}
              cartrust={cartrust}
              cartrustLoading={cartrustLoading}
              open={isOpen("reports")}
              onToggle={() => toggleSection("reports")}
              onViewReport={(order) => setViewingReport(order)}
              onConfirmOrder={(choice) => {
                if (!canOrderReports) {
                  showNoManagerAlert();
                  return;
                }
                setConfirmReport(choice as any);
              }}
              onOpenCartrust={() => {
                if (!canOrderReports) {
                  showNoManagerAlert();
                  return;
                }
                openCartrust();
              }}
              canOrderReports={canOrderReports}
              onScanLicenseDisk={() =>
                router.push({
                  pathname: "/(app)/scan",
                  params: {
                    returnPath: "attachDisk",
                    submissionId: sub.id,
                  },
                } as any)
              }
              colors={colors}
              styles={styles}
            />
          </View>
  );
}
