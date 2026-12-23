/**
 * EditDealershipDetailsModal — shared modal for editing every
 * dealership-level field (name, address, VAT / reg numbers, and the
 * accounts contact block). Aug 2026.
 *
 * Used from the Admin Dealers screen → group header → "Edit details" pill.
 *
 * The modal is fully self-contained: pass the current dealership doc
 * (or a stub with just `id`), an onSaved callback and it PATCHes
 * `/api/admin/dealerships/{id}` and closes on success.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLoadOnOpen } from "@/src/hooks/useLoadOnOpen";
import { View, Text, Modal, Pressable, ScrollView, TextInput, StyleSheet, Platform } from "react-native";
import { PopupModal } from "@/src/components/PopupModal";
import { toast } from "@/src/components/feedback/toast";
import { Ionicons } from "@expo/vector-icons";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { useThemeColors } from "@/src/theme/ThemeContext";
import { spacing, radius, fonts } from "@/src/theme";
import { apiFetch } from "@/src/api";
import { ADDRESS_LINES, addressLinesOf } from "@/src/features/dealers/addressLines";
import { useCockpitColors } from "@/src/theme/cockpit";

/** The form's other fields, by the names the server takes. */
const FIELDS = ["name", "company_reg_no", "vat_no", "province", "accounts_contact_name", "accounts_contact_phone",
  "accounts_contact_email"];
/** The form's address lines, trimmed, as one comparable string. */
const linesOf = (v: any) => JSON.stringify(Object.fromEntries(ADDRESS_LINES.map(([k]) => [k, (v?.[k] || "").trim()])));

type Contact = { name?: string | null; phone?: string | null; email?: string | null };
type DealershipStub = {
  id: string;
  name?: string;
  address?: string;
  company_reg_no?: string | null;
  vat_no?: string | null;
  province?: string | null;
  accounts_contact?: Contact;
};

/** The dealership's province: dealers see it on its cars and covers (dealer portal redesign #211). */
const PROVINCES = ["Eastern Cape", "Free State", "Gauteng", "KwaZulu-Natal", "Limpopo", "Mpumalanga", "Northern Cape",
  "North West", "Western Cape"];

// ---------------------------------------------------------------------------
// Batch C2b — Web admin cockpit charcoal palette.
//
// This modal is launched from the already-retoned Admin Dealers screen
// (Batch C2a). The retone
// is platform-gated so native paths that might reach this modal stay
// byte-identical: on web the component aliases colors to COCKPIT_PALETTE
// (charcoal); on native, colors continues to point at the theme palette.
// Token values are identical to the C2a COCKPIT_PALETTE for cross-file
// consistency.

export default function EditDealershipDetailsModal({
  open, onClose, dealership, onSaved,
}: {
  open: boolean;
  onClose: () => void;
  dealership: DealershipStub | null;
  onSaved?: () => void;
}) {
  const _themeColors = useCockpitColors();
  // Platform-gated palette (idiom identical to Batch C2a dealers.tsx):
  // web admin cockpit renders on charcoal; native keeps the existing
  // theme-driven palette so any native entry point stays byte-identical.
  const colors = _themeColors;
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const [values, setValues] = useState<any>({});
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // The dealership the form was opened on. The parent passes a new object each time it redraws (the cockpit does about
  // once a minute), and that must not read the details again over what the admin is typing (#1499).
  const [opened, setOpened] = useState<DealershipStub | null>(null);
  const wanted = open ? dealership : null;
  if (wanted?.id !== opened?.id) setOpened(wanted);

  // On open: the form from the dealership. A stub with just the id (e.g. from a group header where we only have
  // id+name) is completed from the dealership endpoint, so we know the current accounts_contact.
  const detailsRequest = useCallback(async () => {
    if (!opened) return null;
    let d: any = opened;
    let error: string | null = null;
    if (!d.address && !d.accounts_contact) {
      try {
        const res = await apiFetch(`/api/admin/dealerships/${d.id}`);
        d = { ...d, ...(res?.dealership || {}) };
      } catch (e: any) {
        error = e?.message || "Could not fetch dealership details.";
      }
    }
    const c = d?.accounts_contact || {};
    return {
      error,
      values: {
        name: d?.name || "",
        ...addressLinesOf(d),
        company_reg_no: d?.company_reg_no || "",
        vat_no: d?.vat_no || "",
        province: d?.province || null,
        accounts_contact_name: c.name || "",
        accounts_contact_phone: c.phone || "",
        accounts_contact_email: c.email || "",
      },
    };
  }, [opened]);
  // The form as loaded: only what the admin changed is sent, an emptied box as "" (which clears it). So a save never
  // rewrites an older one-line address or something saved elsewhere meanwhile (#837 review), and boxes left blank by a
  // failed read clear nothing.
  const loaded = useRef<any>({});
  const applyDetails = useCallback((r: { error: string | null; values: any } | null) => {
    if (!r) return;
    setLoadError(r.error);
    setValues(r.values);
    loaded.current = r.values;
  }, []);
  useLoadOnOpen(detailsRequest, { apply: applyDetails });

  const set = (k: string, v: any) => setValues((s: any) => ({ ...s, [k]: v }));

  const save = async () => {
    if (!dealership) return;
    if (!values.name?.trim()) { toast.warning("Name required", "Enter the dealership's name."); return; }
    const changes: Record<string, unknown> = Object.fromEntries(FIELDS
      .map((k) => [k, (values[k] || "").trim()]).filter(([k, v]) => v !== (loaded.current[k] || "").trim()));
    if (linesOf(values) !== linesOf(loaded.current)) changes.address_lines = JSON.parse(linesOf(values));
    if (!Object.keys(changes).length) { onClose(); return; }
    setBusy(true);
    try {
      await apiFetch(`/api/admin/dealerships/${dealership.id}`, { method: "PATCH", body: JSON.stringify(changes) });
      onSaved?.();
      onClose();
      toast.success("Saved", "Dealership details updated.");
    } catch (e: any) {
      toast.error("Couldn't save the dealership details", e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <PopupModal visible={open} transparent onRequestClose={onClose}>
      <Pressable
        style={[
          styles.modalBg,
          // Web admin cockpit uses a deeper scrim (matches the Rewards
          // modal lift from C1b).
          Platform.OS === "web" && { backgroundColor: "rgba(0,0,0,0.55)" },
        ]}
        onPress={onClose}
      >
        <Pressable style={styles.modalCard} onPress={(e: any) => e.stopPropagation && e.stopPropagation()}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>Edit Dealership Details</Text>
            <TouchableOpacity testID="edit-dealership-modal-close" onPress={onClose} accessibilityRole="button" accessibilityLabel="Close">
              <Ionicons name="close" size={18} color={colors.text} />
            </TouchableOpacity>
          </View>
          <ScrollView contentContainerStyle={{ paddingBottom: spacing.md }}>
            <Text style={styles.hint}>
              {"The dealership's registered details and its accounts contact."}
            </Text>
            {loadError ? (
              <Text
                style={[
                  styles.errorText,
                  // Dark red (#B91C1C) is unreadable on charcoal. Flip to
                  // the DANGER_TEXT token used elsewhere in the cockpit.
                  Platform.OS === "web" && { color: "#F87171" },
                ]}
              >
                {loadError}
              </Text>
            ) : null}
            <Field label="Dealership name" value={values.name} onChangeText={(v: string) => set("name", v)} styles={styles} testID="edit-dealership-name" />
            {ADDRESS_LINES.map(([k, label, hint]) => (
              <Field key={k} label={label} value={values[k]} onChangeText={(v: string) => set(k, v)} placeholder={hint} styles={styles}
                keyboardType={k === "postal_code" ? "number-pad" : undefined} testID={`edit-dealership-${k}`} />
            ))}
            <View style={{ flexDirection: "row", gap: 10 }}>
              <Field label="Company reg no." value={values.company_reg_no} onChangeText={(v: string) => set("company_reg_no", v)} styles={styles} style={{ flex: 1 }} />
              <Field label="VAT no." value={values.vat_no} onChangeText={(v: string) => set("vat_no", v)} styles={styles} style={{ flex: 1 }} />
            </View>
            <Text style={styles.formLabel}>Province</Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
              {PROVINCES.map((p) => {
                const on = values.province === p;
                return (
                  <TouchableOpacity
                    key={p}
                    testID={`edit-dealership-province-${p}`}
                    onPress={() => set("province", p)}
                    style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999, borderWidth: 1,
                      borderColor: on ? colors.text : colors.border, backgroundColor: on ? colors.text : "transparent" }}
                  >
                    <Text style={{ fontSize: 12, color: on ? colors.bg : colors.text }}>{p}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>
            <Text style={[styles.formLabel, { marginTop: spacing.md, marginBottom: 6 }]}>Accounts contact</Text>
            <Field label="Full name" value={values.accounts_contact_name} onChangeText={(v: string) => set("accounts_contact_name", v)} styles={styles} placeholder="e.g. Jane Smith" testID="edit-dealership-contact-name" />
            <View style={{ flexDirection: "row", gap: 10 }}>
              <Field label="Phone" value={values.accounts_contact_phone} onChangeText={(v: string) => set("accounts_contact_phone", v)} keyboardType="phone-pad" styles={styles} style={{ flex: 1 }} placeholder="+27 82 …" />
              <Field label="Email" value={values.accounts_contact_email} onChangeText={(v: string) => set("accounts_contact_email", v)} keyboardType="email-address" styles={styles} style={{ flex: 1 }} placeholder="accounts@…" />
            </View>
            <TouchableOpacity
              testID="edit-dealership-submit"
              style={[styles.primaryBtn, busy && { opacity: 0.6 }]}
              disabled={busy}
              onPress={save}
            >
              <Text style={styles.primaryBtnText}>{busy ? "Saving…" : "Save"}</Text>
            </TouchableOpacity>
          </ScrollView>
        </Pressable>
      </Pressable>
    </PopupModal>
  );
}

function Field({ label, value, onChangeText, keyboardType, multiline, placeholder, styles, style, testID }: any) {
  return (
    <View style={[{ marginBottom: 10 }, style]}>
      <Text style={styles.formLabel}>{label}</Text>
      <TextInput
        testID={testID}
        style={[styles.formInput, multiline && { minHeight: 60, textAlignVertical: "top" }]}
        value={value == null ? "" : String(value)}
        onChangeText={onChangeText}
        keyboardType={keyboardType || "default"}
        placeholder={placeholder}
        placeholderTextColor="#94A3B8"
        multiline={!!multiline}
      />
    </View>
  );
}

const makeStyles = (colors: any) =>
  StyleSheet.create({
    modalBg: { flex: 1, backgroundColor: "rgba(0,0,0,0.35)", alignItems: "center", justifyContent: "center", padding: spacing.md },
    modalCard: { width: "min(640px, 92vw)" as any, maxHeight: "85vh" as any, backgroundColor: colors.card, borderRadius: radius.lg, padding: spacing.md, borderWidth: 1, borderColor: colors.borderLight },
    modalHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: spacing.sm },
    modalTitle: { color: colors.text, fontSize: 15, fontWeight: "800", letterSpacing: 0.4, fontFamily: fonts.body },
    hint: { color: colors.textSecondary, fontSize: 11, lineHeight: 16, marginBottom: spacing.sm, fontStyle: "italic" },
    formLabel: { color: colors.textSecondary, fontSize: 11, fontWeight: "700", letterSpacing: 0.4, marginBottom: 3 },
    formInput: { color: colors.text, fontSize: 13, paddingVertical: 8, paddingHorizontal: 10, borderRadius: radius.md, borderWidth: 1, borderColor: colors.borderLight, backgroundColor: colors.background },
    errorText: { color: "#B91C1C", fontSize: 11, marginBottom: spacing.sm },
    primaryBtn: { marginTop: spacing.md, alignItems: "center", justifyContent: "center", paddingVertical: 12, paddingHorizontal: spacing.md, borderRadius: radius.md, backgroundColor: colors.primary },
    primaryBtnText: { color: colors.onPrimary || "#fff", fontSize: 14, fontWeight: "800", letterSpacing: 0.3 },
  });
