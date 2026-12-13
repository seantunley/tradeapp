import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, ScrollView, KeyboardAvoidingView, Platform } from "react-native";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import WheelPicker from "@/src/components/WheelPicker";
import MonthYearPicker from "@/src/components/MonthYearPicker";
import { useSubmitVehicle } from "@/src/features/submit/useSubmitVehicle";
import { SubmitReconditioning } from "@/src/features/submit/sections/SubmitReconditioning";
import { SubmitCondition } from "@/src/features/submit/sections/SubmitCondition";
import { SubmitVehicleDetails } from "@/src/features/submit/sections/SubmitVehicleDetails";
import { SubmitVehicleIdentity } from "@/src/features/submit/sections/SubmitVehicleIdentity";
import { SubmitModals } from "@/src/features/submit/sections/SubmitModals";
import { SubmitDealershipPicker } from "@/src/features/groups/DealershipSwitcher";
import { useAuth } from "@/src/context/AuthContext";
import { SubmitRedesign } from "@/src/redesign/submit/SubmitRedesign";

/** Dealers get the Car Feed four-step Submit (#622: the only dealer UI); an admin on a phone or narrow web keeps the form. */
export default function SubmitEntry() {
  const { user } = useAuth();
  return user?.role === "dealer" ? <SubmitRedesign /> : <SubmitVehicle />;
}

function SubmitVehicle() {
  const view = useSubmitVehicle();
  const {
    styles,
    resubmitFromId,
    loadedDraftId,
    savingDraft,
    lastServiceDate,
    setLastServiceDate,
    setDatePickerOpen,
    router,
    handleResetPress,
    colors,
    tabBarHeight,
    wheelField,
    wheelProps,
    setWheelField,
    datePickerOpen,
  } = view;
  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <SubmitDealershipPicker />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <View style={styles.header}>
          <TouchableOpacity onPress={() => router.back()} accessibilityRole="button" accessibilityLabel="Back"><Ionicons name="chevron-back" size={22} color={colors.text} /></TouchableOpacity>
          <Text style={styles.headerTitle}>
            {resubmitFromId
              ? "EDIT & RE-SUBMIT"
              : loadedDraftId ? "EDITING DRAFT" : "SUBMIT VEHICLE"}
          </Text>
          <TouchableOpacity
            testID="reset-submission-button"
            onPress={handleResetPress}
            disabled={savingDraft}
            style={{ padding: 6 }}
            accessibilityLabel="Reset or save draft"
          >
            {savingDraft ? (
              <TradeAppLoading color={colors.text} size="small" />
            ) : (
              <Ionicons name="refresh-outline" size={20} color={colors.text} />
            )}
          </TouchableOpacity>
        </View>

        <ScrollView contentContainerStyle={[styles.scroll, { paddingBottom: tabBarHeight + 40 }]} keyboardShouldPersistTaps="handled">
          <SubmitVehicleIdentity view={view} />

          <SubmitVehicleDetails view={view} />

          <SubmitCondition view={view} />

          <SubmitReconditioning view={view} />
        </ScrollView>
      </KeyboardAvoidingView>

      <WheelPicker
        visible={wheelField != null}
        title={wheelProps.title}
        options={wheelProps.options}
        value={wheelProps.value}
        onSelect={wheelProps.onSelect}
        onClose={() => setWheelField(null)}
        formatter={wheelProps.formatter}
        testID={`wheel-${wheelField ?? "none"}`}
      />

      <MonthYearPicker
        visible={datePickerOpen}
        value={lastServiceDate || null}
        onSelect={(iso) => setLastServiceDate(iso)}
        onClose={() => setDatePickerOpen(false)}
      />

      {/* Post-submit confirmation modal — cross-platform replacement
          for `Alert.alert` (a no-op on react-native-web). Navigation
          now fires from the OK handler (not from performSubmit) to
          avoid a native-iOS modal-present vs. tab-switch race that
          intermittently stranded the dealer with an unresponsive OK
          button. */}
      <SubmitModals view={view} />
    </SafeAreaView>
  );
}
