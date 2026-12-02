import { useEffect, useMemo, useState } from "react";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, Modal, TextInput, Pressable } from "react-native";
import { PopupModal } from "@/src/components/PopupModal";
import { toast } from "@/src/components/feedback/toast";
import { apiFetch } from "@/src/api";
import { makeStyles } from "@/src/features/profile/styles";

// ---------------------------------------------------------------------------
// DeleteAccountModal — password re-entry gate for self-service account
// deletion (Aug 2026). Calls DELETE /api/auth/me with { password, reason }.
// Success → onDeleted() (parent will logout + navigate to login).
// ---------------------------------------------------------------------------
export function DeleteAccountModal({
  visible, onClose, onDeleted, colors,
}: {
  visible: boolean;
  onClose: () => void;
  onDeleted: () => void;
  colors: any;
}) {
  const styles = useMemo(() => makeStyles(colors, false), [colors]);
  const [password, setPassword] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [wasVisible, setWasVisible] = useState(visible);
  if (visible !== wasVisible) {
    setWasVisible(visible);
    if (visible) { setPassword(""); setReason(""); setBusy(false); }
  }
  const confirm = async () => {
    if (!password) { toast.warning("Password required", "Enter your current password to confirm."); return; }
    setBusy(true);
    try {
      await apiFetch("/api/auth/me", {
        method: "DELETE",
        body: JSON.stringify({ password, reason: reason.trim() || undefined }),
      });
      toast.success("Account deactivated", "Your account has been deactivated. TradeAPP retains your dealership records for legal and auditing purposes.");
      onDeleted();
    } catch (e: any) {
      toast.error("Couldn't delete account", e, "Please try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <PopupModal visible={visible} transparent onRequestClose={onClose}>
      <Pressable style={styles.deleteModalBg} onPress={onClose}>
        <Pressable style={styles.deleteModalCard} onPress={(e: any) => e.stopPropagation && e.stopPropagation()}>
          <Text style={styles.deleteModalTitle}>Delete Your Account</Text>
          <Text style={styles.deleteModalBody}>
            Your account is deactivated immediately. TradeAPP retains your dealership records for legal and auditing purposes.
            {"\n\n"}
            The dealership itself is not deleted (only your user account). Any monthly invoices already generated remain on record.
            {"\n\n"}
            Please re-enter your password to confirm.
          </Text>
          <TextInput
            testID="delete-account-password"
            style={styles.deleteInput}
            value={password}
            onChangeText={setPassword}
            placeholder="Current password"
            placeholderTextColor="#94A3B8"
            secureTextEntry
            autoCapitalize="none"
          />
          <TextInput
            testID="delete-account-reason"
            style={[styles.deleteInput, { minHeight: 60, textAlignVertical: "top" }]}
            value={reason}
            onChangeText={setReason}
            placeholder="Reason (optional — helps us improve)"
            placeholderTextColor="#94A3B8"
            multiline
          />
          <View style={styles.deleteBtnRow}>
            <TouchableOpacity style={styles.deleteCancelBtn} onPress={onClose} disabled={busy}>
              <Text style={styles.deleteCancelText}>Cancel</Text>
            </TouchableOpacity>
            <TouchableOpacity
              testID="delete-account-confirm"
              style={[styles.deleteConfirmBtn, busy && { opacity: 0.6 }]}
              onPress={confirm}
              disabled={busy}
            >
              <Text style={styles.deleteConfirmText}>{busy ? "Deleting…" : "Delete My Account"}</Text>
            </TouchableOpacity>
          </View>
        </Pressable>
      </Pressable>
    </PopupModal>
  );
}
