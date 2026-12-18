/** Public app configuration: share only an overlapping read, not a completed response.
 * Feature flags own their five-minute freshness policy; required-update checks keep their own fail-open behaviour.
 */
export const APP_CONFIG_TIMEOUT_MS = 8_000;
type AppConfig = {
  features?: { rewards?: boolean; trading_desk?: boolean; feed_days?: boolean; billing?: boolean; guided_inspection?: boolean };
  min_app_version?: string;
  ios_store_url?: string;
  android_store_url?: string;
};
let pending: { base: string; promise: Promise<AppConfig> } | undefined;

export function readAppConfig(): Promise<AppConfig> {
  const base = (process.env.EXPO_PUBLIC_BACKEND_URL || "").replace(/\/$/, "");
  if (pending?.base === base) return pending.promise;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), APP_CONFIG_TIMEOUT_MS);
  const promise = Promise.resolve().then(async () => {
    const response = await fetch(`${base}/api/app-config`, { signal: abort.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return (await response.json()) as AppConfig;
  }).finally(() => {
    clearTimeout(timer);
    if (pending?.promise === promise) pending = undefined;
  });
  pending = { base, promise };
  return promise;
}
