import { apiFetch } from "@/src/api";
import { authGeneration, personGeneration } from "@/src/context/authGeneration";
import { answerLost, newKey, saveRun } from "@/src/utils/saveRun";
import type { DeviceLocation } from "./carLocation";

type Values = {
  license_disk_photo: string | null; license_disk_data: string | null;
  photos: Record<string, string>; panel_photos: Record<string, string>;
  recon_items: { photos: string[] }[]; wizard_step?: number;
};
type Snapshot = { id: string; updated_at: string; data: Values };

/** Only the server can resolve a marker, against this same position in the draft it holds: the last acknowledged
 *  revision, or a later save whose answer was lost. `held` is each of those; a photo is left out only when all have it. */
export function checkpointValues(data: Values, ...held: Values[]) {
  const photo = (value: string | null, at: (from: Values) => string | null | undefined) =>
    value && value.length > 64 && held.length && held.every((from) => at(from) === value) ? { keep_photo: true } : value;
  const group = (field: "photos" | "panel_photos") =>
    Object.fromEntries(Object.entries(data[field]).map(([key, value]) => [key, photo(value, (from) => from[field]?.[key])]));
  return {
    ...data,
    license_disk_photo: photo(data.license_disk_photo, (from) => from.license_disk_photo),
    license_disk_data: photo(data.license_disk_data, (from) => from.license_disk_data),
    photos: group("photos"),
    panel_photos: group("panel_photos"),
    recon_items: data.recon_items.map((row, i) => ({
      ...row, photos: row.photos.map((value, j) => photo(value, (from) => from.recon_items?.[i]?.photos?.[j])),
    })),
  };
}

/** Whether `data` is what `saved` holds. Photos are compared by the form's own strings, never copied. */
export function sameDraft(data: Values, saved?: Values) {
  const a = data as Record<string, unknown>, b = (saved ?? {}) as Record<string, unknown>;
  return !!saved && Object.keys(a).every((k) => k === "wizard_step" || a[k] === b[k] || JSON.stringify(a[k]) === JSON.stringify(b[k]));
}

/** What a form's writer hands to the next one when the app signs the person out over it (#714, #1499), so it is still the
 *  same form for the server: the same draft, saved or not, and the same car. */
export type KeptWriter = {
  saved?: Snapshot; createKey: string; submitKey?: string; run: { run: string; sent: number }; lost: Values[];
};

/** One writer per form, for the person who opened it: never for the next one, nor for another dealership. Their own
 * renewed sign-in carries on (#1499); each request names the session it goes out under. A second save (including Save
 * draft) waits for the first ID/revision and sends only changes since that acknowledgement. `kept`: goes on with the form
 * another writer had. */
export function draftWriter(draft?: Snapshot, kept?: KeptWriter) {
  const person = personGeneration();
  const opened = kept ? kept.saved : draft;
  const createKey = kept?.createKey ?? newKey();
  let saved = opened;
  // The Idempotency-Key this car is submitted with (#1499): the same for each try, also when its draft is opened again
  // after a lost answer. The server knows a create key and `draft-<id>` of the draft it made as one (core/save_runs).
  // The next car has its own writer, so never this key. Another car sent from this same form is numbered, not random:
  // opened again from its draft, it comes to the same number.
  let submitKey = kept?.submitKey;
  const firstKey = () => (submitKey ??= saved?.id ? `draft-${saved.id}` : createKey);
  const nextKey = () => {
    const [form, number = "1"] = firstKey().split(".");
    return (submitKey = `${form}.${Number(number) + 1}`);
  };
  // Saves whose answer was lost, since the last one that came (#1499): the draft may hold any of them.
  const run = saveRun(kept?.run);
  let lost: Values[] = kept ? [...kept.lost] : [];
  let sending: Values | null = null;
  let pending = Promise.resolve();
  let closed = false, dropped = false;
  const live = () => !closed && person === personGeneration();
  let placed: string | null | undefined; // when the position was read that the draft was last saved with
  /** `location`: see draftLocation in ./carLocation. It is no part of what the form holds, so its arrival never causes a
   *  save. One that came after the last save goes out as the form is left. */
  const save = (data: Values, location?: DeviceLocation | null) => {
    const write = pending.then(async () => {
      if (!live()) throw new Error("Reopen the form to continue.");
      sending = data;
      const result = await apiFetch("/api/drafts/checkpoint", {
        method: "POST", generation: authGeneration(), headers: run.next(), body: JSON.stringify({
          id: saved?.id, revision: saved?.updated_at, create_key: createKey, loaded_location: location,
          data: saved ? checkpointValues(data, saved.data, ...lost) : data, // no draft known yet: every photo goes
        }),
      }).catch((e: unknown) => {
        if (answerLost(e)) lost.push(data);
        throw e;
      }).finally(() => { sending = null; });
      if (!result?.draft?.id || !result.draft.updated_at) throw new Error("Couldn’t confirm the draft.");
      saved = { id: result.draft.id, updated_at: result.draft.updated_at, data };
      if (location !== undefined) placed = location?.status === "ok" ? location.read_at : null;
      lost = [];
      run.answered();
    });
    pending = write.catch(() => { /* silent-ok: the caller reports this save's error. Keep the next save possible. */ });
    return write;
  };
  async function remove() {
    closed = true;
    await pending;
    if (person !== personGeneration() || (!saved && !lost.length)) return;
    // A draft whose first answer never came is known by its create key alone.
    const at = saved ? `${encodeURIComponent(saved.id)}?revision=${encodeURIComponent(saved.updated_at)}` : `${createKey}?created=true`;
    await apiFetch(`/api/drafts/${at}`, { method: "DELETE", generation: authGeneration(), headers: run.next() });
  }
  /** The form was cleared on purpose (Reset, Save draft, sent): what it still held isn't saved once more. */
  const drop = () => { dropped = true; };
  /** Whether the draft lacks something of this form. `data` null: only a position can be new. */
  const leaves = (data: Values | null, location?: DeviceLocation | null) => live() && !dropped
    && ((location?.status === "ok" && location.read_at !== placed) || (!!data && !sameDraft(data, saved?.data)));
  return { save, remove, live, drop, leaves,
    submitKey: firstKey, nextSubmitKey: nextKey,
    /** For the form this one becomes after a sign-out. A save still on its way counts as one whose answer was lost. */
    keep: (): KeptWriter => ({ saved, createKey, submitKey, run: run.at(), lost: sending ? [...lost, sending] : [...lost] }),
    settled: () => pending, snapshot: () => saved, opened: !!opened,
    openedStep: opened?.data?.wizard_step, interrupted: !!kept };
}
export type DraftWriter = ReturnType<typeof draftWriter>;
