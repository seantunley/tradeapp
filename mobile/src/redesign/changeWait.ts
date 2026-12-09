/** Optional bounded event wait. Polling remains the default and the fallback. */
import { apiFetch } from "@/src/api";
export const WAIT_BACKOFF_MS = 60_000;
export const WAIT_TIMEOUT_MS = 20_000;
const opaque = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}\.[0-9a-f]{16}$/.test(v);

export class ChangeWait {
  private baseline: string | null = null;
  private retryAt = 0;
  private failures = 0;
  private controller: AbortController | null = null;
  reset() { this.cancel(); this.baseline = null; this.retryAt = 0; this.failures = 0; }
  private backoff() {
    const ms = Math.min(300_000, WAIT_BACKOFF_MS * 2 ** Math.min(this.failures++, 3));
    this.retryAt = Date.now() + ms * (1 + Math.random() * 0.2);
  }
  cancel() { this.controller?.abort(); this.controller = null; }
  observe(value: unknown) { this.baseline = opaque(value) ? value : null; }
  eligible(now = Date.now()) { return this.baseline !== null && now >= this.retryAt; }
  async read(generation: number): Promise<unknown> {
    const since = this.baseline;
    if (!since || !this.eligible()) throw new Error("Wait unavailable");
    const controller = new AbortController();
    this.controller = controller;
    const timeout = setTimeout(() => controller.abort(), WAIT_TIMEOUT_MS);
    try {
      const reply = await apiFetch("/api/changes/wait?since=" + encodeURIComponent(since), {
        generation, signal: controller.signal,
      });
      if (controller.signal.aborted) throw new Error("Wait cancelled");
      if (reply?.version !== null && !opaque(reply?.version)) throw new Error("Invalid change signal");
      // A different server epoch cannot safely support this single-instance pilot.
      if (!reply.version || reply.version.split(".")[0] !== since.split(".")[0]) {
        this.backoff();
      } else this.failures = 0;
      this.observe(reply.version);
      return reply.version;
    } catch (error) {
      if (this.controller === controller) {
        this.baseline = null;
        this.backoff();
      }
      throw error;
    } finally {
      clearTimeout(timeout);
      if (this.controller === controller) this.controller = null;
    }
  }
}
