
import { useDealersData } from "@/src/features/dealers/hooks/useDealersData";
import { useDealerActions } from "@/src/features/dealers/hooks/useDealerActions";
import { useDealerRow } from "@/src/features/dealers/hooks/useDealerRow";

/** State, data loading and handlers of the Dealers screen, returned as one view model. */
export function useDealers(dealershipId?: string, initialArchived = false, enabled = true, onChanged?: () => void) {
  const s1 = useDealersData(dealershipId, initialArchived, enabled, onChanged);
  const s2 = { ...s1, ...useDealerActions(s1) };
  const s3 = { ...s2, ...useDealerRow(s2) };
  return s3;
}

export type DealersVM = ReturnType<typeof useDealers>;
