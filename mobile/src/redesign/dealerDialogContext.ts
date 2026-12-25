import { createContext, useCallback, useContext } from "react";
import { useFocusEffect } from "expo-router";

export type DealerDialog = "profile" | "help" | "settings" | "find";
export const DealerDialogContext = createContext<((dialog: DealerDialog) => void) | null>(null);
export const useDealerDialog = () => useContext(DealerDialogContext);

export type VehicleSupport = { reference: string; screen: "Valuation details" | "Give cover vehicle" | "Covers received" };
export const VehicleSupportContext = createContext<{
  register: (details: VehicleSupport) => () => void;
  open: (() => void) | null;
} | null>(null);

export function useVehicleSupport(reference: string | null | undefined, screen: VehicleSupport["screen"]) {
  const register = useContext(VehicleSupportContext)?.register;
  useFocusEffect(useCallback(() => {
    if (reference && /^[A-Za-z0-9][A-Za-z0-9 _-]{0,39}$/.test(reference)) return register?.({ reference, screen });
  }, [reference, register, screen]));
}
