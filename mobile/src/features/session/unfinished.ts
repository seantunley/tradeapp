/**
 * An unfinished valuation is kept when the app itself signs the person out (idle, or the session ended): the form hands it
 * over here and takes it back when the SAME person signs in again and opens the form (#714, review of PR #717).
 *
 * In this tab's memory only, never written to the device: it holds a customer's car and photos. It goes when someone else signs
 * in, when the person signs out on purpose, after KEEP_MS, and with the tab.
 */
type Unfinished = { uid: string; data: unknown };

const KEEP_MS = 12 * 60 * 60_000;
let form: (() => Unfinished | null) | null = null;
let held: (Unfinished & { at: number }) | null = null;

/** The open form says how to read its unfinished work (null: nothing worth keeping). Returns how to stop. */
export function offerUnfinished(read: () => Unfinished | null): () => void {
  form = read;
  return () => { if (form === read) form = null; };
}

/** The app is signing the person out: keep what is open. True when there was something. */
export function holdUnfinished(): boolean {
  const open = form?.() ?? null;
  if (open) held = { ...open, at: Date.now() };
  return !!open;
}

/** The form, opened again: what was kept for this person, once. */
export function takeUnfinished(uid: string): unknown {
  const h = held?.uid === uid ? held : null;
  if (h) held = null;
  return h && Date.now() - h.at < KEEP_MS ? h.data : null;
}

/** Forget it, unless it belongs to `uid` (the person now signing in). */
export function dropUnfinished(uid?: string): void {
  if (!uid || held?.uid !== uid) held = null;
}
