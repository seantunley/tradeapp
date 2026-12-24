/**
 * The session generation: goes up every time the credentials apiFetch sends change (a sign-in, a sign-out, a session
 * lost to a 401, a group manager switching dealership; src/api.ts). Never goes back, so signing out and back in, or
 * A → B → A, still counts as a change. Anything begun under one generation (an open dialog, a late answer) is stale
 * under the next (#252).
 */
let generation = 0;
let person = 0;
const listeners = new Set<() => void>();

export const authGeneration = () => generation;
/**
 * The generation the person now signed in, at this dealership, started with (#1499). It stays the same while their own
 * sign-in is renewed after a security check, so a form they left open can still be saved. A request or a confirmation
 * already under way belongs to authGeneration, never to this.
 */
export const personGeneration = () => person;

/** `samePerson` only where the server has just confirmed that it is still them. Otherwise anyone may be signed in now. */
export function bumpAuthGeneration({ samePerson = false } = {}) {
  generation += 1;
  if (!samePerson) person = generation;
  listeners.forEach((fn) => fn());
}

export function subscribeAuthGeneration(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
