import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, Modal, ScrollView, TextInput, Platform, KeyboardAvoidingView } from "react-native";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { PopupModal } from "@/src/components/PopupModal";
import { Ionicons } from "@expo/vector-icons";
import { spacing } from "@/src/theme";
import type { DealersVM } from "@/src/features/dealers/useDealers";

/** Form for inviting a user to a dealership. */
export function InviteUserModal({ view }: { view: DealersVM }) {
  const {
    styles,
    colors,
    setInvitingDealership,
    invitingDealership,
    inviteForm,
    setInviteForm,
    inviteError,
    inviteSubmitting,
    submitInvite,
    inviteStepUp,
  } = view;
  // Not while it is being saved: the answer would close the next dealership's form.
  const close = () => { if (!inviteSubmitting) setInvitingDealership(null); };
  return (<>
    <PopupModal visible={!!invitingDealership} transparent onRequestClose={close}>
        <KeyboardAvoidingView
          style={styles.modalBackdrop}
          behavior={Platform.OS === "ios" ? "padding" : undefined}
          keyboardVerticalOffset={0}
        >
          <View style={[styles.modalCard, Platform.OS === "web" && { borderColor: "#3E3E3E" }]}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Add User to {invitingDealership?.name}</Text>
              <TouchableOpacity onPress={close} accessibilityRole="button" accessibilityLabel="Close">
                <Ionicons name="close" size={22} color={colors.textSecondary} />
              </TouchableOpacity>
            </View>
            <ScrollView
              contentContainerStyle={{ paddingBottom: spacing.lg }}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
            >
              <Text style={styles.modalHint}>
                This user will share this dealership&apos;s submissions.
              </Text>
              {[
                ["First Name", "first_name"],
                ["Last Name", "last_name"],
                ["Phone", "phone"],
                ["Job Title (optional)", "job_title"],
                ["SA ID Number (optional)", "sa_id_number"],
                ["Email", "email"],
                ["Password (min 12 chars)", "password"],
                ["Referred By (optional code)", "referred_by_code"],
              ].map(([label, key]) => (
                <View key={key} style={styles.modalField}>
                  <Text style={styles.modalLabel}>{label}</Text>
                  <TextInput
                    style={styles.modalInput}
                    value={(inviteForm as any)[key]}
                    onChangeText={(v) => setInviteForm((f) => ({ ...f, [key]: v }))}
                    autoCapitalize={key === "email" || key === "referred_by_code" ? "characters" : key === "sa_id_number" ? "none" : "words"}
                    keyboardType={key === "email" ? "email-address" : key === "phone" ? "phone-pad" : key === "sa_id_number" ? "number-pad" : "default"}
                    secureTextEntry={key === "password"}
                    maxLength={key === "sa_id_number" ? 13 : key === "referred_by_code" ? 6 : undefined}
                    placeholder={key === "referred_by_code" ? "e.g. A7X9K2" : key === "sa_id_number" ? "13 digits" : label}
                    placeholderTextColor={colors.textDisabled}
                    testID={`invite-${key}`}
                    returnKeyType="next"
                  />
                </View>
              ))}
              {inviteError ? <Text style={styles.modalError}>{inviteError}</Text> : null}
              <View style={styles.modalActions}>
                <TouchableOpacity
                  style={[styles.modalBtn, styles.modalBtnGhost]}
                  testID="invite-cancel"
                  onPress={close}
                  disabled={inviteSubmitting}
                >
                  <Text style={styles.modalBtnGhostText}>Cancel</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  testID="invite-submit"
                  style={[styles.modalBtn, styles.modalBtnPrimary]}
                  onPress={submitInvite}
                  disabled={inviteSubmitting}
                >
                  {inviteSubmitting ? (
                    <TradeAppLoading color={colors.onPrimary} />
                  ) : (
                    <Text style={styles.modalBtnPrimaryText}>Add User</Text>
                  )}
                </TouchableOpacity>
              </View>
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </PopupModal>
      {inviteStepUp}
    </>);
}
