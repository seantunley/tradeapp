import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, ActivityIndicator, Platform, UIManager } from "react-native";
import { toast } from "@/src/components/feedback/toast";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import * as WebBrowser from "expo-web-browser";
import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";
import { spacing, radius } from "@/src/theme";
import { storage } from "@/src/utils/storage";
import { TOKEN_KEY } from "@/src/api";
import BrandLogo from "@/src/components/BrandLogo";
import { useVehicleDetail, deriveVehicleDetailView } from "@/src/features/vehicle/useVehicleDetail";
import { VehicleDetailDesktop } from "@/src/features/vehicle/VehicleDetailDesktop";
import { VehicleDetailMobile } from "@/src/features/vehicle/VehicleDetailMobile";
import { Redirect, useLocalSearchParams } from "expo-router";
import { useAuth } from "@/src/context/AuthContext";
import { VehicleRedesign } from "@/src/redesign/vehicle/VehicleRedesign";


// LayoutAnimation is opt-in on Android — enable it once at module load
// so the collapsible section animations feel smooth on all platforms.
if (Platform.OS === "android" && UIManager?.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

/**
 * A car. Dealers get the Car Feed pages only (#621, #622): the owning dealership its car (VehicleRedesign), any other
 * dealer the covering dealer's car page at /cover/{id}. The classic page below is the admins' alone.
 */
export default function VehicleDetail() {
  const { user } = useAuth();
  const { id, cover } = useLocalSearchParams<{ id: string; cover?: string }>();
  if (user && user.role !== "admin" && (cover === "1" || cover === "true")) return <Redirect href={`/cover/${id}` as never} />;
  return <VehicleDetailScreen />;
}

function VehicleDetailScreen() {
  const vm = useVehicleDetail();
  const {
    loading,
    sub,
    expired,
    styles,
    router,
    colors,
    id,
    loadError,
    setLoading,
    loadSub,
    _winWidth,
  } = vm;
  if (loading || !sub) {
    // "Expired" branch — sub was fetched and came back 404 (retention
    // window elapsed / archived). Show a friendly notice instead of
    // silently redirecting or leaving the previously-viewed vehicle
    // stuck on screen.
    if (expired) {
      return (
        <SafeAreaView style={styles.safe} edges={["top"]}>
          <View style={styles.header}>
            <TouchableOpacity onPress={() => router.back()} style={styles.backBtn} accessibilityRole="button" accessibilityLabel="Back">
              <Ionicons name="chevron-back" size={24} color={colors.text} />
            </TouchableOpacity>
            <Text style={styles.headerTitle} numberOfLines={1}>Submission expired</Text>
            <BrandLogo size="xs" linkToHome />
          </View>
          <View style={[styles.center, { padding: spacing.lg, gap: spacing.md }]} testID="submission-expired-state">
            <Ionicons name="time-outline" size={44} color={colors.textDisabled} />
            <Text style={{ color: colors.text, fontSize: 18, fontWeight: "800", textAlign: "center" }}>
              This submission has expired
            </Text>
            <Text style={{ color: colors.textSecondary, fontSize: 13, textAlign: "center", lineHeight: 19, maxWidth: 420 }}>
              The record is no longer available — its retention window
              has elapsed or it was archived by an admin. To view an
              updated valuation, please re-submit the vehicle.
            </Text>
            <View style={{ flexDirection: "row", gap: spacing.sm, marginTop: spacing.sm, flexWrap: "wrap", justifyContent: "center" }}>
              <TouchableOpacity
                testID="expired-download-pdf"
                onPress={async () => {
                  // Download the last-known-good snapshot. The backend
                  // stamps a red "SUBMISSION EXPIRED" banner on page 1
                  // so the dealer never mistakes this for a live doc.
                  try {
                    // IMPORTANT: auth tokens are written via
                    // `storage.secureSet` (Keychain / SecureStore).
                    // Reading with `getItem` (AsyncStorage) returns
                    // null and the request goes out unauthenticated →
                    // the backend rejects it with 401. Always use
                    // `secureGet` for TOKEN_KEY.
                    const token = await storage.secureGet<string>(TOKEN_KEY, "");
                    const base = process.env.EXPO_PUBLIC_BACKEND_URL || "";
                    const fetchUrl = `${base}/api/submissions/${id}/valuation.pdf`;
                    const res = await fetch(fetchUrl, {
                      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
                    });
                    if (!res.ok) throw new Error(`Server returned ${res.status}`);
                    const blob = await res.blob();
                    if (Platform.OS === "web") {
                      const dl = URL.createObjectURL(blob);
                      const a = globalThis.document?.createElement?.("a");
                      if (a) {
                        a.href = dl;
                        a.download = `TradeAPP_Trust_Report_${id}_expired.pdf`;
                        a.click();
                        setTimeout(() => URL.revokeObjectURL(dl), 60_000);
                      }
                    } else {
                      // Native: write the blob to the cache dir as a
                      // real .pdf and hand it to the OS viewer / share
                      // sheet. We can't rely on `Linking.openURL` for
                      // the raw API URL because it wouldn't carry the
                      // Authorization header.
                      const b64: string = await new Promise((resolve, reject) => {
                        const reader = new FileReader();
                        reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
                        reader.onerror = () => reject(reader.error);
                        reader.readAsDataURL(blob);
                      });
                      const path = `${FileSystem.cacheDirectory}TradeAPP_Trust_Report_${id}_expired.pdf`;
                      await FileSystem.writeAsStringAsync(path, b64, { encoding: FileSystem.EncodingType.Base64 });
                      // iOS `WebBrowser.openBrowserAsync` refuses
                      // file:// URLs ("The provided URL is not valid").
                      // Route through expo-sharing for an inline PDF
                      // preview + native save/print/mail options.
                      const canShare = await Sharing.isAvailableAsync();
                      if (canShare) {
                        await Sharing.shareAsync(path, {
                          mimeType: "application/pdf",
                          dialogTitle: "Archived Trust Report",
                          UTI: "com.adobe.pdf",
                        });
                      } else {
                        await WebBrowser.openBrowserAsync(path);
                      }
                    }
                  } catch (err: any) {
                    toast.error("Couldn't download the PDF", err);
                  }
                }}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 8,
                  paddingHorizontal: 18,
                  paddingVertical: 10,
                  borderRadius: radius.sm,
                  borderWidth: 1,
                  borderColor: "#E31C24",
                }}
                accessibilityRole="button"
              >
                <View style={{ backgroundColor: "#E31C24", paddingHorizontal: 6, paddingVertical: 3, borderRadius: 4 }}>
                  <Text style={{ color: "#fff", fontSize: 10, fontWeight: "800", letterSpacing: 1 }}>PDF</Text>
                </View>
                <Text style={{ color: "#E31C24", fontWeight: "800" }}>Download snapshot</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => router.push("/(app)/submit" as any)}
                style={{ paddingHorizontal: 18, paddingVertical: 10, borderRadius: radius.sm, backgroundColor: colors.primary }}
                accessibilityRole="button"
              >
                <Text style={{ color: colors.onPrimary, fontWeight: "800" }}>Re-submit vehicle</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => router.back()}
                style={{ paddingHorizontal: 18, paddingVertical: 10, borderRadius: radius.sm, borderWidth: 1, borderColor: colors.border }}
                accessibilityRole="button"
              >
                <Text style={{ color: colors.text, fontWeight: "700" }}>Go back</Text>
              </TouchableOpacity>
            </View>
          </View>
        </SafeAreaView>
      );
    }
    // Loading state OR "no submission yet" — split into a proper error
    // card when the initial load failed so the user gets a clear
    // "something went wrong" affordance with Retry + Back buttons
    // instead of getting silently bounced to the home screen.
    if (loadError) {
      return (
        <SafeAreaView style={styles.safe} edges={["top"]}>
          <View style={styles.header}>
            <TouchableOpacity onPress={() => router.back()} style={styles.backBtn} accessibilityRole="button" accessibilityLabel="Back">
              <Ionicons name="chevron-back" size={24} color={colors.text} />
            </TouchableOpacity>
            <Text style={styles.headerTitle} numberOfLines={1}>Vehicle</Text>
            <BrandLogo size="xs" linkToHome />
          </View>
          <View style={[styles.center, { padding: spacing.lg, gap: spacing.md }]}>
            <Ionicons name="alert-circle-outline" size={40} color={colors.textDisabled} />
            <Text style={{ color: colors.text, fontSize: 16, fontWeight: "800", textAlign: "center" }}>
              We couldn&apos;t load this vehicle
            </Text>
            <Text style={{ color: colors.textSecondary, fontSize: 13, textAlign: "center", lineHeight: 19 }}>
              {loadError}
            </Text>
            <View style={{ flexDirection: "row", gap: spacing.sm, marginTop: spacing.sm }}>
              <TouchableOpacity
                onPress={() => { setLoading(true); loadSub(); }}
                style={{ paddingHorizontal: 18, paddingVertical: 10, borderRadius: radius.sm, backgroundColor: colors.primary }}
              >
                <Text style={{ color: colors.onPrimary, fontWeight: "800" }}>Retry</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => router.back()}
                style={{ paddingHorizontal: 18, paddingVertical: 10, borderRadius: radius.sm, borderWidth: 1, borderColor: colors.border }}
              >
                <Text style={{ color: colors.text, fontWeight: "700" }}>Go back</Text>
              </TouchableOpacity>
            </View>
          </View>
        </SafeAreaView>
      );
    }
    return (
      <View style={styles.center}>
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }

  const view = deriveVehicleDetailView({ ...vm, sub });
  // Dealers: their own car in the Car Feed page; another dealership's car is the covering dealer's page (#621).
  if (!vm.isAdmin) return vm.isOwningDealer ? <VehicleRedesign view={view} /> : <Redirect href={`/cover/${id}` as never} />;
  if (Platform.OS === "web" && _winWidth >= 1024) return <VehicleDetailDesktop view={view} />;
  return <VehicleDetailMobile view={view} />;
}

