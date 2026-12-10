/** My car (Car Feed #479), for the owning dealership: the desktop layout on the web from 960 wide, the phone otherwise. */
import React from "react";

import type { VehicleDetailView } from "@/src/features/vehicle/useVehicleDetail";
import { useDesk } from "../tokens";
import { useVehicleScreen } from "./useVehicleScreen";
import { VehicleDesktop } from "./VehicleDesktop";
import { VehicleMobile } from "./VehicleMobile";

export function VehicleRedesign({ view }: { view: VehicleDetailView }) {
  const desk = useDesk();
  const screen = useVehicleScreen(view, desk);
  return desk ? <VehicleDesktop s={screen} /> : <VehicleMobile s={screen} />;
}
