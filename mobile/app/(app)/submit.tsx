import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, ScrollView, TextInput, Image, ActivityIndicator, KeyboardAvoidingView, Platform, Modal } from "react-native";
import { PopupModal } from "@/src/components/PopupModal";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { spacing } from "@/src/theme";
import WheelPicker from "@/src/components/WheelPicker";
import MonthYearPicker, { formatIsoMonthYear } from "@/src/components/MonthYearPicker";
import { formatMoneyInput } from "@/src/utils/format";
import { type PhotoKey, PHOTO_ORDER, PAINT_QUALITY_OPTIONS, ACCIDENT_DAMAGE_OPTIONS, MAX_RECON_PHOTOS, ratingColor, ratingLabelFor } from "@/src/features/submit/options";
import { type WheelField, ManualTextField } from "@/src/features/submit/fields";
import { WebDesktopSubmit } from "@/src/features/submit/WebDesktopSubmit";
import { useSubmitVehicle } from "@/src/features/submit/useSubmitVehicle";
import { SubmitReconditioning } from "@/src/features/submit/sections/SubmitReconditioning";
import { SubmitCondition } from "@/src/features/submit/sections/SubmitCondition";
import { SubmitVehicleDetails } from "@/src/features/submit/sections/SubmitVehicleDetails";
import { SubmitVehicleIdentity } from "@/src/features/submit/sections/SubmitVehicleIdentity";
import { SubmitModals } from "@/src/features/submit/sections/SubmitModals";
import { SubmitDealershipPicker } from "@/src/features/groups/DealershipSwitcher";

export default function SubmitVehicle() {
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
    billingConfirmOpen,
    setBillingConfirmOpen,
    setBillingAckChecked,
    billingAckChecked,
    performSubmit,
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

      {/* Billing confirmation */}
      <PopupModal visible={billingConfirmOpen} transparent onRequestClose={() => setBillingConfirmOpen(false)}>
        <View style={styles.billBackdrop}>
          <View style={styles.billCard} testID="billing-confirm-modal">
            <View style={styles.billHeader}>
              <Ionicons name="cash-outline" size={22} color={colors.text} />
              <Text style={styles.billTitle}>CONFIRM SUBMISSION</Text>
            </View>
            <View style={{ padding: spacing.md }}>
              <View style={styles.billFeeBox}>
                <Text style={styles.billFeeAmount}>R50.00</Text>
                <Text style={styles.billFeeCaption}>per submission · incl. VAT</Text>
              </View>
              <Text style={styles.billNote}>Charged when you submit, whether or not TradeAPP makes an offer.</Text>
              <TouchableOpacity testID="billing-confirm-check" style={styles.billCheckRow} onPress={() => setBillingAckChecked((v) => !v)}>
                <View style={[styles.checkbox, billingAckChecked && styles.checkboxOn]}>{billingAckChecked ? <Ionicons name="checkmark" size={14} color={colors.onPrimary} /> : null}</View>
                <Text style={styles.checkText}>I agree to the R50 fee for this submission.</Text>
              </TouchableOpacity>
            </View>
            <View style={styles.billFooter}>
              <TouchableOpacity style={styles.billCancel} onPress={() => { setBillingConfirmOpen(false); setBillingAckChecked(false); }} testID="billing-confirm-cancel"><Text style={styles.billCancelText}>Cancel</Text></TouchableOpacity>
              <TouchableOpacity style={[styles.billOk, !billingAckChecked && { opacity: 0.4 }]} disabled={!billingAckChecked} onPress={() => { setBillingAckChecked(false); performSubmit(); }} testID="billing-confirm-submit">
                <Ionicons name="paper-plane" size={16} color={colors.onPrimary} />
                <Text style={styles.billOkText}>Confirm & Submit</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </PopupModal>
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

