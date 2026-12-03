
import { useSubmitFormState } from "@/src/features/submit/hooks/useSubmitFormState";
import { useVehiclePicker } from "@/src/features/submit/hooks/useVehiclePicker";
import { usePhotosAndRecon } from "@/src/features/submit/hooks/usePhotosAndRecon";
import { useSubmitAction } from "@/src/features/submit/hooks/useSubmitAction";

/** State, data loading and handlers of the SubmitVehicle screen, returned as one view model. `seekingCover`: the
 * redesigned Submit's cars all come in through Get cover (#211); every other caller leaves it false. */
export function useSubmitVehicle({ seekingCover = false, dealershipId = null }: { seekingCover?: boolean; dealershipId?: string | null } = {}) {
  const s1 = useSubmitFormState();
  const s2 = { ...s1, ...useVehiclePicker(s1) };
  const s3 = { ...s2, ...usePhotosAndRecon(s2) };
  const s4 = { ...s3, ...useSubmitAction(s3, seekingCover, dealershipId) };
  return s4;
}

export type SubmitVehicleVM = ReturnType<typeof useSubmitVehicle>;
