import { apiFetch } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";

type Values = {
  license_disk_photo: string | null; license_disk_data: string | null;
  photos: Record<string, string>; panel_photos: Record<string, string>;
  recon_items: { photos: string[] }[]; wizard_step?: number;
};
type Snapshot = { id: string; updated_at: string; data: Values };

/** Only the server can resolve a marker, against this same position in the last acknowledged revision. */
export function checkpointValues(data: Values, saved?: Values) {
  const photo = (value: string | null, previous?: string | null) =>
    value && value.length > 64 && value === previous ? { keep_photo: true } : value;
  const group = (all: Record<string, string>, previous?: Record<string, string>) =>
    Object.fromEntries(Object.entries(all).map(([key, value]) => [key, photo(value, previous?.[key])]));
  return {
    ...data,
    license_disk_photo: photo(data.license_disk_photo, saved?.license_disk_photo),
    license_disk_data: photo(data.license_disk_data, saved?.license_disk_data),
    photos: group(data.photos, saved?.photos),
    panel_photos: group(data.panel_photos, saved?.panel_photos),
    recon_items: data.recon_items.map((row, i) => ({
      ...row, photos: row.photos.map((value, j) => photo(value, saved?.recon_items?.[i]?.photos?.[j])),
    })),
  };
}

/** Whether `data` is what `saved` holds. Photos are compared by the form's own strings, never copied. */
export function sameDraft(data: Values, saved?: Values) {
  const a = data as Record<string, unknown>, b = (saved ?? {}) as Record<string, unknown>;
  return !!saved && Object.keys(a).every((k) => k === "wizard_step" || a[k] === b[k] || JSON.stringify(a[k]) === JSON.stringify(b[k]));
}

const newKey = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

/** One writer per form. Capture the session at scheduling time. A second save (including Save draft)
 * waits for the first ID/revision and sends only changes since that acknowledgement. */
export function draftWriter(opened?: Snapshot, interrupted = false, usedKey?: string) {
  const generation = authGeneration();
  const createKey = newKey();
  let saved = opened;
  // The Idempotency-Key this car is submitted with (#1499): the same for each try, also when its draft is opened again
  // after a lost answer. The next car has its own writer, so never this key.
  let submitKey = usedKey;
  let pending = Promise.resolve();
  let closed = false, dropped = false;
  const live = () => !closed && generation === authGeneration();
  const save = (data: Values) => {
    const write = pending.then(async () => {
      if (!live()) throw new Error("Reopen the form to continue.");
      const result = await apiFetch("/api/drafts/checkpoint", {
        method: "POST", generation, body: JSON.stringify({
          id: saved?.id, revision: saved?.updated_at, create_key: createKey, data: checkpointValues(data, saved?.data),
        }),
      });
      if (!result?.draft?.id || !result.draft.updated_at) throw new Error("Couldn’t confirm the draft.");
      saved = { id: result.draft.id, updated_at: result.draft.updated_at, data };
    });
    pending = write.catch(() => { /* silent-ok: the caller reports this save's error. Keep the next save possible. */ });
    return write;
  };
  async function remove() {
    closed = true;
    await pending;
    if (!saved?.id || !saved.updated_at) return;
    await apiFetch(`/api/drafts/${encodeURIComponent(saved.id)}?revision=${encodeURIComponent(saved.updated_at)}`,
      { method: "DELETE", generation });
  }
  /** The form was cleared on purpose (Reset, Save draft, sent): what it still held isn't saved once more. */
  const drop = () => { dropped = true; };
  return { save, remove, live, drop, leaves: (data: Values) => live() && !dropped && !sameDraft(data, saved?.data),
    submitKey: () => (submitKey ??= saved?.id ? `draft-${saved.id}` : createKey), usedKey: () => submitKey,
    renewSubmitKey: () => (submitKey = newKey()),
    settled: () => pending, snapshot: () => saved, opened: !!opened,
    openedStep: opened?.data?.wizard_step, interrupted };
}
export type DraftWriter = ReturnType<typeof draftWriter>;
