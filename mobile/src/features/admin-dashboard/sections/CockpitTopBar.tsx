import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, Image } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { BRAND } from "@/src/theme";
import type { WebAdminDashboardVM } from "@/src/features/admin-dashboard/useWebAdminDashboard";

/** Top bar: view switch, theme and sign-out. */
export function CockpitTopBar({ screen, onLogout }: { screen: WebAdminDashboardVM; onLogout: () => void }) {
  const {
    styles,
    themeMode,
    view,
    setView,
    colors,
    todayLabel,
    avatarInitials,
  } = screen;
  return (
    <View style={styles.topbar}>
        <View style={styles.topbarLeft}>
          <Image
            source={themeMode === "light" ? BRAND.logoLight : BRAND.logo}
            style={styles.logo}
            resizeMode="contain"
            accessibilityLabel="TradeAPP"
          />
          <View style={styles.divider} />
          <Text style={styles.topbarSub}>ADMIN COCKPIT</Text>
          <View style={{ width: 12 }} />
          <View style={styles.viewSwitch}>
            <TouchableOpacity
              testID="cockpit-view-home"
              style={[styles.viewBtn, view === "home" && styles.viewBtnActive]}
              onPress={() => setView("home")}
            >
              <Ionicons name="home" size={14} color={view === "home" ? "#111111" : colors.text} />
              <Text style={[styles.viewBtnText, view === "home" && styles.viewBtnTextActive]}>
                Home
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              testID="cockpit-view-submissions"
              style={[styles.viewBtn, view === "submissions" && styles.viewBtnActive]}
              onPress={() => setView("submissions")}
            >
              <Ionicons name="list" size={14} color={view === "submissions" ? "#111111" : colors.text} />
              <Text style={[styles.viewBtnText, view === "submissions" && styles.viewBtnTextActive]}>
                Submissions
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              testID="cockpit-view-dealers"
              style={[styles.viewBtn, view === "dealers" && styles.viewBtnActive]}
              onPress={() => setView("dealers")}
            >
              <Ionicons name="people" size={14} color={view === "dealers" ? "#111111" : colors.text} />
              <Text style={[styles.viewBtnText, view === "dealers" && styles.viewBtnTextActive]}>
                Dealers
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              testID="cockpit-view-billing"
              style={[styles.viewBtn, view === "billing" && styles.viewBtnActive]}
              onPress={() => setView("billing")}
            >
              <Ionicons name="cash" size={14} color={view === "billing" ? "#111111" : colors.text} />
              <Text style={[styles.viewBtnText, view === "billing" && styles.viewBtnTextActive]}>
                Billing
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              testID="cockpit-view-rewards"
              style={[styles.viewBtn, view === "rewards" && styles.viewBtnActive]}
              onPress={() => setView("rewards")}
            >
              <Ionicons name="gift" size={14} color={view === "rewards" ? "#111111" : colors.text} />
              <Text style={[styles.viewBtnText, view === "rewards" && styles.viewBtnTextActive]}>
                Rewards
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              testID="cockpit-view-ads"
              style={[styles.viewBtn, view === "ads" && styles.viewBtnActive]}
              onPress={() => setView("ads")}
            >
              <Ionicons name="megaphone" size={14} color={view === "ads" ? "#111111" : colors.text} />
              <Text style={[styles.viewBtnText, view === "ads" && styles.viewBtnTextActive]}>
                Advertising
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              testID="cockpit-view-catalogue"
              style={[styles.viewBtn, view === "catalogue" && styles.viewBtnActive]}
              onPress={() => setView("catalogue")}
            >
              <Ionicons name="car-sport" size={14} color={view === "catalogue" ? "#111111" : colors.text} />
              <Text style={[styles.viewBtnText, view === "catalogue" && styles.viewBtnTextActive]}>
                Catalogue
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              testID="cockpit-view-partner-api"
              style={[styles.viewBtn, view === "partner-api" && styles.viewBtnActive]}
              onPress={() => setView("partner-api")}
            >
              <Ionicons name="git-network" size={14} color={view === "partner-api" ? "#111111" : colors.text} />
              <Text style={[styles.viewBtnText, view === "partner-api" && styles.viewBtnTextActive]}>
                Partner API
              </Text>
            </TouchableOpacity>
          </View>
        </View>
        <View style={styles.topbarRight}>
          <Text testID="cockpit-home-date-topbar" style={styles.topbarDate}>{todayLabel}</Text>
          <View testID="cockpit-home-avatar" style={styles.topbarAvatar}>
            <Text style={styles.topbarAvatarText}>{avatarInitials}</Text>
          </View>
          <TouchableOpacity testID="admin-logout" style={styles.iconBtn} onPress={onLogout} accessibilityRole="button" accessibilityLabel="Log out">
            <Ionicons name="log-out-outline" size={18} color={colors.danger} />
          </TouchableOpacity>
        </View>
      </View>
  );
}
