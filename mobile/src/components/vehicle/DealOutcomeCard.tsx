// The deal outcome on an admin's phone or narrow window: what the submitting dealership recorded, read-only. The server
// takes an outcome from that dealership alone, so there is nothing to press here (#1499). The words are the cockpit's.
import React from "react";
import { View, Text, StyleSheet } from "react-native";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { Ionicons } from "@expo/vector-icons";
import { spacing, radius, fonts } from "@/src/theme";
import { outcomeOf, type CoverRow } from "@/src/features/admin-dashboard/sections/car/model";
import { formatZAR } from "@/src/utils/format";

export type DealOutcomeCardProps = {
  deal: Record<string, any> | null | undefined;
  covers: CoverRow[];
  // Recon PDF, offered once the deal is done
  downloadingRecon: boolean;
  onDownloadReconPdf: () => void;
  colors: any;
};

export function DealOutcomeCard({ deal, covers, downloadingRecon, onDownloadReconPdf, colors }: DealOutcomeCardProps) {
  const styles = makeStyles(colors);
  const outcome = outcomeOf(deal, covers);
  const tint = outcome.state === "done" ? "#16A34A" : outcome.state === "nodeal" ? "#DC2626" : colors.textSecondary;
  const detail = outcome.state === "done"
    ? [outcome.buyer, outcome.price != null ? formatZAR(outcome.price) : null].filter(Boolean).join(" · ")
    : outcome.state === "nodeal" ? outcome.reason : "The submitting dealership records the outcome.";

  return (
    <View style={styles.box} testID="deal-outcome-card">
      <View style={styles.header}>
        <Ionicons name="car-sport-outline" size={18} color={colors.primary} />
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>Deal</Text>
          <Text style={[styles.outcome, { color: tint }]} testID="deal-outcome">
            {outcome.state === "progress" ? "No outcome recorded yet" : outcome.label}
          </Text>
          {detail ? <Text style={styles.subtitle}>{detail}</Text> : null}
        </View>
      </View>

      {outcome.state === "done" ? (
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
    outcome: {
      fontSize: 14,
      fontWeight: "800",
      marginTop: 4,
    },
    subtitle: {
      color: colors.textSecondary,
      fontSize: 12,
      fontWeight: "600",
      marginTop: 1,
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
  });
