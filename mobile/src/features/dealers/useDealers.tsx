import { useCallback, useMemo, useState } from "react";
import { authGeneration } from "@/src/context/authGeneration";
import { toast } from "@/src/components/feedback/toast";
import { apiFetch } from "@/src/api";
import { useStepUp } from "@/src/features/admin-shell/useStepUp";
import { makeStyles } from "@/src/features/dealers/styles";
import { EMPTY_ADDRESS } from "@/src/features/dealers/addressLines";
import { useCockpitColors } from "@/src/theme/cockpit";

/** A blank New dealer form: the address on separate lines and the province (#834). */
export const emptyDealershipForm = () => ({
  name: "", ...EMPTY_ADDRESS, province: "", company_reg_no: "", vat_no: "",
  // The dealership's accounts contact: optional at create time, editable later.
  accounts_contact_name: "", accounts_contact_phone: "", accounts_contact_email: "",
});

const EMPTY_INVITE = { first_name: "", last_name: "", phone: "", job_title: "", email: "", password: "", sa_id_number: "", referred_by_code: "" };

/** The New dealership and Add user forms of Cockpit > Accounts (#1081): their fields, their errors and their saves. They
 *  read nothing; `onChanged` tells the page to read its own bounded lists again. */
export function useDealers(onChanged?: () => void) {
  const colors = useCockpitColors();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  // Add-user-to-dealership modal state
  const [invitingDealership, setInviting] = useState<{ id: string; name: string } | null>(null);
  const [inviteForm, setInviteForm] = useState(EMPTY_INVITE);
  const [inviteSubmitting, setInviteSubmitting] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const inviteStepUp = useStepUp();
  /** Opens or closes the form. Either way it starts blank: a draft for one dealership never reaches another. */
  const setInvitingDealership = useCallback((dealership: { id: string; name: string } | null) => {
    setInviteForm(EMPTY_INVITE);
    setInviteError(null);
    setInviting(dealership);
  }, []);
  // Create-new-dealership modal state (admin-only quick onboarding)
  const [creatingDealership, setCreatingDealership] = useState(false);
  const [newDealershipForm, setNewDealershipForm] = useState(emptyDealershipForm);
  const [newDealershipSubmitting, setNewDealershipSubmitting] = useState(false);
  const [newDealershipError, setNewDealershipError] = useState<string | null>(null);
  /** The dealership once it is created (its first user's form then opens), or null. */
  const submitCreateDealership = async () => {
    const name = newDealershipForm.name.trim();
    if (!name) {
      setNewDealershipError("Dealership name is required");
      return null;
    }
    setNewDealershipSubmitting(true);
    setNewDealershipError(null);
    try {
      const res = await apiFetch(`/api/admin/dealerships`, {
        method: "POST",
        body: JSON.stringify({
          name,
          address_lines: Object.fromEntries(Object.keys(EMPTY_ADDRESS).map(k => [k, (newDealershipForm as any)[k].trim()])),
          province: newDealershipForm.province || undefined,
          company_reg_no: newDealershipForm.company_reg_no.trim() || undefined,
          vat_no: newDealershipForm.vat_no.trim() || undefined,
          accounts_contact_name: newDealershipForm.accounts_contact_name.trim() || undefined,
          accounts_contact_phone: newDealershipForm.accounts_contact_phone.trim() || undefined,
          accounts_contact_email: newDealershipForm.accounts_contact_email.trim() || undefined,
        }),
      });
      const created: { id: string; name: string } | null = res?.dealership ?? null;
      // Close the create modal and immediately open the Add-User modal for the
      // brand-new dealership so the admin can complete the onboarding in one flow.
      setCreatingDealership(false);
      setNewDealershipForm(emptyDealershipForm());
      toast.success("Dealership created", `${name} is set up. Add its first user now.`);
      onChanged?.();
      if (created?.id) {
        setInvitingDealership({ id: created.id, name: created.name });
      }
      return created;
    } catch (e: any) {
      setNewDealershipError(e?.message || "Failed to create dealership");
      return null;
    } finally {
      setNewDealershipSubmitting(false);
    }
  };
  const submitInvite = async () => {
    if (!invitingDealership) return;
    for (const [k, label] of [["first_name", "First name"], ["last_name", "Last name"], ["email", "Email"], ["password", "Password"]] as const) {
      if (!inviteForm[k].trim()) {
        setInviteError(`${label} is required`);
        return;
      }
    }
    if (inviteForm.password.length < 12) {
      setInviteError("Password must be at least 12 characters");
      return;
    }
    const digits = inviteForm.sa_id_number.replace(/\D+/g, "");
    if (digits && digits.length !== 13) { // optional (#834); checked when entered
      setInviteError("SA ID Number must be 13 digits, or leave it blank");
      return;
    }
    setInviteSubmitting(true);
    setInviteError(null);
    try {
      const added = await inviteStepUp.send(authGeneration(), (generation) => apiFetch(`/api/admin/dealerships/${invitingDealership.id}/users`, {
        method: "POST", generation,
        body: JSON.stringify({
          email: inviteForm.email.trim().toLowerCase(),
          password: inviteForm.password,
          dealer_info: {
            first_name: inviteForm.first_name.trim(),
            last_name: inviteForm.last_name.trim(),
            phone: inviteForm.phone.trim(),
            job_title: inviteForm.job_title.trim() || undefined,
          },
          sa_id_number: digits || null,
          referred_by_code: inviteForm.referred_by_code.trim().toUpperCase() || null,
          active: true,
        }),
      }));
      if (!added) return; // cancelled: nobody was added, and the form stays as it was typed
      toast.success("User added", `${inviteForm.email.trim().toLowerCase()} can now sign in to ${invitingDealership.name}.`);
      setInvitingDealership(null);
      onChanged?.();
    } catch (e: any) {
      setInviteError(e?.message || "Failed to add user");
    } finally {
      setInviteSubmitting(false);
    }
  };

  return {
    colors,
    styles,
    invitingDealership,
    setInvitingDealership,
    inviteForm,
    setInviteForm,
    inviteSubmitting,
    inviteError,
    inviteStepUp: inviteStepUp.prompt,
    submitInvite,
    creatingDealership,
    setCreatingDealership,
    newDealershipForm,
    setNewDealershipForm,
    newDealershipSubmitting,
    newDealershipError,
    setNewDealershipError,
    submitCreateDealership,
  };
}

export type DealersVM = ReturnType<typeof useDealers>;
