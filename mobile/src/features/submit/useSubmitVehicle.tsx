
import { useSubmitFormState } from "@/src/features/submit/hooks/useSubmitFormState";
import { useVehiclePicker } from "@/src/features/submit/hooks/useVehiclePicker";
import { usePhotosAndRecon } from "@/src/features/submit/hooks/usePhotosAndRecon";
import { useSubmitAction } from "@/src/features/submit/hooks/useSubmitAction";
import { toast } from "@/src/components/feedback/toast";
import { dealershipForNewRecord } from "@/src/features/groups/DealershipSwitcher";
import { useInspectionAudio } from "./useInspectionAudio";

/** State, data loading and handlers of the SubmitVehicle screen, returned as one view model. `seekingCover`: the
 * redesigned Submit's cars all come in through Get cover (#211); every other caller leaves it false. */
export function useSubmitVehicle({ seekingCover = false, dealershipId = null }: { seekingCover?: boolean; dealershipId?: string | null } = {}) {
  const s1 = useSubmitFormState();
  const s2 = { ...s1, ...useVehiclePicker(s1) };
  const s3 = { ...s2, ...usePhotosAndRecon(s2) };
  const s4 = { ...s3, ...useSubmitAction(s3, seekingCover, dealershipId) };
  const target = s4.resubmitDealershipId || dealershipId;
  const inspectionAudio = useInspectionAudio(s4.formEpoch, s4.recordingIds, s4.setRecordingIds,
    () => target ? { "X-Dealership-Id": target } : dealershipForNewRecord());
  // Explicit Reset discards the automatic copy of a new valuation. A draft opened by the dealer stays saved.
  const resetForm = () => {
    if (!s4.writer.opened) {
      void s4.writer.remove().catch(() => toast.warning("Form cleared", "Check Saved drafts for a remaining copy."));
    }
    s4.resetForm();
  };
  return { ...s4, resetForm, inspectionAudio };
}

export type SubmitVehicleVM = ReturnType<typeof useSubmitVehicle>;
