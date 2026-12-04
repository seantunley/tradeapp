/** Redesigned vehicle detail (07), for the owning dealership: desktop at 1024 and wider on the web, phone otherwise. */
import React from "react";
import { Platform, useWindowDimensions } from "react-native";

import type { VehicleDetailView } from "@/src/features/vehicle/useVehicleDetail";
import { COLUMN } from "../tokens";
import { useVehicleScreen } from "./useVehicleScreen";
import { VehicleDesktop } from "./VehicleDesktop";
import { VehicleMobile } from "./VehicleMobile";

export function VehicleRedesign({ view }: { view: VehicleDetailView }) {
  const screen = useVehicleScreen(view);
  const { width } = useWindowDimensions();
  return Platform.OS === "web" && width >= COLUMN.wideFrom ? <VehicleDesktop s={screen} /> : <VehicleMobile s={screen} />;
}
