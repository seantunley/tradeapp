/**
 * The signed-in user and acting dealership as one key (the scope useScopedLoad loads for). A screen keyed by it is
 * remounted on a change, so its forms, filters, pending actions and late answers from the old scope are dropped.
 */
import { useAuth } from "@/src/context/AuthContext";
import { useActingDealership } from "@/src/features/groups/DealershipSwitcher";

export function useScopeKey() {
  const { user } = useAuth();
  return `${user?.id ?? ""}|${useActingDealership() ?? ""}`;
}
