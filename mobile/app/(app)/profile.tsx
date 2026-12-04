import { View, Text, ScrollView } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { spacing, BRAND } from "@/src/theme";
import BrandLogo from "@/src/components/BrandLogo";
import { useAuth } from "@/src/context/AuthContext";
import { useProfile } from "@/src/features/profile/useProfile";
import { ProfileModals } from "@/src/features/profile/ProfileModals";
import { ProfilePhone } from "@/src/features/profile/sections/ProfilePhone";
import { ProfileDesktop } from "@/src/features/profile/sections/ProfileDesktop";
import { REDESIGN } from "@/src/redesign/tokens";
import { ProfileRedesign } from "@/src/redesign/profile/ProfileRedesign";

/** Dealer portal redesign (#211): dealers get the new Profile (#3a) when the flag is on; everyone else today's screen. */
export default function ProfileEntry() {
  const { user } = useAuth();
  return REDESIGN && user?.role === "dealer" ? <ProfileRedesign /> : <Profile />;
}

function Profile() {
  const view = useProfile();
  const { user, styles, tabBarHeight, isDesktopDealer } = view;
  if (!user) return null;
  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <Text style={styles.headerTitle}>Profile</Text>
          <Text style={styles.brandTag}>{BRAND.name}</Text>
        </View>
        <BrandLogo size="sm" linkToHome />
      </View>
      <ScrollView contentContainerStyle={[styles.scroll, { paddingBottom: tabBarHeight + spacing.md }]}>
        {/* Desktop dealer layout (viewport ≥ 1024 px, dealers only); native, narrow web and admin get the single column. */}
        {isDesktopDealer && user.role === "dealer" ? <ProfileDesktop view={view} /> : <ProfilePhone view={view} />}
      </ScrollView>
      <ProfileModals view={view} />
    </SafeAreaView>
  );
}
