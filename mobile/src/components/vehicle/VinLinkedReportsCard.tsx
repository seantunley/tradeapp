// -----------------------------------------------------------------------------
// VinLinkedReportsCard — "Order a VIN-Linked Report" collapsible section.
//
// Extracted from `/app/frontend/app/(app)/vehicle/[id].tsx` during the
// P3 modularization pass (Aug 2026). Renders the unified list of VIN
// reports the dealer can order (Lightstone Verification/Repair, Car
// Vertical, BMW factory options, Land Rover OSH, Kredo accident/claim
// history) plus the async Kredo CarTrust card. Admins and pricing
// agents see the same layout in read-only mode (view already-purchased
// reports only).
//
// The parent still owns:
//   • the REPORT_CATALOG map (name/cost per report type)
//   • cartrust state (status/error/loading)
//   • the confirm-order modal state (via setConfirmReport)
//   • the view-report modal state (via setViewingReport)
//   • the router push into the license-disk scan flow
// This component is purely presentational and forwards the callbacks.
// -----------------------------------------------------------------------------
import React, { useState } from "react";
import { View, Text } from "react-native";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { Ionicons } from "@expo/vector-icons";
import { spacing } from "@/src/theme";
import CollapsibleSection from "@/src/components/vehicle/CollapsibleSection";
import OwnerTimelineModal from "@/src/components/vehicle/OwnerTimelineModal";
import type { Submission, ReportOrder } from "@/src/types/vehicle";
import { withoutSource } from "@/src/utils/dataSources";
import { parseTime, sastLocaleString } from "@/src/utils/sast";

export type CartrustState = {
  status: "pending" | "completed" | "failed" | string;
  error?: string | null;
  ownership_status?: "populated" | "no_record" | "not_included" | "pending" | "unknown" | null;
  last_callback_at?: string | null;
} | null | undefined;

export type ConfirmReportChoice = {
  type: ReportOrder["type"] | "kredo_cartrust";
  name: string;
};

export type ReportCatalog = Record<
  ReportOrder["type"] | "kredo_cartrust",
  { name: string }
>;

export type ReportSupport = Pick<VinLinkedReportsCardProps, "isBimmerSupported" | "isMbSupported" | "isOutvinSupported"
  | "isLandroverSupported" | "isPorscheSupported" | "isFerrariSupported">;

/** The VIN reports a vehicle can have, by make and VIN. Aug 2026: Lightstone Verification / Repair and CarVertical
 *  were removed from the catalog (never wired to a real API); historical orders still render via ReportModals.tsx. */
export function availableReportTypes(sub: Pick<Submission, "vin" | "report_orders">, s: ReportSupport): ReportOrder["type"][] {
  const types: ReportOrder["type"][] = [];
  if (s.isBimmerSupported) types.push("bmw_options");
  if (s.isMbSupported) types.push("mb_options");
  // A report already ordered stays when its make is no longer offered (#1601).
  if (s.isOutvinSupported || sub.report_orders?.some((r) => r.type === "outvin_spec")) types.push("outvin_spec");
  if (s.isLandroverSupported) types.push("landrover_osh");
  if (s.isPorscheSupported) types.push("porsche_vin");
  if (s.isFerrariSupported) types.push("ferrari_vin");
  if (sub.vin && sub.vin.trim() && sub.vin.toUpperCase() !== "TBC") types.push("kredo_vin_history");
  return types;
}

export type VinLinkedReportsCardProps = {
  sub: Submission;
  isAdmin: boolean;
  isCoverMode: boolean;
  isBimmerSupported: boolean;
  isMbSupported: boolean;
  isOutvinSupported: boolean;
  /** Dynamic label rewritten per-submission: "<Make> Factory Options"
      (e.g. "Toyota Factory Options"). Falls back to the generic
      catalog name if not supplied. */
  outvinReportLabel?: string;
  isLandroverSupported: boolean;
  isPorscheSupported: boolean;
  isFerrariSupported: boolean;
  reportCatalog: ReportCatalog;
  orderedReportTypes: Set<string>;
  orderingReportType: string | null;
  cartrust: CartrustState;
  cartrustLoading: boolean;
  open: boolean;
  onToggle: () => void;
  onViewReport: (order: ReportOrder) => void;
  onConfirmOrder: (choice: ConfirmReportChoice) => void;
  onOpenCartrust: () => void;
  onScanLicenseDisk: () => void;
  /** Change 18 — When false, ORDER buttons still render + fire their
   *  onPress (so the parent can show the "Access restricted" alert),
   *  but they're rendered in a dimmed/disabled visual state so dealers
   *  without the managerial flag get a clear "not for me" signal
   *  before they even tap. Admins and non-owning viewers already
   *  don't see the order buttons at all, so this prop is only
   *  meaningful for owning-dealership users. */
  canOrderReports?: boolean;
  colors: any;
  styles: any;
};

export function VinLinkedReportsCard({
  sub,
  isAdmin,
  isCoverMode,
  isBimmerSupported,
  isMbSupported,
  isOutvinSupported,
  outvinReportLabel,
  isLandroverSupported,
  isPorscheSupported,
  isFerrariSupported,
  reportCatalog,
  orderedReportTypes,
  orderingReportType,
  cartrust,
  cartrustLoading,
  open,
  onToggle,
  onViewReport,
  onConfirmOrder,
  onOpenCartrust,
  onScanLicenseDisk,
  canOrderReports = true,
  colors,
  styles,
}: VinLinkedReportsCardProps) {
  const nonCoverOrders = (sub.report_orders || []).filter(
    (r) => r.type !== ("cover_offer" as any),
  );

  // Local state — opens the OwnerTimelineModal when the "N owners"
  // chip on the CarTrust card is tapped. Local because only this
  // component knows the shape of the summary and where to source
  // the timeline rows from.
  const [ownerTimelineOpen, setOwnerTimelineOpen] = useState(false);
  const ownershipSummary =
    (cartrust as any)?.ownership_summary || {};
  // A record without owners shows only its title holders, as the Car Feed VIN view does (#1094).
  const populated = cartrust?.ownership_status === "populated";
  const ownershipTimeline: { name?: string; kind?: string; role?: string; date_iso?: string | null }[] =
    (Array.isArray(ownershipSummary.timeline) ? ownershipSummary.timeline : [])
      .filter((r: any) => populated || r?.role === "title_holder");
  const hasTimeline = ownershipTimeline.length > 0;

  return (
    <>
      <CollapsibleSection
      title={isAdmin || isCoverMode ? "Reports" : "Order a report"}
      open={open}
      onToggle={onToggle}
      summary={
        nonCoverOrders.length > 0
          ? `${nonCoverOrders.length} report${nonCoverOrders.length === 1 ? "" : "s"} ordered`
          : (isAdmin || isCoverMode) ? "No reports ordered yet" : "Tap to view available reports"
      }
      colors={colors}
      styles={styles}
      testID="reports-section"
    >
      {sub.vin && sub.vin.trim() && sub.vin.toUpperCase() !== "TBC" ? (
        <>
          {isAdmin || isCoverMode ? (
            (sub.report_orders || []).length > 0 ? (
              <>
                <Text style={styles.reportsSubhead}>
                  {isCoverMode ? "Reports ordered by the seller" : "Reports ordered by the dealer"}
                </Text>
                <Text style={styles.reportsHelp}>
                  Verified against VIN {sub.vin}.
                  {isCoverMode
                    ? " Pricing agents can view results but cannot order new reports."
                    : " Admins can view results but cannot order reports on behalf of a dealer."}
                </Text>
              </>
            ) : (
              <View style={styles.adminNoReports}>
                <Ionicons name="lock-closed-outline" size={16} color={colors.textDisabled} />
                <Text style={styles.adminNoReportsText}>
                  {isCoverMode
                    ? "The seller has not purchased any reports yet."
                    : "Reports can only be ordered by the dealer. None purchased yet."}
                </Text>
              </View>
            )
          ) : (
            <>
              <Text style={styles.reportsSubhead}>Order a report</Text>
              <Text style={styles.reportsHelp}>
                Reports are verified against VIN {sub.vin}. The charge will be added to your next invoice.
              </Text>
            </>
          )}

          {availableReportTypes(sub, {
            isBimmerSupported, isMbSupported, isOutvinSupported, isLandroverSupported, isPorscheSupported, isFerrariSupported,
          })
            .filter((t) => (!isAdmin && !isCoverMode) || orderedReportTypes.has(t))
            .map((t) => {
              const meta = reportCatalog[t];
              // Rewrite the row name for the Outvin multi-make report so
              // dealers see "Volkswagen Factory Options" instead of the
              // generic catalog label. Fallback to the catalog name for
              // any other report or when the make couldn't be resolved.
              const displayName =
                t === "outvin_spec" && outvinReportLabel
                  ? outvinReportLabel
                  : meta.name;
              const alreadyOrdered = orderedReportTypes.has(t);
              const existing = (sub.report_orders || []).find((r) => r.type === t);
              const busy = orderingReportType === t;
              const isDelivered = existing?.status === "delivered";
              return (
                <View key={t} style={styles.reportCard}>
                  <View style={{ flex: 1, marginRight: spacing.sm }}>
                    <Text style={styles.reportName}>{displayName}</Text>
                    {alreadyOrdered ? (
                      <View style={styles.reportStatusRow}>
                        <View
                          style={[
                            styles.statusPill,
                            isDelivered ? styles.statusPillOk : styles.statusPillPending,
                          ]}
                        >
                          <Text
                            style={[
                              styles.statusPillText,
                              isDelivered
                                ? { color: colors.success }
                                : { color: colors.warning },
                            ]}
                          >
                            {(existing?.status || "pending").toUpperCase()}
                          </Text>
                        </View>
                        {!isDelivered ? (
                          <Text style={styles.reportPendingNote} numberOfLines={2}>
                            {existing?.note ||
                              "Awaiting API integration — result will appear here once the provider responds."}
                          </Text>
                        ) : null}
                      </View>
                    ) : null}
                  </View>
                  {alreadyOrdered ? (
                    isDelivered ? (
                      <TouchableOpacity
                        testID={`view-report-${t}`}
                        style={styles.viewReportBtn}
                        onPress={() => existing && onViewReport(existing)}
                      >
                        <Ionicons name="eye-outline" size={16} color={colors.onPrimary} />
                        <Text style={styles.viewReportBtnText}>View</Text>
                      </TouchableOpacity>
                    ) : (
                      <View style={styles.reportOrderedBadge}>
                        <Ionicons name="checkmark" size={16} color={colors.text} />
                        <Text style={styles.reportOrderedBadgeText}>Ordered</Text>
                      </View>
                    )
                  ) : (
                    <TouchableOpacity
                      testID={`order-report-${t}`}
                      style={[
                        styles.orderBtn,
                        busy && styles.docBtnDisabled,
                        !canOrderReports && styles.docBtnDisabled,
                      ]}
                      onPress={() =>
                        onConfirmOrder({ type: t, name: displayName })
                      }
                      disabled={busy}
                    >
                      {busy ? (
                        <TradeAppLoading color={colors.onPrimary} size="small" />
                      ) : !canOrderReports ? (
                        <>
                          <Ionicons name="lock-closed-outline" size={14} color={colors.onPrimary} />
                          <Text style={styles.orderBtnText}>Order</Text>
                        </>
                      ) : (
                        <Text style={styles.orderBtnText}>Order</Text>
                      )}
                    </TouchableOpacity>
                  )}
                </View>
              );
            })}

          {/* Kredo CarTrust — dealer sees it always; admin/cover only after order */}
          {((!isAdmin && !isCoverMode) || cartrust) ? (
            <View style={styles.reportCard} testID="cartrust-card">
              <View style={{ flex: 1, marginRight: spacing.sm }}>
                <Text style={styles.reportName}>{reportCatalog.kredo_cartrust.name}</Text>
                {cartrust ? (
                  <View style={styles.reportStatusRow}>
                    <View
                      style={[
                        styles.statusPill,
                        cartrust.status === "completed"
                          ? styles.statusPillOk
                          : styles.statusPillPending,
                      ]}
                    >
                      <Text
                        style={[
                          styles.statusPillText,
                          cartrust.status === "completed"
                            ? styles.statusPillTextOk
                            : styles.statusPillTextPending,
                        ]}
                      >
                        {String(cartrust.status).toUpperCase()}
                      </Text>
                    </View>
                    {/* No owners listed but title holders are (#1087): they open in the timeline. */}
                    {cartrust.status === "completed" &&
                    cartrust.ownership_status !== "populated" &&
                    ownershipTimeline.some((r: any) => r?.role === "title_holder") ? (
                      <TouchableOpacity
                        style={styles.cartrustOwnershipChip}
                        testID="cartrust-title-holders"
                        onPress={() => setOwnerTimelineOpen(true)}
                        accessibilityRole="button"
                      >
                        <Text style={styles.cartrustOwnershipChipText} numberOfLines={1}>
                          View title holders
                        </Text>
                      </TouchableOpacity>
                    ) : null}
                    {/* Inline "Natis Owners Query Pending" pill — surfaced when
                        Kredo's ownership feed hasn't backfilled yet. Kept as a
                        single compact chip so it slots next to the status pill
                        without breaking the row into a 4-line block on narrow
                        phone widths. */}
                    {cartrust.status === "completed" &&
                    cartrust.ownership_status === "pending" ? (
                      <View
                        style={styles.cartrustOwnershipChip}
                        testID="cartrust-ownership-pending"
                      >
                        <Ionicons
                          name="time-outline"
                          size={11}
                          color={(colors as any).warningText || "#78350F"}
                        />
                        <Text
                          style={styles.cartrustOwnershipChipText}
                          numberOfLines={2}
                        >
                          Awaiting ownership information
                        </Text>
                      </View>
                    ) : cartrust.status === "completed" &&
                    cartrust.ownership_status === "no_record" ? (
                      <View style={styles.cartrustOwnershipChip} testID="cartrust-ownership-no-record">
                        <Text style={styles.cartrustOwnershipChipText} numberOfLines={2}>
                          No ownership record returned
                        </Text>
                      </View>
                    ) : cartrust.status === "completed" &&
                    cartrust.ownership_status === "not_included" ? (
                      <View style={styles.cartrustOwnershipChip} testID="cartrust-ownership-not-included">
                        <Text style={styles.cartrustOwnershipChipText} numberOfLines={2}>
                          Ownership history not included in this report
                        </Text>
                      </View>
                    ) : cartrust.status === "completed" &&
                    cartrust.ownership_status === "unknown" ? (
                      <View style={styles.cartrustOwnershipChip} testID="cartrust-ownership-unknown">
                        <Text style={styles.cartrustOwnershipChipText} numberOfLines={2}>
                          Ownership details couldn&apos;t be read: open the report
                        </Text>
                      </View>
                    ) : cartrust.status === "completed" &&
                    cartrust.ownership_status === "populated" ? (
                      (() => {
                        // Build the owner-history peek text from
                        // `ownership_summary` (backfilled on the backend
                        // once NaTIS returns real data). If we have both
                        // count + last change → e.g. "3 owners · last change Mar 2024".
                        // If we only have one, gracefully degrade.
                        const summary =
                          (cartrust as any).ownership_summary || {};
                        const count: number | null =
                          typeof summary.count === "number" && summary.count > 0
                            ? summary.count
                            : null;
                        const lastChangeIso: string | null =
                          typeof summary.last_change === "string" &&
                          summary.last_change.length >= 7
                            ? summary.last_change
                            : null;
                        let lastChangeLabel: string | null = null;
                        if (lastChangeIso) {
                          try {
                            const d = parseTime(lastChangeIso) ?? new Date(NaN); // no zone = UTC (#672)
                            if (!isNaN(d.getTime())) {
                              // "Mar 2024" — compact, month + year is
                              // the right granularity for an inline peek.
                              lastChangeLabel = sastLocaleString(d, "en-ZA", {
                                month: "short",
                                year: "numeric",
                              });
                            }
                          } catch { /* silent-ok: a date that won't format leaves its label out */ }
                        }
                        let label: string;
                        if (count !== null && lastChangeLabel) {
                          label = `${count} owner${count === 1 ? "" : "s"} · last change ${lastChangeLabel}`;
                        } else if (count !== null) {
                          label = `${count} owner${count === 1 ? "" : "s"} registered`;
                        } else if (lastChangeLabel) {
                          label = `Last ownership change ${lastChangeLabel}`;
                        } else {
                          label = "NaTIS owners query complete";
                        }
                        return (
                          <TouchableOpacity
                            style={[styles.cartrustOwnershipChip, styles.cartrustOwnershipChipReady]}
                            testID="cartrust-ownership-ready"
                            onPress={() => hasTimeline && setOwnerTimelineOpen(true)}
                            disabled={!hasTimeline}
                            activeOpacity={hasTimeline ? 0.65 : 1}
                            accessibilityRole={hasTimeline ? "button" : "text"}
                            accessibilityLabel={
                              hasTimeline
                                ? `${label}. Tap to view the full ownership timeline.`
                                : label
                            }
                          >
                            <Ionicons
                              name="people-outline"
                              size={12}
                              color="#065F46"
                            />
                            <Text
                              style={[styles.cartrustOwnershipChipText, styles.cartrustOwnershipChipTextReady]}
                              numberOfLines={2}
                            >
                              {label}
                            </Text>
                            {hasTimeline ? (
                              <Ionicons
                                name="chevron-forward"
                                size={12}
                                color="#065F46"
                                style={{ marginLeft: 2 }}
                              />
                            ) : null}
                          </TouchableOpacity>
                        );
                      })()
                    ) : (
                      <Text style={styles.reportStatusMeta}>
                        {cartrust.status === "pending"
                          ? "Preparing your report…"
                          : cartrust.status === "ordering"
                            ? "Sent, but not confirmed yet"
                          : cartrust.status === "completed"
                            ? "Ready to view"
                            : withoutSource(cartrust.error, "Please try again")}
                      </Text>
                    )}
                  </View>
                ) : null}
              </View>
              {cartrust?.status === "completed" ? (
                <TouchableOpacity
                  testID="cartrust-view-btn"
                  style={styles.viewReportBtn}
                  onPress={onOpenCartrust}
                >
                  <Ionicons name="eye-outline" size={16} color={colors.onPrimary} />
                  <Text style={styles.viewReportBtnText}>View</Text>
                </TouchableOpacity>
              ) : cartrust?.status === "pending" ? (
                <View style={styles.reportOrderedBadge}>
                  <TradeAppLoading color={colors.text} size="small" />
                  <Text style={styles.reportOrderedBadgeText}>Ordered</Text>
                </View>
              ) : !isAdmin && !isCoverMode ? (
                <TouchableOpacity
                  testID="cartrust-order-btn"
                  style={[
                    styles.orderBtn,
                    cartrustLoading && styles.docBtnDisabled,
                    !canOrderReports && styles.docBtnDisabled,
                  ]}
                  onPress={() =>
                    onConfirmOrder({
                      type: "kredo_cartrust",
                      name: reportCatalog.kredo_cartrust.name,
                    })
                  }
                  disabled={cartrustLoading}
                >
                  {cartrustLoading ? (
                    <TradeAppLoading color={colors.onPrimary} size="small" />
                  ) : (
                    <Text style={styles.orderBtnText}>Order</Text>
                  )}
                </TouchableOpacity>
              ) : null}
            </View>
          ) : null}
        </>
      ) : (
        // No VIN → surface the scan-license-disk explainer.
        <View style={styles.vinRequiredBox} testID="vin-required-notice">
          <Ionicons name="scan-outline" size={20} color={colors.textSecondary} />
          <View style={{ flex: 1 }}>
            <Text style={styles.vinRequiredTitle}>License disk required</Text>
            <Text style={styles.vinRequiredHint}>
              This report requires you to capture the license
              disk. Scan it to unlock the accident history, ownership
              and factory-option reports. Won&apos;t create a
              new valuation.
            </Text>
            {!isAdmin && !isCoverMode ? (
              <TouchableOpacity
                testID="scan-license-disk-cta"
                style={styles.vinRequiredBtn}
                onPress={onScanLicenseDisk}
                accessibilityRole="button"
              >
                <Ionicons name="scan" size={14} color={colors.onPrimary} />
                <Text style={styles.vinRequiredBtnText}>Capture license disk</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        </View>
      )}
    </CollapsibleSection>
      <OwnerTimelineModal
        visible={ownerTimelineOpen}
        onClose={() => setOwnerTimelineOpen(false)}
        timeline={ownershipTimeline as any}
        count={
          typeof ownershipSummary.count === "number"
            ? ownershipSummary.count
            : null
        }
        colors={colors}
      />
    </>
  );
}

export default VinLinkedReportsCard;
