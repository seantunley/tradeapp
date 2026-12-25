/** Recon, service history and condition of a car loaded "Vehicle unseen", once its deal is done (#1533). */
import React from "react";
import { useLocalSearchParams } from "expo-router";

import { useAuth } from "@/src/context/AuthContext";
import { CompleteVehicle } from "@/src/redesign/vehicle/CompleteVehicle";
import { useScopeKey } from "@/src/redesign/useScopeKey";

export default function CompleteVehicleRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { user } = useAuth();
  const scope = useScopeKey();
  if (!user || !id) return null; // a cold link waits for the account
  // One form per user, acting dealership and car: nothing entered for one is ever saved to another.
  return <CompleteVehicle key={`${scope}|${id}`} id={id} />;
}
