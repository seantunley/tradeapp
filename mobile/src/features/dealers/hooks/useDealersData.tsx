import type { DealershipStub } from "@/src/features/dealers/dealerTypes";
import { useCallback, useMemo, useState } from "react";
import { useDialog } from "@/src/components/feedback/dialog";
import { authGeneration } from "@/src/context/authGeneration";
import { toast } from "@/src/components/feedback/toast";
import { useFocusEffect } from "expo-router";
import { useThemeColors } from "@/src/theme/ThemeContext";
import { apiFetch } from "@/src/api";
import { useStepUp } from "@/src/features/admin-shell/useStepUp";
import { type Dealer } from "@/src/features/dealers/model";
import { makeStyles } from "@/src/features/dealers/styles";
import { EMPTY_ADDRESS } from "@/src/features/dealers/addressLines";

/** A blank New dealer form: the address on separate lines and the province (#834). */
export const emptyDealershipForm = () => ({
  name: "", ...EMPTY_ADDRESS, province: "", company_reg_no: "", vat_no: "",
  // The dealership's accounts contact: optional at create time, editable later.
  accounts_contact_name: "", accounts_contact_phone: "", accounts_contact_email: "",
});
import { useCockpitColors } from "@/src/theme/cockpit";

const EMPTY_INVITE = { first_name: "", last_name: "", phone: "", job_title: "", email: "", password: "", sa_id_number: "", referred_by_code: "" };

/** Dealer list state and loading, creating dealerships, inviting users and confirmations. */
/** `enabled` false: nothing is read; after a create or invite, `onChanged` is called instead of reloading the list
 *  (the Accounts page, #1081, uses only the modals and re-reads its own bounded lists). */
export function useDealersData(dealershipId?: string, initialArchived = false, enabled = true, onChanged?: () => void) {
  const _themeColors = useCockpitColors();
  // Platform-gated palette: web admin cockpit renders on charcoal; native
  // keeps the existing theme-driven palette so the native Dealers route
  // (hidden tab, admin home tile) stays byte-identical.
  const colors = _themeColors;
  const styles = useMemo(() => makeStyles(colors), [colors]);
  // Safe fallback for when this screen is embedded in the web admin cockpit
  // (which is outside a bottom-tab navigator).
  const tabBarHeight = 0;
  const [dealers, setDealers] = useState<Dealer[]>([]);
  const [allDealerships, setAllDealerships] = useState<DealershipStub[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [editing, setEditing] = useState<Dealer | null>(null);
  const [photoTarget, setPhotoTarget] = useState<Dealer | null>(null);
  const [savingActiveId, setSavingActiveId] = useState<string | null>(null);
  const [resettingId, setResettingId] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(initialArchived);
  const [busyId, setBusyId] = useState<string | null>(null);
  // Add-user-to-dealership modal state
  const [invitingDealership, setInviting] = useState<{ id: string; name: string } | null>(null);
  // Edit-dealership-details modal — admins edit dealership address / VAT /
  // accounts contact.
  const [editingDealership, setEditingDealership] = useState<{ id: string; name: string } | null>(null);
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
      // Refresh the list on screen: this hook's own, or (enabled false) the page's, through onChanged (#1081).
      await load(showArchived);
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
      void load(showArchived);
    } catch (e: any) {
      setInviteError(e?.message || "Failed to add user");
    } finally {
      setInviteSubmitting(false);
    }
  };
  const load = useCallback(
    async (withArchived: boolean) => {
      onChanged?.();
      if (!enabled) {
        setLoading(false);
        setRefreshing(false);
        return;
      }
      try {
        const params = new URLSearchParams();
        if (withArchived) params.set("include_archived", "true");
        if (dealershipId) params.set("dealership_id", dealershipId);
        const [dealersRes, dshipsRes] = await Promise.all([
          apiFetch(`/api/admin/dealers?${params.toString()}`),
          apiFetch(`/api/admin/dealerships?brief=true${dealershipId ? "&dealership_id=" + encodeURIComponent(dealershipId) : ""}`),
        ]);
        setDealers(dealersRes.dealers || []);
        setAllDealerships(
          (dshipsRes.dealerships || []).map((d: any) => ({
            id: d.id,
            name: d.name,
            address: d.address,
            active: d.active !== false,
          }))
        );
      } catch (e) {
        console.log(e);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [dealershipId, enabled, onChanged]
  );
  useFocusEffect(
    useCallback(() => {
      if (enabled) void load(showArchived);
    }, [enabled, load, showArchived])
  );
  const dlg = useDialog(); // closed with the screen and on a session change
  const showError = (msg: string) => toast.error("Couldn't complete the dealer change", msg);
  // A destructive confirmation (the themed dialog on the web, the platform's own on phones), then `onOk`.
  const confirmAction = (
    title: string,
    message: string,
    okLabel: string,
    onOk: (generation: number) => void | Promise<void>
  ) => {
    const generation = authGeneration(); // the change goes out under this session or not at all
    void dlg.confirm({ title, message, confirmLabel: okLabel, destructive: true }).then((ok) => { if (ok) void onOk(generation); });
  };
  const removeDealer = (dealer: Dealer) => {
    const n = dealer.submission_count || 0;
    if (n > 0) {
      confirmAction(
        "Archive dealer",
        `${dealer.dealer_info.first_name} ${dealer.dealer_info.last_name} has ${n} submission${n === 1 ? "" : "s"}. They'll be archived so all their data is kept. They will no longer appear in the active dealers list and won't be able to log in. Proceed?`,
        "Archive",
        async (generation) => {
          setBusyId(dealer.id);
          try {
            await apiFetch(`/api/admin/dealers/${dealer.id}/archive`, { method: "POST", generation });
            toast.success("Dealer archived", `${dealer.email} can no longer sign in. You can restore them from Archived.`);
            await load(showArchived);
          } catch (e: any) {
            showError(e.message || "Failed to archive");
          } finally {
            setBusyId(null);
          }
        }
      );
      return;
    }
    confirmAction(
      "Remove dealer",
      `Permanently remove ${dealer.dealer_info.first_name} ${dealer.dealer_info.last_name}? This dealer has no submissions so nothing is lost.`,
      "Remove",
      async (generation) => {
        setBusyId(dealer.id);
        try {
          await apiFetch(`/api/admin/dealers/${dealer.id}`, { method: "DELETE", generation });
          setDealers((prev) => prev.filter((d) => d.id !== dealer.id));
          toast.success("Dealer removed", `${dealer.email} has been removed.`);
        } catch (e: any) {
          showError(e.message || "Failed to remove");
        } finally {
          setBusyId(null);
        }
      }
    );
  };
  const restoreDealer = (dealer: Dealer) => {
    confirmAction(
      "Restore dealer",
      `Restore ${dealer.dealer_info.first_name} ${dealer.dealer_info.last_name} to the active dealer list?`,
      "Restore",
      async (generation) => {
        setBusyId(dealer.id);
        try {
          await apiFetch(`/api/admin/dealers/${dealer.id}/restore`, { method: "POST", generation });
          toast.success("Dealer restored", `${dealer.email} is active again.`);
          await load(showArchived);
        } catch (e: any) {
          showError(e.message || "Failed to restore");
        } finally {
          setBusyId(null);
        }
      }
    );
  };

  return {
    _themeColors,
    colors,
    styles,
    tabBarHeight,
    dealers,
    setDealers,
    allDealerships,
    setAllDealerships,
    loading,
    setLoading,
    refreshing,
    setRefreshing,
    editing,
    setEditing,
    photoTarget,
    setPhotoTarget,
    savingActiveId,
    setSavingActiveId,
    resettingId,
    setResettingId,
    showArchived,
    setShowArchived,
    busyId,
    setBusyId,
    invitingDealership,
    setInvitingDealership,
    editingDealership,
    setEditingDealership,
    inviteForm,
    setInviteForm,
    inviteSubmitting,
    setInviteSubmitting,
    inviteError,
    setInviteError,
    creatingDealership,
    setCreatingDealership,
    newDealershipForm,
    setNewDealershipForm,
    newDealershipSubmitting,
    setNewDealershipSubmitting,
    newDealershipError,
    setNewDealershipError,
    submitCreateDealership,
    submitInvite,
    inviteStepUp: inviteStepUp.prompt,
    load,
    showError,
    confirmAction,
    removeDealer,
    restoreDealer,
  };
}
