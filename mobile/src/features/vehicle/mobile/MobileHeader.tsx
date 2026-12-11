import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text } from "react-native";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { Ionicons } from "@expo/vector-icons";
import BrandLogo from "@/src/components/BrandLogo";
import type { VehicleDetailView } from "@/src/features/vehicle/useVehicleDetail";

/** Top bar with back and actions (phone). */
export function MobileHeader({ view }: { view: VehicleDetailView }) {
  const {
    styles,
    isCoverMode,
    router,
    from,
    colors,
    sub,
    isAdmin,
    handleDelete,
    deleting,
  } = view;
  return (
    <View style={styles.header}>
        <TouchableOpacity
          testID="detail-back-button"
          onPress={() => {
            // In cover-mode always route back to the Give Cover listing
            // (Cover given tab) — expo-router's `router.back()` on web
            // sometimes falls back to `/` when history is limited, which
            // felt like the app was "kicking" the pricing agent home.
            if (isCoverMode) {
              router.replace({ pathname: "/(app)/cover", params: { tab: "given" } });
              return;
            }
            // Aug 2026: callers now pass `?from=/(app)/submissions`
            // (or /history, /deal-outcomes) so the back button lands
            // on the exact list the user came from. This dodges the
            // tab-router quirk where `router.back()` on web-inside-a-
            // tab sometimes falls through to home.
            const fromParam = typeof from === "string" ? from : undefined;
            if (fromParam) {
              router.replace(fromParam as never);
              return;
            }
            // Legacy fallback for any old links / deep-links without
            // the `from` param — walk history if we have it, else
            // route to the dealer's submissions inbox.
            // @ts-ignore  — canGoBack is present at runtime on expo-router v3+
            const canGo = typeof router.canGoBack === "function" ? router.canGoBack() : true;
            if (canGo) {
              router.back();
            } else {
              router.replace("/(app)/submissions" as never);
            }
          }}
          style={styles.backBtn}
         accessibilityRole="button" accessibilityLabel="Back">
          <Ionicons name="chevron-back" size={24} color={colors.text} />
        </TouchableOpacity>
        <Text style={styles.headerTitle} numberOfLines={1}>
          {sub.reference ?? `${sub.year} ${sub.make_name}`}
        </Text>
        {isAdmin ? (
          <TouchableOpacity testID="delete-vehicle-button" onPress={handleDelete} disabled={deleting} style={styles.deleteBtn}>
            {deleting ? (
              <TradeAppLoading color={colors.danger} size="small" />
            ) : (
              <Ionicons name="trash-outline" size={22} color={colors.danger} />
            )}
          </TouchableOpacity>
        ) : (
          <BrandLogo size="xs" linkToHome />
        )}
      </View>
  );
}
