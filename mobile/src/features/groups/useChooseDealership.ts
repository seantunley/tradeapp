import { useGlobalSearchParams, useRouter } from "expo-router";
import { chooseDealership } from "./DealershipSwitcher";

/** For the pickers: a group manager chooses a dealership. My Covers was opened for the previous one, so it leaves the
 * address first; the tabs remount on the change and would open it again (#978). Restoring a saved choice keeps it. */
export function useChooseDealership() {
  const router = useRouter();
  const { view } = useGlobalSearchParams<{ view?: string }>();
  return (id: string) => {
    if (view === "covers") router.setParams({ view: undefined });
    chooseDealership(id);
  };
}
