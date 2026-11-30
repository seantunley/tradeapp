// -----------------------------------------------------------------------------
// CheckLiveListingsCard — Feb 2027 Change 13 + Change 16b.
//
// Compact bordered card on Vehicle Detail that lets the dealer jump
// into AutoTrader or WeBuyCars comparable-listings for the current
// vehicle. Two flex:1 app-icon-style tiles side by side; tapping
// either one opens the LiveListingsModal pre-selected to that brand.
//
// Change 16b (Feb 2027): the tile buttons were restyled from a flat
// rectangular logo stripe into iOS-Home-Screen-style app icons —
// large rounded-square mark + brand label beneath — so the row reads
// like "tap the brand's app to enter their site". The old flat
// logo assets at @/assets/brands/{autotrader,webuycars}.png are
// still used by the big "Open on brand.co.za" button inside each
// brand card; this card now uses the new app-icon variants.
// -----------------------------------------------------------------------------
import React from "react";
import { View, Text, Image, Platform, StyleSheet } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { spacing, radius } from "@/src/theme";
import type { LiveListingsBrand } from "@/src/components/vehicle/modals/LiveListingsModal";

const AUTOTRADER_APPICON = require("@/assets/brands/autotrader_appicon.png");
const WEBUYCARS_APPICON = require("@/assets/brands/webuycars_appicon.png");

export type CheckLiveListingsCardProps = {
  onOpen: (brand: LiveListingsBrand) => void;
  colors: any;
};

// Cars.co.za has no bundled app icon: a plain rounded mark with a car glyph stands in.
const TILES: { site: LiveListingsBrand; label: string; icon?: number }[] = [
  { site: "autotrader", label: "AutoTrader", icon: AUTOTRADER_APPICON },
  { site: "webuycars", label: "WeBuyCars", icon: WEBUYCARS_APPICON },
  { site: "carscoza", label: "Cars.co.za" },
];

export function CheckLiveListingsCard({ onOpen, colors }: CheckLiveListingsCardProps) {
  const styles = React.useMemo(() => makeStyles(colors), [colors]);

  return (
    <View style={styles.card} testID="check-live-listings-card">
      <Text style={styles.title}>Check Live Listings</Text>
      <View style={styles.row}>
        {TILES.map((t) => (
          <TouchableOpacity
            key={t.site}
            testID={`check-live-listings-${t.site}`}
            style={styles.tile}
            onPress={() => onOpen(t.site)}
            activeOpacity={0.85}
            accessibilityRole="button"
            accessibilityLabel={`Compare ${t.label} listings`}
          >
            <View style={styles.iconShadowWrap}>
              {t.icon ? (
                <Image source={t.icon} style={styles.appIcon} resizeMode="cover" />
              ) : (
                <View style={[styles.appIcon, styles.plainIcon]}>
                  <Ionicons name="car-sport" size={28} color="#FFFFFF" />
                </View>
              )}
            </View>
            <Text style={styles.brandLabel} numberOfLines={1}>{t.label}</Text>
          </TouchableOpacity>
        ))}
      </View>
    </View>
  );
}

export default CheckLiveListingsCard;

const APP_ICON_SIZE = 56; // three tiles fit a 360 px phone
const APP_ICON_RADIUS = Math.round(APP_ICON_SIZE * 0.22); // ~16

const makeStyles = (colors: any) =>
  StyleSheet.create({
    card: {
      marginTop: spacing.md,
      marginBottom: spacing.md,
      padding: spacing.md,
      borderRadius: radius.lg,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.card,
      gap: 12,
    },
    title: {
      color: colors.text,
      fontSize: 14,
      fontWeight: "900",
      letterSpacing: 0.4,
      textTransform: "uppercase",
    },
    row: {
      flexDirection: "row",
      gap: 8,
    },
    tile: {
      flex: 1,
      minHeight: 44,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.card,
      alignItems: "center",
      justifyContent: "center",
      paddingHorizontal: 6,
      paddingVertical: 14,
      gap: 8,
    },
    // Shadow wrapper on a separate View so the icon's rounded-square
    // mask stays visually crisp (shadows + overflow:hidden on the same
    // node clip the shadow). On RN Web we fall back to a boxShadow
    // string, since the native RN shadow* props don't render.
    iconShadowWrap: {
      width: APP_ICON_SIZE,
      height: APP_ICON_SIZE,
      borderRadius: APP_ICON_RADIUS,
      backgroundColor: "transparent",
      ...Platform.select({
        ios: {
          shadowColor: "#000",
          shadowOffset: { width: 0, height: 4 },
          shadowOpacity: 0.25,
          shadowRadius: 8,
        },
        android: {
          elevation: 4,
        },
        web: {
          // RN Web honours boxShadow as a style prop via the shim.
          boxShadow: "0px 4px 8px rgba(0,0,0,0.25)" as any,
        } as any,
      }),
    },
    appIcon: {
      width: APP_ICON_SIZE,
      height: APP_ICON_SIZE,
      borderRadius: APP_ICON_RADIUS,
    },
    plainIcon: {
      backgroundColor: "#1F6FEB",
      alignItems: "center",
      justifyContent: "center",
    },
    brandLabel: {
      color: colors.text,
      opacity: 0.9,
      fontSize: 11,
      fontWeight: "900",
      letterSpacing: 0.3,
      textTransform: "uppercase",
      textAlign: "center",
    },
  });
