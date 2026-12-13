import { useMemo, useState } from "react";
import { useDialog } from "@/src/components/feedback/dialog";
import { toast } from "@/src/components/feedback/toast";
import { apiFetch } from "@/src/api";
import { useAuth } from "@/src/context/AuthContext";
import { authGeneration } from "@/src/context/authGeneration";
import { type Dealer } from "@/src/features/dealers/model";
import { openResetPassword } from "@/src/features/dealers/ResetPasswordDialog";
import type { useDealersData } from "@/src/features/dealers/hooks/useDealersData";

/** Activating, suspending and archiving dealers and dealerships. */
export function useDealerActions(prev: ReturnType<typeof useDealersData>) {
  const {
    dealers,
    setDealers,
    allDealerships,
    setSavingActiveId,
    setResettingId,
    showError,
  } = prev;
  const { user } = useAuth();
  const dlg = useDialog(); // closed with the screen
  const toggleActive = async (dealer: Dealer, next: boolean) => {
    setSavingActiveId(dealer.id);
    try {
      await apiFetch(`/api/admin/dealers/${dealer.id}/active`, {
        method: "POST",
        body: JSON.stringify({ active: next }),
      });
      setDealers((prev) => prev.map((d) => (d.id === dealer.id ? { ...d, active: next } : d)));
      toast.success(next ? "Dealer activated" : "Dealer suspended",
        next ? `${dealer.email} can sign in again.` : `${dealer.email} can't sign in until reactivated.`);
    } catch (e: any) {
      showError(e.message || "Could not update status");
    } finally {
      setSavingActiveId(null);
    }
  };
  // Two separate permissions (managerial rights in their own dealership; Give Cover on other dealerships).
  // Users who only have the old combined flag hold both until an admin changes either.
  const isManager = (d: Dealer) => !!(d.is_manager ?? d.is_pricing_agent);
  const isCoverAgent = (d: Dealer) => !!(d.is_cover_agent ?? d.is_pricing_agent);
  const [savingPricingAgentId, setSavingPricingAgentId] = useState<string | null>(null);
  const setPermission = async (dealer: Dealer, key: "is_manager" | "is_cover_agent", next: boolean) => {
    setSavingPricingAgentId(dealer.id);
    const asked = authGeneration();
    try {
      const res = await apiFetch(`/api/admin/users/${dealer.id}/permissions`, {
        method: "PATCH",
        body: JSON.stringify({ [key]: next }),
      });
      if (asked !== authGeneration()) return; // signed out meanwhile: nothing to show or say
      setDealers((prev) =>
        prev.map((d) =>
          d.id === dealer.id
            ? { ...d, is_manager: res.is_manager, is_cover_agent: res.is_cover_agent, is_pricing_agent: res.is_pricing_agent }
            : d,
        ),
      );
      toast.success("Access updated", `${key === "is_manager" ? "Manager access" : "Give Cover access"} ${next ? "granted" : "removed"}.`);
    } catch (e: any) {
      if (asked !== authGeneration()) return;
      showError(e.message || "Could not update access");
    } finally {
      setSavingPricingAgentId(null);
    }
  };
  const [savingDealershipId, setSavingDealershipId] = useState<string | null>(null);
  // Dealership groups start collapsed — the admin taps a header to reveal
  // the users nested underneath.
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  // ------ Grouping ------
  // Bundle dealers by dealership so the admin sees a single "team" card per
  // dealership with all its users nested. Users without a dealership_id
  // (legacy / mid-migration) get their own "solo" group keyed by user id.
  // Empty dealerships (0 users) are also rendered as group headers so a
  // freshly onboarded dealership shows up immediately, even before its
  // first user is invited.
  const groups = useMemo(() => {
    const map = new Map<string, {
      dealership_id: string;
      dealership_name: string;
      dealership_active: boolean;
      dealership_address?: string;
      users: Dealer[];
    }>();
    for (const dealer of dealers) {
      const dsId = dealer.dealership_id || `solo:${dealer.id}`;
      const dsName = dealer.dealership?.name || dealer.company_info?.company_name || "Untitled dealership";
      const dsActive = dealer.dealership?.active ?? (dealer.active !== false);
      const dsAddr = dealer.dealership?.address || dealer.company_info?.company_address;
      const g = map.get(dsId);
      if (g) {
        g.users.push(dealer);
      } else {
        map.set(dsId, {
          dealership_id: dsId,
          dealership_name: dsName,
          dealership_active: dsActive,
          dealership_address: dsAddr,
          users: [dealer],
        });
      }
    }
    // Add every dealership that has NO users yet so it still gets a header
    // and the admin can invite the first user from the same UI.
    for (const ds of allDealerships) {
      if (!map.has(ds.id)) {
        map.set(ds.id, {
          dealership_id: ds.id,
          dealership_name: ds.name,
          dealership_active: ds.active !== false,
          dealership_address: ds.address,
          users: [],
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => a.dealership_name.localeCompare(b.dealership_name));
  }, [dealers, allDealerships]);
  const toggleDealershipActive = async (groupId: string, currentActive: boolean) => {
    // Skip synthetic "solo:" IDs — those are for pre-migration users that
    // don't yet have a real dealership document.
    if (groupId.startsWith("solo:")) {
      showError("This dealer is still on the legacy single-user model. Ask them to log in once to auto-migrate, then try again.");
      return;
    }
    const next = !currentActive;
    setSavingDealershipId(groupId);
    try {
      await apiFetch(`/api/admin/dealerships/${groupId}`, {
        method: "PATCH",
        body: JSON.stringify({ active: next }),
      });
      toast.success(next ? "Dealership activated" : "Dealership suspended",
        next ? "Its users can sign in again." : "None of its users can sign in until it is reactivated.");
      // Reflect the change locally — the backend cascades `active` to every
      // (non-archived) user in the dealership, so mirror that here to avoid a
      // full reload.
      setDealers((prev) => prev.map((d) => (
        d.dealership_id === groupId && !d.archived_at
          ? { ...d, active: next, dealership: d.dealership ? { ...d.dealership, active: next } : d.dealership }
          : d
      )));
    } catch (e: any) {
      showError(e.message || "Could not toggle dealership");
    } finally {
      setSavingDealershipId(null);
    }
  };
  // The themed form on every platform (#252): masked fields, the rules shown, or a generated password shown once.
  const promptResetPassword = (dealer: Dealer) => {
    void openResetPassword(dealer, user?.id, setResettingId, dlg);
  };

  return {
    toggleActive,
    isManager,
    isCoverAgent,
    savingPricingAgentId,
    setSavingPricingAgentId,
    setPermission,
    savingDealershipId,
    setSavingDealershipId,
    expandedGroups,
    setExpandedGroups,
    groups,
    toggleDealershipActive,
    promptResetPassword,
  };
}
