
import { useDealersData } from "@/src/features/dealers/hooks/useDealersData";
import { useDealerActions } from "@/src/features/dealers/hooks/useDealerActions";

/** Dealership forms and dealer groups for Cockpit > Accounts (#1081), returned as one view model: their data and
 *  their handlers. The old Dealers screen's list rows went with that screen. */
export function useDealers(dealershipId?: string, initialArchived = false, enabled = true, onChanged?: () => void) {
  const s1 = useDealersData(dealershipId, initialArchived, enabled, onChanged);
  return { ...s1, ...useDealerActions(s1) };
}

export type DealersVM = ReturnType<typeof useDealers>;
