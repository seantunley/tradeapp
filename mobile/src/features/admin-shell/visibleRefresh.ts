// The shell can remount on each navigation. Carry only a start time across mounts, never a response.
let badgeStart: { scope: string; at: number } | undefined;

/** A bounded refresh loop for a visible admin screen. At most one request is active.
 * Economy mode has no recurring timer or subscription. A rapid navigation can defer its one read.
 */
export function startVisibleRefresh(
  read: () => Promise<unknown>, every: number | null, visible: () => boolean,
  subscribe: (resume: () => void) => () => void,
  badgeScope?: string,
): () => void {
  let stopped = false;
  let running = false;
  let lastStart = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function schedule(delay = every) {
    if (!stopped && delay !== null && timer === undefined) timer = setTimeout(() => {
      timer = undefined;
      void tick();
    }, delay);
  }
  async function tick() {
    if (stopped || running) return;
    if (every !== null && !visible()) { schedule(); return; }
    if (badgeScope && badgeStart?.scope === badgeScope) {
      const elapsed = Date.now() - badgeStart.at;
      if (elapsed >= 0 && elapsed < 5000) { schedule(5000 - elapsed); return; }
    }
    if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
    running = true;
    lastStart = Date.now();
    if (badgeScope) badgeStart = { scope: badgeScope, at: lastStart };
    try { await read(); }
    catch { /* silent-ok: the caller reports failures; a rejected read must not stop future checks */ }
    finally { running = false; schedule(); }
  }
  const unsubscribe = every === null ? () => {} : subscribe(() => {
    if (Date.now() - lastStart >= Math.min(every, 5000)) void tick();
  });
  void tick();
  return () => {
    stopped = true;
    if (timer !== undefined) clearTimeout(timer);
    unsubscribe();
  };
}
