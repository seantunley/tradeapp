import { REDESIGN } from "@/src/redesign/tokens";
import { HomeRedesign } from "@/src/redesign/home/HomeRedesign";
import { useAuth } from "@/src/context/AuthContext";
import { Pressable } from "@/src/components/HapticButtons";
import { View, Text, StyleSheet, ScrollView, Image, Platform } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";
import { VideoView } from "expo-video";
import TradeAppWordmark from "@/src/components/TradeAppWordmark";
import { LinearGradient } from "expo-linear-gradient";
import AppIconTile from "@/src/components/home/AppIconTile";
import HeroAdRotator from "@/src/components/web/HeroAdRotator";
import IndustryNewsTicker from "@/src/components/web/IndustryNewsTicker";
import LiveSubmissionsTicker from "@/src/components/web/LiveSubmissionsTicker";
import TuValuesGuideModal from "@/src/components/home/TuValuesGuideModal";
import { spacing } from "@/src/theme";
import { webHomeStyles } from "@/src/features/home/styles";
import { FlipTile } from "@/src/features/home/FlipTiles";
import { useHomeScreen } from "@/src/features/home/useHomeScreen";
import { HomeRewardsAndMore } from "@/src/features/home/sections/HomeRewardsAndMore";
import { HomeTilesAndDeals } from "@/src/features/home/sections/HomeTilesAndDeals";
import { HomeHeroAndActions } from "@/src/features/home/sections/HomeHeroAndActions";
import { HomeWeb } from "@/src/features/home/sections/HomeWeb";

/** Dealer portal redesign (#211): dealers get the new Home when the flag is on; everyone else today's screen. */
export default function HomeEntry() {
  const { user } = useAuth();
  return REDESIGN && user?.role === "dealer" ? <HomeRedesign /> : <HomeScreen />;
}

function HomeScreen() {
  const view = useHomeScreen();
  const {
    isWebDealerWide,
    setTuGuideOpen,
    tuGuideOpen,
    styles,
    isNativeMobile,
    NATIVE_PALETTE,
    insets,
  } = view;
  if (isWebDealerWide) {

    return (
      <HomeWeb view={view} />
    );
  }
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

