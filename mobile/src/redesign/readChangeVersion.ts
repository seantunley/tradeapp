/** Share only concurrent reads of the opaque change signal, never a previously completed response.
 * Session generation also changes on dealership switches; requests from different generations never join.
 */
import { apiFetch } from "@/src/api";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";

let pending: { generation: number; promise: Promise<unknown>; controller: AbortController } | undefined;
subscribeAuthGeneration(() => { pending?.controller.abort(); pending = undefined; });

export function readChangeVersion(generation = authGeneration()): Promise<unknown> {
  if (generation !== authGeneration()) return Promise.reject(new Error("Session changed"));
  if (pending?.generation === generation) return pending.promise;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  const promise: Promise<unknown> = apiFetch("/api/changes", { generation, signal: controller.signal })
    .then((r: any) => {
      if (generation !== authGeneration() || controller.signal.aborted) return null;
      if (r?.version !== null && (typeof r?.version !== "string" || !/^[0-9a-f]+\.[0-9a-f]+$/.test(r.version))) throw new Error("Invalid change signal");
      return r.version;
    })
    .finally(() => {
      clearTimeout(timer);
      if (pending?.promise === promise) pending = undefined;
    });
  pending = { generation, promise, controller };
  return promise;
}
