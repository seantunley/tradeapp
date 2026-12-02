import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, ActivityIndicator, TextInput, Modal, Pressable } from "react-native";
import { PopupModal } from "@/src/components/PopupModal";
import { Ionicons } from "@expo/vector-icons";
import { formatMoneyInput } from "@/src/utils/format";
import type { WebAdminDashboardVM } from "@/src/features/admin-dashboard/useWebAdminDashboard";

/** Modal for updating an existing price, with the reason for the change. */
export function PriceUpdateModal({ screen }: { screen: WebAdminDashboardVM }) {
  const {
    styles,
    colors,
    selected,
    priceSubmitting,
    priceUpdateOpen,
    setPriceUpdateOpen,
    priceUpdateInput,
    setPriceUpdateInput,
    priceUpdateComment,
    setPriceUpdateComment,
    priceUpdateNotes,
    setPriceUpdateNotes,
    handlePriceUpdate,
  } = screen;
  return (
    <PopupModal
        visible={priceUpdateOpen}
        transparent
        onRequestClose={() => setPriceUpdateOpen(false)}
      >
        <Pressable
          style={styles.priceModalBackdrop}
          onPress={() => setPriceUpdateOpen(false)}
        >
          <Pressable style={styles.priceModalCard} onPress={(e) => e.stopPropagation()}>
            <View style={styles.priceModalHead}>
              <Ionicons name="create-outline" size={18} color={colors.text} />
              <Text style={styles.priceModalTitle}>Update Price Offer</Text>
              <TouchableOpacity
                onPress={() => setPriceUpdateOpen(false)}
                testID="price-update-close"
                style={{ marginLeft: "auto", padding: 4 }}
               accessibilityRole="button" accessibilityLabel="Close">
                <Ionicons name="close" size={20} color={colors.textSecondary} />
              </TouchableOpacity>
            </View>

            {selected && selected.price != null ? (
              <View style={styles.priceModalCurrent}>
                <Text style={styles.priceModalCurrentLbl}>Current price</Text>
                <Text style={styles.priceModalCurrentVal}>
                  R {selected.price.toLocaleString("en-ZA")}
                </Text>
              </View>
            ) : null}

            <Text style={styles.priceModalLabel}>New price</Text>
            <View style={styles.priceInputWrap}>
              <Text style={styles.currencyLabel}>R</Text>
              <TextInput
                testID="price-update-new-price"
                style={styles.priceInput}
                value={priceUpdateInput}
                onChangeText={(t) => setPriceUpdateInput(formatMoneyInput(t))}
                placeholder="Enter new price"
                placeholderTextColor={colors.textDisabled}
                keyboardType="numeric"
                autoFocus
              />
            </View>

            <Text style={styles.priceModalLabel}>
              Reason for change <Text style={styles.priceModalRequired}>*</Text>
            </Text>
            <TextInput
              testID="price-update-comment"
              style={styles.priceModalComment}
              value={priceUpdateComment}
              onChangeText={setPriceUpdateComment}
              placeholder="e.g. Additional recon costs found on inspection; new market comps show softening; dealer negotiated up on their side, etc."
              placeholderTextColor={colors.textDisabled}
              multiline
              numberOfLines={3}
            />

            <Text style={styles.priceModalLabel}>Dealer notes (optional)</Text>
            <TextInput
              testID="price-update-notes"
              style={styles.priceModalNotes}
              value={priceUpdateNotes}
              onChangeText={setPriceUpdateNotes}
              placeholder="Public notes shown to the dealer with the revised offer"
              placeholderTextColor={colors.textDisabled}
              multiline
            />

            <View style={styles.priceModalActions}>
              <TouchableOpacity
                onPress={() => setPriceUpdateOpen(false)}
                style={styles.priceModalCancel}
                testID="price-update-cancel"
              >
                <Text style={styles.priceModalCancelText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={handlePriceUpdate}
                disabled={priceSubmitting || priceUpdateComment.trim().length < 3}
                style={[
                  styles.priceModalSave,
                  (priceSubmitting || priceUpdateComment.trim().length < 3) && { opacity: 0.5 },
                ]}
                testID="price-update-save"
              >
                {priceSubmitting ? (
                  <ActivityIndicator size="small" color="#fff" />
                ) : (
                  <>
                    <Ionicons name="save-outline" size={16} color="#fff" />
                    <Text style={styles.priceModalSaveText}>Save update</Text>
                  </>
                )}
              </TouchableOpacity>
            </View>
          </Pressable>
        </Pressable>
      </PopupModal>
  );
}
