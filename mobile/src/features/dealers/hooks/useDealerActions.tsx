import { useMemo, useState } from "react";
import { Alert, Platform } from "react-native";
import { toast } from "@/src/components/feedback/toast";
import { apiFetch } from "@/src/api";
import { type Dealer } from "@/src/features/dealers/model";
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
    try {
      const res = await apiFetch(`/api/admin/users/${dealer.id}/permissions`, {
        method: "PATCH",
        body: JSON.stringify({ [key]: next }),
      });
      setDealers((prev) =>
        prev.map((d) =>
          d.id === dealer.id
            ? { ...d, is_manager: res.is_manager, is_cover_agent: res.is_cover_agent, is_pricing_agent: res.is_pricing_agent }
            : d,
        ),
      );
    } catch (e: any) {
      showError(e.message || "Could not update access");
    } finally {
      setSavingPricingAgentId(null);
    }
  };
  const [savingDealershipId, setSavingDealershipId] = useState<string | null>(null);
  // Dealership groups start collapsed — the admin taps a header to reveal
  // the users nested underneath, mirroring the billing screen's UX.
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
  const promptResetPassword = (dealer: Dealer) => {
    // Cross-platform prompt: on web `Alert.prompt` doesn't exist so use window.prompt
    // An empty password asks the server to generate a strong random one, returned once to show here.
    const doReset = async (pw: string) => {
      if (pw && pw.length < 12) {
        showError("Password must be at least 12 characters");
        return;
      }
      setResettingId(dealer.id);
      try {
        const res = await apiFetch(`/api/admin/dealers/${dealer.id}/password`, {
          method: "POST",
          body: JSON.stringify({ new_password: pw || null }),
        });
        const msg = `New password for ${dealer.email}:\n\n${pw || res?.password}\n\nShare this securely with the dealer.`;
        if (Platform.OS === "web" && typeof globalThis.alert === "function") {
          globalThis.alert(msg);
        } else {
          Alert.alert("Password reset", msg);
        }
      } catch (e: any) {
        showError(e.message || "Could not reset password");
      } finally {
        setResettingId(null);
      }
    };

    if (Platform.OS === "web" && typeof globalThis.prompt === "function") {
      const pw = globalThis.prompt(
        `Enter a new password for ${dealer.email} (min 12 chars), or leave empty to generate one:`,
        ""
      );
      if (pw !== null && pw !== undefined) doReset(pw);
      return;
    }
    if ((Alert as any).prompt) {
      (Alert as any).prompt(
        "Reset password",
        `Enter a new password for ${dealer.email} (min 12 chars), or leave empty to generate one.`,
        [
          { text: "Cancel", style: "cancel" },
          { text: "Reset", onPress: (v: string) => doReset(v) },
        ],
        "plain-text",
        ""
      );
    } else {
      Alert.alert(
        "Confirm password reset",
        `Generate a new random password for ${dealer.email}? It is shown once.`,
        [
          { text: "Cancel", style: "cancel" },
          { text: "Reset", onPress: () => doReset("") },
        ]
      );
    }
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
