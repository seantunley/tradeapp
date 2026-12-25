/** A random key for one form, one attempt or one run of saves. Not a secret. */
export const newKey = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

/** Whether the server may have done what was asked although its answer didn't say so: no answer, or a failing gateway.
 *  Any 4xx is an answer: it was refused and nothing was written. */
export const answerLost = (e: any) => !(e?.status >= 400 && e?.status < 500);

/** Numbers a draft's saves for the server (backend core/save_runs, #1499): a new run after each answer, so a save whose
 *  answer was lost is known as this form's own, never taken for an edit from another device. */
export function saveRun(from?: { run: string; sent: number }) {
  let run = from?.run ?? newKey(), sent = from?.sent ?? 0;
  return {
    /** Where the run stands, for the form that goes on with it (`from`). */
    at: () => ({ run, sent }),
    next: () => ({ "Idempotency-Key": `${run}.${(sent += 1)}` }),
    answered: () => { run = newKey(); sent = 0; },
  };
}
