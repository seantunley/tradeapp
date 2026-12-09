/**
 * When the person last did something in the app (#714): a click, key, touch or scroll (SessionKeeper marks these), or a
 * change they sent (src/api.ts marks every write that is not part of signing in or renewing). One value for the whole
 * app, so the keeper and the requests agree; no imports, so api.ts can use it without a cycle.
 */
let last = Date.now();

/** Work happened now (no argument), or at a time another tab reported (it only ever moves the value forward). */
export const markActivity = (at?: number) => {
  last = at === undefined ? Date.now() : Math.max(last, at);
};

export const lastActivityAt = () => last;
