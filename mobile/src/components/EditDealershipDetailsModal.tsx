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
import React, { useCallback, useRef, useState } from "react";
import { Text } from "react-native";
import { useLoadOnOpen } from "@/src/hooks/useLoadOnOpen";
import { toast } from "@/src/components/feedback/toast";
import { apiFetch } from "@/src/api";
import { AdminDialog, FormGrid, FormHeading, FullRow } from "@/src/features/admin-shell/AdminDialog";
import { Button, useAdminUi } from "@/src/features/admin-shell/ui";
import { Field } from "@/src/features/admin-users/Field";
import { ADDRESS_LINES, addressLinesOf } from "@/src/features/dealers/addressLines";
import { ProvincePicker } from "@/src/features/dealers/sections/ProvincePicker";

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

export default function EditDealershipDetailsModal({
  open, onClose, dealership, onSaved,
}: {
  open: boolean;
  onClose: () => void;
  dealership: DealershipStub | null;
  onSaved?: () => void;
}) {
  const { c } = useAdminUi();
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

  const text = (k: string) => (values[k] == null ? "" : String(values[k]));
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
    <AdminDialog visible={open} size="form" title="Edit dealership details" onClose={onClose} closeDisabled={busy} closeTestID="edit-dealership-modal-close"
      description="The dealership's registered details and its accounts contact."
      footer={<>
        <Button label="Cancel" onPress={onClose} disabled={busy} />
        <Button testID="edit-dealership-submit" variant="primary" label="Save" loading={busy} onPress={save} />
      </>}>
      {loadError ? <Text accessibilityRole="alert" style={{ color: c.danger, fontSize: 13 }}>{loadError}</Text> : null}
      <FormGrid>
        <FullRow><Field label="Dealership name" value={text("name")} onChangeText={(v) => set("name", v)} testID="edit-dealership-name" /></FullRow>
        {ADDRESS_LINES.map(([k, label, hint]) => (
          <Field key={k} label={label} value={text(k)} onChangeText={(v) => set(k, v)} placeholder={hint}
            keyboardType={k === "postal_code" ? "number-pad" : undefined} testID={`edit-dealership-${k}`} />
        ))}
        <FullRow><ProvincePicker value={values.province} onChange={(v) => set("province", v)} testID="edit-dealership-province" /></FullRow>
        <Field label="Company registration number" value={text("company_reg_no")} onChangeText={(v) => set("company_reg_no", v)} />
        <Field label="VAT number" value={text("vat_no")} onChangeText={(v) => set("vat_no", v)} />
        <FullRow><FormHeading>Accounts contact</FormHeading></FullRow>
        <Field label="Name" value={text("accounts_contact_name")} onChangeText={(v) => set("accounts_contact_name", v)} placeholder="e.g. Jane Smith" testID="edit-dealership-contact-name" />
        <Field label="Phone" value={text("accounts_contact_phone")} onChangeText={(v) => set("accounts_contact_phone", v)} keyboardType="phone-pad" placeholder="e.g. +27 82 123 4567" />
        <FullRow><Field label="Email" value={text("accounts_contact_email")} onChangeText={(v) => set("accounts_contact_email", v)} keyboardType="email-address" autoCapitalize="none" placeholder="accounts@hatfieldford.co.za" /></FullRow>
      </FormGrid>
    </AdminDialog>
  );
}
