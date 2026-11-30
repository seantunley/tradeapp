
import { useSubmitFields } from "@/src/features/submit/hooks/useSubmitFields";
import { useSubmitDrafts } from "@/src/features/submit/hooks/useSubmitDrafts";

/** Submission form state, drafts (apply, open, save) and reset. */
export function useSubmitFormState() {
  const s1 = useSubmitFields();
  const s2 = { ...s1, ...useSubmitDrafts(s1) };
  return s2;
}
