import { View, Text, ScrollView } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { spacing, BRAND } from "@/src/theme";
import BrandLogo from "@/src/components/BrandLogo";
import { useAuth } from "@/src/context/AuthContext";
import { useProfile } from "@/src/features/profile/useProfile";
import { ProfileModals } from "@/src/features/profile/ProfileModals";
import { ProfilePhone } from "@/src/features/profile/sections/ProfilePhone";
import { ProfileRedesign } from "@/src/redesign/profile/ProfileRedesign";

/** Dealers get the Car Feed Profile (#3a; #622: the only dealer UI); admins on a phone or narrow web keep theirs. */
export default function ProfileEntry() {
  const { user } = useAuth();
  return user?.role === "dealer" ? <ProfileRedesign /> : <Profile />;
}

function Profile() {
  const view = useProfile();
  const { user, styles, tabBarHeight } = view;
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
        <ProfilePhone view={view} />
      </ScrollView>
      <ProfileModals view={view} />
    </SafeAreaView>
  );
}
