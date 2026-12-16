import { createContext } from "react";
import type { MeterScope } from "./readMeter";

export const ReadScope = createContext<MeterScope | undefined>(undefined);

/** Build-time opt-in (a GitHub variable the web build embeds) for hosted development only. */
export function manualMonitoring() {
  return process.env.EXPO_PUBLIC_APP_ECONOMY_MODE === "true";
}

export const OperationsRefresh = createContext({ revision: 0, refresh: () => {} });

/** Give deliberate cold-start reads time to finish; normal mode remains unchanged. */
export function monitoringTimeout(normal: number) {
  return manualMonitoring() ? 45000 : normal;
}
