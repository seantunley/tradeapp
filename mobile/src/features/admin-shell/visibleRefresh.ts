/** A bounded refresh loop for a visible admin screen. At most one request is active; no network polling while
 * hidden. Economy mode retains its single read on navigation and installs no timer/listener.
 */
export function startVisibleRefresh(
  read: () => Promise<unknown>, every: number | null, visible: () => boolean,
  subscribe: (resume: () => void) => () => void,
): () => void {
  let stopped = false;
  let running = false;
  let lastStart = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function schedule() {
    if (!stopped && every !== null && !timer) timer = setTimeout(() => {
      timer = undefined;
      void tick();
    }, every);
  }
  async function tick() {
    if (stopped || running) return;
    if (every !== null && !visible()) { schedule(); return; }
    if (timer) { clearTimeout(timer); timer = undefined; }
    running = true;
    lastStart = Date.now();
    try { await read(); }
    catch { /* caller reports failures; a rejected read must not stop future checks */ }
    finally { running = false; schedule(); }
  }
  const unsubscribe = every === null ? () => {} : subscribe(() => {
    if (Date.now() - lastStart >= Math.min(every, 5000)) void tick();
  });
  void tick();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    unsubscribe();
  };
}
