/** Share only concurrent reads of the opaque change signal, never a previously completed response.
 * Session generation also changes on dealership switches; requests from different generations never join.
 */
import { apiFetch } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";

let pending: { generation: number; promise: Promise<unknown> } | undefined;

export function readChangeVersion(generation = authGeneration()): Promise<unknown> {
  if (generation !== authGeneration()) return Promise.reject(new Error("Session changed"));
  if (pending?.generation === generation) return pending.promise;
  const promise: Promise<unknown> = apiFetch("/api/changes", { generation })
    .then((r: any) => r?.version)
    .finally(() => {
      if (pending?.promise === promise) pending = undefined;
    });
  pending = { generation, promise };
  return promise;
}
