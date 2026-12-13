// -----------------------------------------------------------------------------
// DeclineModal — the admin's "Cannot Offer" on a pending submission. The price
// modal is gone: a car is valued at its TransUnion trade value (#331). Fully
// controlled by the parent, which owns the submit handler.
// -----------------------------------------------------------------------------
import { modelLabel } from "@/src/utils/carName";
import React from "react";
import { View, Text, Pressable, StyleSheet, TextInput } from "react-native";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { PopupModal } from "@/src/components/PopupModal";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { Ionicons } from "@expo/vector-icons";
import { spacing } from "@/src/theme";
import type { Submission } from "@/src/types/vehicle";

// ---------------------------------------------------------------------------
// DeclineModal
// ---------------------------------------------------------------------------

export type DeclineModalProps = {
  visible: boolean;
  sub: Submission;
  declineNote: string;
  declining: boolean;
  onNoteChange: (t: string) => void;
  onCancel: () => void;
  onConfirm: () => void;
  colors: any;
  styles: any;
};

export function DeclineModal({
  visible, sub, declineNote, declining,
  onNoteChange, onCancel, onConfirm,
  colors, styles,
}: DeclineModalProps) {
  return (
    <PopupModal
      visible={visible}
      transparent
      onRequestClose={() => (declining ? null : onCancel())}
    >
      <View style={styles.reportModalBackdrop}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={() => (declining ? null : onCancel())}
        />
        <View style={styles.reportModalCard}>
          <View style={styles.reportModalHeader}>
            <Ionicons name="close-circle-outline" size={22} color={colors.text} />
            <Text style={styles.reportModalTitle}>Cannot Offer</Text>
          </View>
          <Text style={styles.reportModalReport}>
            {sub.year} {sub.make_name} {sub.derivative_name || modelLabel(sub.model_name)}
          </Text>
          <Text style={[styles.reportModalBody, { marginTop: spacing.sm }]}>
            This dealer will be notified:
          </Text>
          <View style={styles.declineQuote}>
            <Text style={styles.declineQuoteText}>
              &ldquo;We unfortunately are not able to make an offer on this vehicle.&rdquo;
            </Text>
          </View>
          <Text style={styles.label}>Internal note (optional — not shown to dealer)</Text>
          <TextInput
            testID="decline-note-input"
            style={[styles.priceInput, { minHeight: 64, textAlignVertical: "top" }]}
            value={declineNote}
            onChangeText={onNoteChange}
            placeholder="e.g. VIN mismatch, out-of-scope model, etc."
            placeholderTextColor={colors.textDisabled}
            multiline
          />

          <View style={styles.reportModalActions}>
            <TouchableOpacity
              testID="decline-cancel"
              style={styles.reportModalCancel}
              onPress={onCancel}
              disabled={declining}
            >
              <Text style={styles.reportModalCancelText}>Cancel</Text>
            </TouchableOpacity>
            <TouchableOpacity
              testID="decline-confirm"
              style={[styles.reportModalConfirm, declining && styles.docBtnDisabled]}
              onPress={onConfirm}
              disabled={declining}
            >
              {declining ? (
                <TradeAppLoading color={colors.onPrimary} />
              ) : (
                <Text style={styles.reportModalConfirmText}>Confirm Decline</Text>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </PopupModal>
  );
}
