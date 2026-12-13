// -----------------------------------------------------------------------------
// DealOutcomeCard — Nov 2026 rework.
//
// Replaces the previous TransferToStockCard (now removed with the Stock
// module). Dealer picks one of two mutually-exclusive outcomes:
//
//   • Deal Done  — vehicle was purchased by the dealership.
//   • No Deal    — the dealer walked away.
//
// Both buttons are TOGGLES: tapping the active one again clears the
// outcome and reverts to the implicit "pending" state (same backend
// value as before — `deal.done = null`). There is no explicit Pending
// button.
//
// Downstream behavior preserved:
//   • Deal Done unlocks the Reconditioning Sheet PDF (and the Assign
//     Suppliers pill for managerial users).
//   • Deal Done is the gate for the Advertising Blurb card, enforced
//     by the parent via the `locked` prop on AdBlurbCard.
//
// Access: everyone on the owning dealership + admins can SEE the
// outcome; only managerial users (pricing agents) + admins can CHANGE
// it (`canEdit` prop).
//
// Optimistic updates: the parent owns the state and must flip the
// local `deal.done` optimistically BEFORE awaiting the PATCH, then
// revert on failure. This component only reflects whatever `dealDone`
// prop it is passed.
// -----------------------------------------------------------------------------
import React from "react";
import { View, Text, StyleSheet } from "react-native";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { Ionicons } from "@expo/vector-icons";
import { spacing, radius, fonts } from "@/src/theme";

export type DealOutcomeCardProps = {
  // Deal state ----------------------------------------------------------
  // true → Deal Done, false → No Deal, null/undefined → pending.
  dealDone: boolean | null;
  updating: boolean;
  onSetDealOutcome: (val: boolean | null) => void;
  // Access --------------------------------------------------------------
  // Managerial users on the owning dealership + admins. Non-managerial
  // users see a read-only view with the same visual state.
  canEdit: boolean;
  // Recon PDF (unlocked when deal_done === true) ------------------------
  downloadingRecon: boolean;
  onDownloadReconPdf: () => void;
  // Supplier assignment (managerial only, unlocked when deal_done).
  supplierAssignmentSummary?: {
    total: number;
    assigned: number;
  };
  onAssignSuppliers?: () => void;
  // Theme ---------------------------------------------------------------
  colors: any;
};

export function DealOutcomeCard({
  dealDone,
  updating,
  onSetDealOutcome,
  canEdit,
  downloadingRecon,
  onDownloadReconPdf,
  supplierAssignmentSummary,
  onAssignSuppliers,
  colors,
}: DealOutcomeCardProps) {
  const styles = makeStyles(colors);

  const subtitle =
    dealDone === true
      ? "Deal done — download the recon sheet or allocate suppliers."
      : dealDone === false
        ? "This vehicle was not purchased."
        : "Mark the deal outcome.";

  // Two outcome toggles. Tapping the active one clears back to pending.
  const outcomes: Array<{
    key: "done" | "no_deal";
    label: string;
    val: true | false;
    icon: keyof typeof Ionicons.glyphMap;
    tint: string;
  }> = [
    { key: "done", label: "Deal Done", val: true, icon: "checkmark-circle-outline", tint: "#16A34A" },
    { key: "no_deal", label: "No Deal", val: false, icon: "close-circle-outline", tint: "#DC2626" },
  ];

  const handlePress = (val: boolean) => {
    if (!canEdit || updating) return;
    // Toggle: tapping the already-active choice clears it (→ pending).
    const next = dealDone === val ? null : val;
    onSetDealOutcome(next);
  };

  return (
    <View style={styles.box} testID="deal-outcome-card">
      <View style={styles.header}>
        <Ionicons name="car-sport-outline" size={18} color={colors.primary} />
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>Deal</Text>
          <Text style={styles.subtitle}>{subtitle}</Text>
        </View>
      </View>

      <View style={styles.outcomeRow} testID="deal-outcome-row">
        {outcomes.map((opt) => {
          const active = dealDone === opt.val;
          const disabled = !canEdit || updating;
          return (
            <TouchableOpacity
              key={opt.key}
              testID={`deal-outcome-${opt.key}`}
              onPress={() => handlePress(opt.val)}
              disabled={disabled}
              activeOpacity={0.85}
              accessibilityRole="button"
              accessibilityState={{ selected: active, disabled }}
              style={[
                styles.outcomeBtn,
                active
                  ? { borderColor: opt.tint, backgroundColor: opt.tint, borderWidth: 1.5 }
                  : { borderColor: opt.tint + "88", backgroundColor: "transparent", borderWidth: 1.5 },
                disabled && { opacity: 0.55 },
              ]}
            >
              {updating && active ? (
                <TradeAppLoading size="small" color="#fff" />
              ) : (
                <>
                  <Ionicons
                    name={opt.icon}
                    size={16}
                    color={active ? "#fff" : opt.tint}
                  />
                  <Text
                    style={[
                      styles.outcomeBtnTxt,
                      { color: active ? "#fff" : opt.tint, fontWeight: active ? "900" : "800" },
                    ]}
                  >
                    {opt.label}
                  </Text>
                </>
              )}
            </TouchableOpacity>
          );
        })}
      </View>

      {/* Deal-Done-only affordances: Assign Suppliers (managerial) + Recon PDF */}
      {dealDone === true ? (
        <>
          {onAssignSuppliers && canEdit ? (
            <TouchableOpacity
              testID="deal-assign-suppliers-pill"
              onPress={onAssignSuppliers}
              style={styles.pill}
              activeOpacity={0.85}
            >
              <Ionicons name="people-outline" size={14} color={colors.primary} />
              <Text style={styles.pillTxt}>
                {supplierAssignmentSummary && supplierAssignmentSummary.total > 0
                  ? `Allocate Suppliers to Recon · ${supplierAssignmentSummary.assigned}/${supplierAssignmentSummary.total}`
                  : "Allocate Suppliers to Recon"}
              </Text>
            </TouchableOpacity>
          ) : null}

          <TouchableOpacity
            testID="deal-download-recon-pdf"
            disabled={downloadingRecon}
            style={styles.secondaryBtn}
            onPress={onDownloadReconPdf}
            activeOpacity={0.85}
          >
            {downloadingRecon ? (
              <TradeAppLoading size="small" color={colors.text} />
            ) : (
              <>
                <Ionicons name="construct-outline" size={16} color={colors.text} />
                <Text style={[styles.secondaryBtnTxt, { color: colors.text }]}>
                  Download Reconditioning Sheet
                </Text>
              </>
            )}
          </TouchableOpacity>
        </>
      ) : null}

      {!canEdit ? (
        <Text style={styles.hintTxt}>
          Only managerial users on this dealership can set the deal outcome.
        </Text>
      ) : null}
    </View>
  );
}

export default DealOutcomeCard;

const makeStyles = (colors: any) =>
  StyleSheet.create({
    box: {
      borderRadius: radius.lg,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.paper,
      padding: spacing.md,
      marginBottom: spacing.md,
      gap: spacing.sm,
    },
    header: {
      flexDirection: "row",
      alignItems: "flex-start",
      gap: 10,
    },
    title: {
      color: colors.text,
      fontSize: 15,
      fontWeight: "900",
      letterSpacing: -0.2,
    },
    subtitle: {
      color: colors.textSecondary,
      fontSize: 12,
      fontWeight: "600",
      marginTop: 1,
    },
    outcomeRow: {
      flexDirection: "row",
      gap: 10,
      marginTop: 4,
    },
    outcomeBtn: {
      flex: 1,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 8,
      paddingVertical: 14,
      paddingHorizontal: 12,
      borderRadius: radius.md,
      minHeight: 48,
    },
    outcomeBtnTxt: {
      fontSize: 14,
      letterSpacing: 0.3,
    },
    pill: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 6,
      paddingVertical: 8,
      paddingHorizontal: 12,
      borderRadius: 999,
      borderWidth: 1,
      borderColor: colors.primary + "66",
      backgroundColor: colors.primary + "18",
    },
    pillTxt: {
      color: colors.primary,
      fontSize: 12,
      fontWeight: "800",
      letterSpacing: 0.2,
    },
    secondaryBtn: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 6,
      paddingVertical: 10,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.bg,
    },
    secondaryBtnTxt: {
      fontSize: 13,
      fontWeight: "800",
      letterSpacing: 0.2,
      fontFamily: fonts.number,
    },
    hintTxt: {
      color: colors.textDisabled,
      fontSize: 11,
      fontStyle: "italic",
      textAlign: "center",
    },
  });
