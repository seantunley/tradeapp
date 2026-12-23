/** Work that lives only in this page, such as an unfinished vehicle: a page reload would lose it, so nothing in the app
 *  reloads by itself while a check says there is some (#1499). */
const checks = new Set<() => boolean>();

/** Returns how to stop. */
export function guardWork(unsaved: () => boolean): () => void {
  checks.add(unsaved);
  return () => { checks.delete(unsaved); };
}

export const unsavedWork = () => [...checks].some((unsaved) => unsaved());
