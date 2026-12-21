import { apiFetch, SessionChanged, storedToken } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";

// A single hand-off to the first mounted provider. Never serve a later mount
// or a credential change from the earlier read, even in the same family.
const read = (generation: number) => apiFetch("/api/auth/me?startup=1", { generation });
const HANDOFF_MS = 1_000;
let warm: { generation: number; selected: Promise<string>; result: Promise<any>; at: number } | undefined;

/** Start on a private web route, before React mounts the provider. */
export function warmSession() {
  if (warm) return;
  const generation = authGeneration();
  const selected = storedToken();
  const result = selected.then(token => {
    if (!token || generation !== authGeneration()) throw new SessionChanged();
    return read(generation);
  });
  const slot = { generation, selected, result, at: Date.now() };
  warm = slot;
  const clear = () => { if (warm === slot) warm = undefined; };
  void result.then(() => setTimeout(clear, HANDOFF_MS), clear);
}

export async function launchRead(generation: number) {
  const slot = warm;
  warm = undefined;
  if (slot && slot.generation === generation) {
    const age = Date.now() - slot.at;
    if (age >= 0 && age < HANDOFF_MS) {
      const selected = await slot.selected;
      if (selected && selected === await storedToken() && generation === authGeneration()) {
        return slot.result;
      }
    }
  }
  return read(generation);
}
