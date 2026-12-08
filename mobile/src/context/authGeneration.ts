/**
 * The session generation: goes up every time the credentials apiFetch sends change (a sign-in, a sign-out, a session
 * lost to a 401, a group manager switching dealership; src/api.ts). Never goes back, so signing out and back in, or
 * A → B → A, still counts as a change. Anything begun under one generation (an open dialog, a late answer) is stale
 * under the next (#252).
 */
let generation = 0;
const listeners = new Set<() => void>();

export const authGeneration = () => generation;

export function bumpAuthGeneration() {
  generation += 1;
  listeners.forEach((fn) => fn());
}

export function subscribeAuthGeneration(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
