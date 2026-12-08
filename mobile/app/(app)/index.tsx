import { HomeRedesign } from "@/src/redesign/home/HomeRedesign";
import { useAuth } from "@/src/context/AuthContext";
import { View, ScrollView } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import TuValuesGuideModal from "@/src/components/home/TuValuesGuideModal";
import { spacing } from "@/src/theme";
import { useHomeScreen } from "@/src/features/home/useHomeScreen";
import { HomeRewardsAndMore } from "@/src/features/home/sections/HomeRewardsAndMore";
import { HomeTilesAndDeals } from "@/src/features/home/sections/HomeTilesAndDeals";
import { HomeHeroAndActions } from "@/src/features/home/sections/HomeHeroAndActions";

/** Dealers get the Car Feed Home (#622: the only dealer UI); admins on a phone or narrow web keep their Home. */
export default function HomeEntry() {
  const { user } = useAuth();
  return user?.role === "dealer" ? <HomeRedesign /> : <HomeScreen />;
}

/** The admin Home (native and narrow web; the wide web admin has its own cockpit). */
function HomeScreen() {
  const view = useHomeScreen();
  const {
    setTuGuideOpen,
    tuGuideOpen,
    styles,
    isNativeMobile,
    NATIVE_PALETTE,
    insets,
  } = view;
  return (
    <SafeAreaView
      style={[
        styles.safe,
        isNativeMobile && { backgroundColor: NATIVE_PALETTE.bg },
      ]}
      edges={["top", "left", "right"]}
    >
      <ScrollView
        contentContainerStyle={[styles.scroll, { paddingBottom: insets + spacing.xl }]}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.pageMax}>
          <HomeHeroAndActions view={view} />

          <HomeTilesAndDeals view={view} />
          <HomeRewardsAndMore view={view} />
        </View>
      </ScrollView>
      <TuValuesGuideModal
        visible={tuGuideOpen}
        onClose={() => setTuGuideOpen(false)}
      />
    </SafeAreaView>
  );
}
