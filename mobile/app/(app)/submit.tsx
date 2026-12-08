import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, ScrollView, ActivityIndicator, KeyboardAvoidingView, Platform } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import WheelPicker from "@/src/components/WheelPicker";
import MonthYearPicker from "@/src/components/MonthYearPicker";
import { type PhotoKey } from "@/src/features/submit/options";
import { WebDesktopSubmit } from "@/src/features/submit/WebDesktopSubmit";
import { useSubmitVehicle } from "@/src/features/submit/useSubmitVehicle";
import { SubmitReconditioning } from "@/src/features/submit/sections/SubmitReconditioning";
import { SubmitCondition } from "@/src/features/submit/sections/SubmitCondition";
import { SubmitVehicleDetails } from "@/src/features/submit/sections/SubmitVehicleDetails";
import { SubmitVehicleIdentity } from "@/src/features/submit/sections/SubmitVehicleIdentity";
import { SubmitModals } from "@/src/features/submit/sections/SubmitModals";
import { SubmitDealershipPicker } from "@/src/features/groups/DealershipSwitcher";
import { REDESIGN } from "@/src/redesign/tokens";
import { SubmitRedesign } from "@/src/redesign/submit/SubmitRedesign";

/** Dealer portal redesign (#211): the four-step Submit while the flag is on; today's form otherwise. */
export default function SubmitEntry() {
  return REDESIGN ? <SubmitRedesign /> : <SubmitVehicle />;
}

function SubmitVehicle() {
  const view = useSubmitVehicle();
  const {
    styles,
    isWebDesktop,
    make,
    fuelType,
    yearOfProduction,
    transmission,
    model,
    derivative,
    yearRegistered,
    colour,
    mileage,
    vin,
    engineNo,
    unseen,
    manualEntry,
    mechanicalRating,
    cosmeticRating,
    interiorRating,
    historyRating,
    serviceHistory,
    lastServiceDate,
    lastServiceMileage,
    factoryWarrantyStatus,
    maintenancePlanStatus,
    servicePlanStatus,
    photos,
    paintEvidence,
    paintQuality,
    accidentDamage,
    accidentTypes,
    reconItems,
    reconTotal,
    submitting,
    savingDraft,
    error,
    loadedDraftId,
    resubmitFromId,
    webScanning,
    webScanError,
    licenseDiskInfo,
    manualLicenseNumber,
    derivativeMmCode,
    setMileage,
    setMechanicalRating,
    setCosmeticRating,
    setInteriorRating,
    setHistoryRating,
    setLastServiceDate,
    setLastServiceMileage,
    setFactoryWarrantyStatus,
    setMaintenancePlanStatus,
    setServicePlanStatus,
    setPaintEvidence,
    setPaintQuality,
    setAccidentDamage,
    setAccidentTypes,
    setUnseen,
    setManualEntry,
    setDatePickerOpen,
    setManualLicenseNumber,
    router,
    openWheel,
    pickPhoto,
    setPhotos,
    addReconItem,
    updateReconItem,
    removeReconItem,
    addReconPhoto,
    removeReconPhoto,
    handleSubmit,
    handleResetPress,
    handleWebDesktopScan,
    handleDroppedLicenseFile,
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
      {isWebDesktop ? (
        <WebDesktopSubmit
          state={{
            make, fuelType, yearOfProduction, transmission, model, derivative,
            yearRegistered, colour, mileage, vin, engineNo,
            unseen, manualEntry,
            mechanicalRating, cosmeticRating, interiorRating, historyRating,
            serviceHistory, lastServiceDate, lastServiceMileage,
            factoryWarrantyStatus, maintenancePlanStatus, servicePlanStatus,
            photos, paintEvidence, paintQuality, accidentDamage, accidentTypes,
            reconItems, reconTotal,
            submitting, savingDraft, error,
            loadedDraftId, resubmitFromId,
            webScanning, webScanError,
            licenseDiskInfo,
            manualLicenseNumber,
            derivativeMmCode,
          }}
          setters={{
            setMileage, setMechanicalRating, setCosmeticRating,
            setInteriorRating, setHistoryRating,
            setLastServiceDate, setLastServiceMileage,
            setFactoryWarrantyStatus, setMaintenancePlanStatus,
            setServicePlanStatus, setPaintEvidence, setPaintQuality,
            setAccidentDamage, setAccidentTypes, setUnseen,
            setManualEntry, setDatePickerOpen,
            setManualLicenseNumber,
          }}
          actions={{
            router, openWheel, pickPhoto, removePhoto: (k: PhotoKey) =>
              setPhotos((p) => ({ ...p, [k]: "" })),
            addReconItem, updateReconItem, removeReconItem,
            addReconPhoto, removeReconPhoto,
            handleSubmit, handleResetPress,
            onScanPress: handleWebDesktopScan,
            onDroppedImageFile: handleDroppedLicenseFile,
          }}
          colors={colors}
        />
      ) : (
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
              <ActivityIndicator color={colors.text} size="small" />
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
      )}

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

