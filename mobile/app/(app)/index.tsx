import { View, ScrollView } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import TuValuesGuideModal from "@/src/components/home/TuValuesGuideModal";
import { useAuth } from "@/src/context/AuthContext";
import { spacing } from "@/src/theme";
import DealerHome from "@/src/features/home/DealerHome";
import { useHomeScreen } from "@/src/features/home/useHomeScreen";
import { HomeRewardsAndMore } from "@/src/features/home/sections/HomeRewardsAndMore";
import { HomeTilesAndDeals } from "@/src/features/home/sections/HomeTilesAndDeals";
import { HomeHeroAndActions } from "@/src/features/home/sections/HomeHeroAndActions";

/** Dealers get the refreshed Home (docs/design/ui-refresh.md); admins keep theirs (admin screens are out of scope). */
export default function HomeScreen() {
  const { user } = useAuth();
  return user?.role === "dealer" ? <DealerHome /> : <AdminHome />;
}

function AdminHome() {
  const view = useHomeScreen();
  const { setTuGuideOpen, tuGuideOpen, styles, isNativeMobile, NATIVE_PALETTE, insets } = view;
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
