// -----------------------------------------------------------------------------
// LiveListingsModal — Feb 2027 Change 13.
//
// Hosts the AutoTrader + WeBuyCars comparable-listings cards inside a
// single modal that is triggered from the CheckLiveListingsCard tile
// row on Vehicle Detail. Both brand sub-views stay mounted while the
// modal is open and only ONE is visible at a time; the inactive view
// is `display: none`'d so each brand's own model-picker state is
// preserved independently across brand switches and modal close /
// re-open sessions.
//
// All of the search / URL / picker logic is handled by the two
// existing cards (ComparableListingsCard and WeBuyCarsListingsCard).
// This modal is a lightweight shell: brand toggle header, two
// mounted-but-conditionally-hidden children, and a shared advisory
// footer rendered once below both brands so the risk disclosure
// isn't duplicated.
// -----------------------------------------------------------------------------
import React, { useMemo } from "react";
import {
  View,
  Text,
  Modal,
  Platform,
  Dimensions,
  ScrollView,
  StyleSheet,
} from "react-native";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { Ionicons } from "@expo/vector-icons";
import ComparableListingsCard from "@/src/components/ComparableListingsCard";
import WeBuyCarsListingsCard from "@/src/components/WeBuyCarsListingsCard";
import { spacing, radius } from "@/src/theme";

export type LiveListingsBrand = "autotrader" | "webuycars";

export type LiveListingsModalProps = {
  visible: boolean;
  brand: LiveListingsBrand;
  onBrandChange: (b: LiveListingsBrand) => void;
  onClose: () => void;
  colors: any;
  // Vehicle facts passed straight through to the two brand cards —
  // these are the exact props the inline cards used before Change 13.
  make: string | null | undefined;
  model: string | null | undefined;
  derivative: string | null | undefined;
  fuelType: string | null | undefined;
  transmission: string | null | undefined;
  year: number | null | undefined;
  yearFrom: number | null | undefined;
  yearTo: number | null | undefined;
};

export function LiveListingsModal({
  visible,
  brand,
  onBrandChange,
  onClose,
  colors,
  make,
  model,
  derivative,
  fuelType,
  transmission,
  year,
  yearFrom,
  yearTo,
}: LiveListingsModalProps) {
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const screenHeight = Dimensions.get("window").height;
  const maxBodyHeight = Math.round(screenHeight * 0.72);

  // Coerce null → undefined for the string props because the two brand
  // cards' `Props` types expect `string | undefined` (null not accepted
  // for the non-nullable string fields). The null-tolerant year props
  // stay as-is.
  const brandCardProps = {
    make: make ?? undefined,
    model: model ?? undefined,
    derivative: derivative ?? undefined,
    fuelType: fuelType ?? null,
    transmission: transmission ?? null,
    year: year ?? null,
    yearFrom: yearFrom ?? null,
    yearTo: yearTo ?? null,
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <View style={styles.backdrop}>
        <View style={styles.sheet} testID="live-listings-modal">
          {/* Header — brand toggle + close */}
          <View style={styles.header}>
            <View style={styles.brandToggleRow} testID="live-listings-brand-toggle">
              <TouchableOpacity
                testID="live-listings-tab-autotrader"
                style={[
                  styles.brandTab,
                  brand === "autotrader" && styles.brandTabActive,
                ]}
                onPress={() => onBrandChange("autotrader")}
                activeOpacity={0.85}
              >
                <Text
                  style={[
                    styles.brandTabTxt,
                    brand === "autotrader" && styles.brandTabTxtActive,
                  ]}
                >
                  AutoTrader
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                testID="live-listings-tab-webuycars"
                style={[
                  styles.brandTab,
                  brand === "webuycars" && styles.brandTabActive,
                ]}
                onPress={() => onBrandChange("webuycars")}
                activeOpacity={0.85}
              >
                <Text
                  style={[
                    styles.brandTabTxt,
                    brand === "webuycars" && styles.brandTabTxtActive,
                  ]}
                >
                  WeBuyCars
                </Text>
              </TouchableOpacity>
            </View>
            <TouchableOpacity
              testID="live-listings-close"
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel="Close live listings"
              style={styles.closeBtn}
            >
              <Ionicons name="close" size={22} color={colors.text} />
            </TouchableOpacity>
          </View>

          {/* Body — both brand cards mounted, inactive one hidden via
              display:none so each picker's state persists across
              brand switches and modal close/open. */}
          <ScrollView
            style={{ maxHeight: maxBodyHeight }}
            contentContainerStyle={styles.bodyContent}
            showsVerticalScrollIndicator={false}
          >
            <View style={brand === "autotrader" ? styles.visible : styles.hidden}>
              <ComparableListingsCard {...brandCardProps} />
            </View>
            <View style={brand === "webuycars" ? styles.visible : styles.hidden}>
              <WeBuyCarsListingsCard {...brandCardProps} />
            </View>

            {/* Shared advisory — Feb 2027 Change 16a: split into
                brand-specific notes and only render the active one so
                the dealer isn't shown the other brand's blurb while
                on this tab. */}
            <View style={styles.advisory} testID="live-listings-advisory">
              <Ionicons
                name="information-circle-outline"
                size={16}
                color={colors.textSecondary}
                style={{ marginTop: 1 }}
              />
              {brand === "autotrader" ? (
                <Text style={styles.advisoryTxt} testID="live-listings-advisory-autotrader">
                  <Text style={{ fontWeight: "700", color: colors.text }}>AutoTrader</Text>{" "}
                  shows listings from reputable dealers (3★+) — typically
                  reconditioned and warrantied, so treat them as the retail
                  ceiling.{"  "}
                  It is advised that you go through the listings carefully
                  before drawing a conclusion.
                </Text>
              ) : (
                <Text style={styles.advisoryTxt} testID="live-listings-advisory-webuycars">
                  <Text style={{ fontWeight: "700", color: colors.text }}>WeBuyCars</Text>{" "}
                  shows stock in mixed condition and NOT reconditioned —
                  closer to trade / wholesale, but condition varies
                  listing-to-listing.{"  "}
                  It is advised that you go through the listings carefully
                  before drawing a conclusion.
                </Text>
              )}
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

export default LiveListingsModal;

const makeStyles = (colors: any) =>
  StyleSheet.create({
    backdrop: {
      flex: 1,
      backgroundColor: "rgba(0,0,0,0.55)",
      justifyContent: "center",
      alignItems: "center",
      padding: spacing.md,
    },
    sheet: {
      width: "100%",
      maxWidth: 640,
      maxHeight: "85%",
      borderRadius: radius.lg,
      backgroundColor: colors.paper,
      borderWidth: 1,
      borderColor: colors.border,
      overflow: "hidden",
    },
    header: {
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
      backgroundColor: colors.card,
    },
    brandToggleRow: {
      flex: 1,
      flexDirection: "row",
      gap: 8,
    },
    brandTab: {
      flex: 1,
      paddingVertical: 10,
      paddingHorizontal: 10,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: colors.paper,
    },
    brandTabActive: {
      backgroundColor: colors.primary + "22",
      borderColor: colors.primary,
    },
    brandTabTxt: {
      color: colors.textSecondary,
      fontSize: 13,
      fontWeight: "800",
      letterSpacing: 0.3,
      textTransform: "uppercase",
    },
    brandTabTxtActive: {
      color: colors.primary,
    },
    closeBtn: {
      width: 36,
      height: 36,
      borderRadius: 18,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: colors.bg,
    },
    bodyContent: {
      padding: spacing.md,
      gap: spacing.sm,
    },
    visible: {
      // RN doesn't support `display: contents`; a vanilla block is fine.
    },
    hidden: {
      display: "none" as any,
      ...(Platform.OS === "web" ? {} : { height: 0, overflow: "hidden" }),
    },
    advisory: {
      flexDirection: "row",
      gap: 8,
      padding: spacing.sm,
      marginTop: spacing.sm,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.bg,
    },
    advisoryTxt: {
      flex: 1,
      color: colors.textSecondary,
      fontSize: 12,
      lineHeight: 17,
    },
  });
