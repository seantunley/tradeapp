// -----------------------------------------------------------------------------
// LiveListingsModal: live listings for this vehicle from AutoTrader, WeBuyCars and Cars.co.za, read inside the app
// and summarised (LiveListingsResults). One site tab at a time; the backend caches each search for 30 minutes.
// -----------------------------------------------------------------------------
import React, { useMemo } from "react";
import { View, Text, Modal, StyleSheet, Image, useWindowDimensions } from "react-native";
import { PopupModal } from "@/src/components/PopupModal";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { Ionicons } from "@expo/vector-icons";
import { LiveListingsResults } from "@/src/components/vehicle/LiveListingsResults";
import { Scroller } from "@/src/redesign/ScrollRegion";
import { SITE_META, type ListingsSite } from "@/src/features/vehicle/liveListingsNames";
import { spacing, radius } from "@/src/theme";

export type LiveListingsBrand = ListingsSite;

const TABS: { site: LiveListingsBrand; label: string; advisory: string }[] = [
  { site: "autotrader", label: "AutoTrader",
    advisory: "AutoTrader: dealer stock from dealers rated 3 stars or more. Asking prices, not sold prices." },
  { site: "webuycars", label: "WeBuyCars",
    advisory: "WeBuyCars: its own stock, not reconditioned; condition varies by car. Asking prices." },
  { site: "carscoza", label: "Cars.co.za",
    advisory: "Cars.co.za: dealers and private sellers; condition and pricing vary widely. Asking prices." },
];

export type LiveListingsModalProps = {
  visible: boolean;
  brand: LiveListingsBrand;
  onBrandChange: (b: LiveListingsBrand) => void;
  onClose: () => void;
  colors: any;
  make: string | null | undefined;
  model: string | null | undefined;
  derivative: string | null | undefined;
  fuelType?: string | null | undefined;
  transmission?: string | null | undefined;
  year: number | null | undefined;
  yearFrom?: number | null | undefined;
  yearTo?: number | null | undefined;
  /** The car being viewed: while it is open for cover, the backend keeps re-checking its search (#345). */
  submissionId?: string | null;
};

export function LiveListingsModal({
  visible, brand, onBrandChange, onClose, colors, make, model, derivative, year, yearFrom, yearTo, fuelType,
  transmission, submissionId,
}: LiveListingsModalProps) {
  const { width, height } = useWindowDimensions();
  const wide = width >= 900;
  const phone = width < 600; // phone width: the site tabs show their logos only, no truncated names
  const styles = useMemo(() => makeStyles(colors, wide), [colors, wide]);
  const maxBodyHeight = Math.round(height * (wide ? 0.8 : 0.78));
  const tab = TABS.find((t) => t.site === brand) ?? TABS[0];

  return (
    <PopupModal visible={visible} transparent onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet} testID="live-listings-modal">
          <View style={styles.header}>
            <View style={styles.brandToggleRow} testID="live-listings-brand-toggle">
              {TABS.map((t) => (
                <TouchableOpacity
                  key={t.site}
                  testID={`live-listings-tab-${t.site}`}
                  style={[styles.brandTab, brand === t.site && styles.brandTabActive,
                    brand === t.site && { borderBottomColor: SITE_META[t.site].accent }]}
                  onPress={() => onBrandChange(t.site)}
                  activeOpacity={0.85}
                  accessibilityRole="tab"
                  accessibilityLabel={t.label}
                  accessibilityState={{ selected: brand === t.site }}
                >
                  <Image source={SITE_META[t.site].logo} style={[styles.tabLogo, phone && styles.tabLogoPhone]} resizeMode="contain" />
                  {phone ? null : (
                    <Text numberOfLines={1} style={[styles.brandTabTxt, brand === t.site && styles.brandTabTxtActive]}>
                      {t.label}
                    </Text>
                  )}
                </TouchableOpacity>
              ))}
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

          <Scroller style={{ maxHeight: maxBodyHeight }} contentContainerStyle={styles.bodyContent}>
            {visible ? (
              <LiveListingsResults site={brand} make={make} model={model} derivative={derivative}
                // the derivative's production years when known, as the original buttons searched
                year={yearFrom && yearTo ? yearFrom : (year ?? yearFrom)} yearTo={yearFrom && yearTo ? yearTo : null}
                fuel={fuelType} transmission={transmission} carYear={year} submissionId={submissionId}
                colors={colors} wide={wide} />
            ) : null}
            <View style={styles.advisory} testID="live-listings-advisory">
              <Ionicons name="information-circle-outline" size={16} color={colors.textSecondary} style={{ marginTop: 1 }} />
              <Text style={styles.advisoryTxt}>
                {tab.advisory} Go through the listings carefully before drawing a conclusion.
              </Text>
            </View>
          </Scroller>
        </View>
      </View>
    </PopupModal>
  );
}

export default LiveListingsModal;

const makeStyles = (colors: any, wide: boolean) =>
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
      maxWidth: wide ? 980 : 720,
      maxHeight: "94%",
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
      flexDirection: "row",
      gap: 8,
      paddingVertical: wide ? 12 : 9,
      paddingHorizontal: 8,
      borderRadius: radius.md,
      borderWidth: 1,
      borderBottomWidth: 3,
      borderColor: colors.border,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: colors.paper,
    },
    brandTabActive: {
      backgroundColor: colors.primary + "14",
      borderColor: colors.primary,
    },
    tabLogo: {
      width: wide ? 26 : 20,
      height: wide ? 26 : 20,
      borderRadius: 5,
      backgroundColor: "#FFFFFF",
    },
    tabLogoPhone: { width: 28, height: 28, borderRadius: 6 },
    brandTabTxt: {
      color: colors.textSecondary,
      fontSize: 12,
      fontWeight: "800",
      letterSpacing: 0.2,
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
