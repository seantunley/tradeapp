import { useCallback, useMemo, useState } from "react";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, Modal, ScrollView, TextInput, Platform, KeyboardAvoidingView } from "react-native";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { PopupModal } from "@/src/components/PopupModal";
import { toast } from "@/src/components/feedback/toast";
import { useFocusEffect } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { spacing } from "@/src/theme";
import { useThemeColors } from "@/src/theme/ThemeContext";
import { apiFetch } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";
import { useStepUp } from "@/src/features/admin-shell/useStepUp";
import { type Dealer } from "@/src/features/dealers/model";
import { makeStyles } from "@/src/features/dealers/styles";
import { useCockpitColors } from "@/src/theme/cockpit";

// -----------------------------------------------------------------------------
// Edit dealer modal
// -----------------------------------------------------------------------------
export function EditDealerModal({
  dealer,
  onClose,
  onSaved,
}: {
  dealer: Dealer | null;
  onClose: () => void;
  onSaved: (fresh: Dealer) => void;
}) {
  const _themeColors = useCockpitColors();
  const colors = _themeColors;
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [phone, setPhone] = useState("");
  const [jobTitle, setJobTitle] = useState("");
  const [email, setEmail] = useState("");
  const [companyName, setCompanyName] = useState("");
  const [companyAddress, setCompanyAddress] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stepUp = useStepUp(); // the server asks only when the email they sign in with changes

  // Reset fields whenever a new dealer is opened.
  useFocusEffect(
    useCallback(() => {
      if (!dealer) return;
      setFirstName(dealer.dealer_info.first_name || "");
      setLastName(dealer.dealer_info.last_name || "");
      setPhone(dealer.dealer_info.phone || "");
      setJobTitle(dealer.dealer_info.job_title || "");
      setEmail(dealer.email || "");
      setCompanyName(dealer.company_info.company_name || "");
      setCompanyAddress(dealer.company_info.company_address || "");
      setError(null);
    }, [dealer])
  );

  const save = async () => {
    if (!dealer) return;
    setSaving(true);
    setError(null);
    try {
      const res = await stepUp.send(authGeneration(), (generation) => apiFetch(`/api/admin/dealers/${dealer.id}`, {
        method: "PATCH", generation,
        body: JSON.stringify({
          first_name: firstName.trim(),
          last_name: lastName.trim(),
          phone: phone.trim(),
          job_title: jobTitle.trim(),
          email: email.trim().toLowerCase(),
          company_name: companyName.trim(),
          company_address: companyAddress.trim(),
        }),
      }));
      if (!res) return; // cancelled: nothing was saved, and the form stays as it was typed
      onSaved(res.dealer);
      toast.success("Dealer saved", `${firstName.trim()} ${lastName.trim()}'s details are updated.`);
    } catch (e: any) {
      setError(e.message || "Could not save changes");
    } finally {
      setSaving(false);
    }
  };

  return (<>
    <PopupModal visible={!!dealer} transparent onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={styles.modalBackdrop}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        keyboardVerticalOffset={0}
      >
        <View style={[styles.modalCard, Platform.OS === "web" && { borderColor: "#3E3E3E" }]}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>Edit Dealer</Text>
            <TouchableOpacity onPress={onClose} testID="edit-dealer-close" accessibilityRole="button" accessibilityLabel="Close">
              <Ionicons name="close" size={22} color={colors.text} />
            </TouchableOpacity>
          </View>

          <ScrollView contentContainerStyle={{ padding: spacing.md, gap: spacing.md }} keyboardShouldPersistTaps="handled">
            <Field label="First name" value={firstName} onChangeText={setFirstName} testID="edit-first-name" />
            <Field label="Last name" value={lastName} onChangeText={setLastName} testID="edit-last-name" />
            <Field label="Phone" value={phone} onChangeText={setPhone} keyboardType="phone-pad" testID="edit-phone" />
            <Field label="Job title" value={jobTitle} onChangeText={setJobTitle} testID="edit-job-title" placeholder="e.g. Sales Manager" />
            <Field label="Email (login username)" value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" testID="edit-email" />
            <Field label="Company name" value={companyName} onChangeText={setCompanyName} testID="edit-company-name" />
            <Field label="Company address" value={companyAddress} onChangeText={setCompanyAddress} testID="edit-company-address" multiline />
            {error ? <Text style={styles.error}>{error}</Text> : null}
          </ScrollView>

          <View style={styles.modalFooter}>
            <TouchableOpacity onPress={onClose} style={styles.modalCancelBtn}>
              <Text style={styles.modalCancelText}>Cancel</Text>
            </TouchableOpacity>
            <TouchableOpacity
              testID="edit-dealer-save"
              style={[styles.modalSaveBtn, saving && { opacity: 0.6 }]}
              onPress={save}
              disabled={saving}
            >
              {saving ? (
                <TradeAppLoading color={colors.onPrimary} />
              ) : (
                <>
                  <Ionicons name="checkmark" size={16} color={colors.onPrimary} />
                  <Text style={styles.modalSaveText}>Save</Text>
                </>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </KeyboardAvoidingView>
    </PopupModal>
    {stepUp.prompt}
  </>);
}

export function Field({
  label,
  ...rest
}: {
  label: string;
  value: string;
  onChangeText: (v: string) => void;
  keyboardType?: any;
  autoCapitalize?: any;
  multiline?: boolean;
  testID?: string;
  placeholder?: string;
}) {
  const _themeColors = useCockpitColors();
  const colors = _themeColors;
  const styles = useMemo(() => makeStyles(colors), [colors]);
  return (
    <View>
      <Text style={styles.fieldLabel}>{label}</Text>
      <TextInput
        style={[styles.input, rest.multiline && { minHeight: 80, textAlignVertical: "top" }]}
        placeholderTextColor={colors.textDisabled}
        {...rest}
      />
    </View>
  );
}
