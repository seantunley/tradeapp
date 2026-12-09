import { useScreenPerformance } from "@/src/utils/useScreenPerformance";
import { useEffect, useRef } from "react";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, ActivityIndicator, Platform, UIManager } from "react-native";
import { toast } from "@/src/components/feedback/toast";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { spacing, radius } from "@/src/theme";
import { openGuardedPdf } from "@/src/utils/guardedPdf";
import BrandLogo from "@/src/components/BrandLogo";
import { useVehicleDetail, deriveVehicleDetailView } from "@/src/features/vehicle/useVehicleDetail";
import { VehicleDetailMobile } from "@/src/features/vehicle/VehicleDetailMobile";
import { Redirect, useLocalSearchParams } from "expo-router";
import { useAuth } from "@/src/context/AuthContext";
import { VehicleRedesign } from "@/src/redesign/vehicle/VehicleRedesign";
import { CarUnavailable } from "@/src/redesign/vehicle/CarUnavailable";
import { useReadScope, useSessionOwnerPreview } from "@/src/redesign/useSessionLists";
import { Page, PageHead } from "@/src/redesign/Page";
import { Back, Callout } from "@/src/redesign/ui";


// LayoutAnimation is opt-in on Android — enable it once at module load
// so the collapsible section animations feel smooth on all platforms.
if (Platform.OS === "android" && UIManager?.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

/** The last good snapshot of an expired car as a PDF (the backend stamps "SUBMISSION EXPIRED" on page 1), through the
 *  shared guarded delivery (src/utils/guardedPdf, #626 review): the session and acting dealership as apiFetch sends
 *  them, PDF only, dropped once this screen or the session moves on, and the phone's copy in its own folder, cleaned
 *  up. Called from the press. */
function downloadSnapshot(id: string, isCurrent: () => boolean) {
  void openGuardedPdf(`/api/submissions/${encodeURIComponent(id)}/valuation.pdf`, `TradeAPP_Trust_Report_${id}_expired.pdf`,
    "download", { isCurrent, title: "Archived Trust Report" })
    .catch((err) => { if (isCurrent()) toast.error("Couldn't download the PDF", err); });
}

/**
 * A car. Dealers get the Car Feed pages only (#621, #622): the owning dealership its car (VehicleRedesign), any other
 * dealer the covering dealer's car page at /cover/{id}. The classic page below is the admins' alone.
 * A cover link (?cover=1) takes a cover agent to the cover page without any owner-side read; when the car turns out to
 * be their own, the cover endpoint says so and that page opens it here as theirs, without the flag. Someone who isn't
 * a cover agent can't use a cover page, so the link opens here: their own car as theirs, anyone else's is refused by
 * the server (#626 review).
 */
export default function VehicleDetail() {
  const { user, loading } = useAuth();
  const { id, cover } = useLocalSearchParams<{ id: string; cover?: string }>();
  const { scope } = useReadScope();
  if (loading && !user) return null; // a cold link waits for the account: nothing is read or redirected before it
  // Only a cover agent can use a cover page: anyone else on a cover link is, if anything, the car's owner (#626 review).
  const coverAgent = !!(user?.is_cover_agent ?? user?.is_pricing_agent);
  if (user && user.role !== "admin" && coverAgent && (cover === "1" || cover === "true")) return <Redirect href={`/cover/${id}` as never} />;
  // One screen per user, acting dealership and car: a download or late answer for one car never lands on another.
  return <VehicleDetailScreen key={`${scope}|${id}`} />;
}

function VehicleDetailScreen() {
  const vm = useVehicleDetail();
  useScreenPerformance("vehicle", !vm.loading && !!vm.sub, !!vm.loadError || vm.expired);
  const preview = useSessionOwnerPreview(vm.id ?? null);
  const { invalidate } = preview;
  useEffect(() => { if (vm.expired || vm.loadError) invalidate(); }, [vm.expired, vm.loadError, invalidate]);
  const alive = useRef(true); // a snapshot download answers only while this screen is open
  useEffect(() => () => { alive.current = false; }, []);
  const isCurrent = () => alive.current;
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
  } = vm;
  if (loading || !sub) {
    // Dealers: the Car Feed versions (#621); the snapshot download is the same one.
    if (!vm.isAdmin && (expired || loadError)) {
      return <CarUnavailable expired={!!expired} error={loadError || null} onBack={() => router.back()}
        onRetry={() => { setLoading(true); loadSub(); }} onDownload={() => downloadSnapshot(id, isCurrent)} onResubmit={() => router.push("/(app)/submit" as any)} />;
    }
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
                onPress={() => downloadSnapshot(id, isCurrent)}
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
    if (preview.enabled && !vm.isCoverMode) {
      const p = preview.snapshot?.value.submission;
      return <Page testID="owner-preview-shell" head={false}>
        <Back label="Back" onPress={() => router.back()} />
        <PageHead title={p ? [p.year_registered ?? p.year_of_production, p.make_name, p.model_name].filter(Boolean).join(" ") || "Vehicle" : "Vehicle"}
          sub={p?.reference ?? undefined} />
        <Callout tone="dim" lead="Checking current vehicle details">Actions, prices and reports will be available once the authorized record has loaded.</Callout>
      </Page>;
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
  // Admins on a phone or narrow web (#622): a wide web admin always gets the cockpit (AdminShell), never this route.
  return <VehicleDetailMobile view={view} />;
}

