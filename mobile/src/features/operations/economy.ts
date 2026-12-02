import { createContext } from "react";

/** Vercel build-time opt-in for hosted development only. */
export function manualMonitoring() {
  return process.env.EXPO_PUBLIC_APP_ECONOMY_MODE === "true";
}

export const OperationsRefresh = createContext({ revision: 0, refresh: () => {} });
