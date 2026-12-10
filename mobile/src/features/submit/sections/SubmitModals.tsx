import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, Modal } from "react-native";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { PopupModal } from "@/src/components/PopupModal";
import { Ionicons } from "@expo/vector-icons";
import { spacing } from "@/src/theme";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";

/** The submitted confirmation and the reset prompt. */
export function SubmitModals({ view }: { view: SubmitVehicleVM }) {
  const {
    styles,
    savingDraft,
    router,
    colors,
    submittedModalOpen,
    setSubmittedModalOpen,
    setSubmittedReference,
    submittedReference,
    resetPromptOpen,
    setResetPromptOpen,
    confirmHardReset,
    saveAsDraft,
  } = view;
  return (
    <>
      <PopupModal
        visible={submittedModalOpen}
        transparent
        onRequestClose={() => {
          // Android back-button / RN-Web ESC: perform the same
          // close-then-navigate as the OK button so the dealer never
          // gets stranded on the Submit tab with a cleared form.
          setSubmittedModalOpen(false);
          setSubmittedReference(null);
          router.replace("/(app)/history");
        }}
      >
        <View style={styles.billBackdrop}>
          <View style={styles.billCard} testID="submitted-confirm-modal">
            <View style={styles.billHeader}>
              <Ionicons name="checkmark-circle" size={22} color="#059669" />
              <Text style={styles.billTitle}>VEHICLE SUBMITTED</Text>
            </View>
            <View style={{ padding: spacing.md }}>
              <Text style={styles.billNote}>
                {submittedReference
                  ? `Your submission ${submittedReference} was received and is now visible under My Evaluations. TradeAPP will price it and notify you when the offer is ready.`
                  : "Your submission was received and is now visible under My Evaluations. TradeAPP will price it and notify you when the offer is ready."}
              </Text>
            </View>
            <View style={styles.billFooter}>
              <TouchableOpacity
                style={styles.billOk}
                onPress={() => {
                  // Nov 2026 P1 fix: close modal state FIRST (sync),
                  // then route to the History tab where the dealer can
                  // see their new submission. history.tsx re-fetches on
                  // focus via useFocusEffect, so no cache invalidation
                  // is required. Navigating here (not in performSubmit)
                  // eliminates the race against the native-iOS modal.
                  setSubmittedModalOpen(false);
                  setSubmittedReference(null);
                  router.replace("/(app)/history");
                }}
                testID="submitted-confirm-ok"
              >
                <Ionicons name="checkmark" size={16} color={colors.onPrimary} />
                <Text style={styles.billOkText}>OK</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </PopupModal>
      <PopupModal
        visible={resetPromptOpen}
        transparent
        onRequestClose={() => setResetPromptOpen(false)}
      >
        <View style={styles.resetBackdrop}>
          <View style={styles.resetCard} testID="reset-prompt-modal">
            <View style={styles.resetHeader}>
              <Ionicons name="refresh-circle-outline" size={22} color={colors.text} />
              <Text style={styles.resetTitle}>RESET SUBMISSION?</Text>
            </View>
            <View style={{ padding: spacing.md }}>
              <Text style={styles.resetBody}>
                Would you like to save your progress as a draft so you can come back to it later, or discard everything and start again?
              </Text>
            </View>
            <View style={styles.resetFooter}>
              <TouchableOpacity
                style={styles.resetCancel}
                onPress={() => setResetPromptOpen(false)}
                testID="reset-prompt-cancel"
              >
                <Text style={styles.resetCancelText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.resetDiscard}
                onPress={confirmHardReset}
                testID="reset-prompt-discard"
              >
                <Ionicons name="trash-outline" size={14} color={colors.danger} />
                <Text style={styles.resetDiscardText}>Discard</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.resetSave}
                onPress={() => { void saveAsDraft(); }}
                disabled={savingDraft}
                testID="reset-prompt-save-draft"
              >
                {savingDraft ? (
                  <TradeAppLoading size="small" color={colors.onPrimary} />
                ) : (
                  <Ionicons name="bookmark-outline" size={14} color={colors.onPrimary} />
                )}
                <Text style={styles.resetSaveText}>Save Draft</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </PopupModal>
    </>
  );
}
