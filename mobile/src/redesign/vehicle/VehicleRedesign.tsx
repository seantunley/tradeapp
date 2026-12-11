/** My car (Car Feed #479), for the owning dealership: the desktop layout on the web from 960 wide, the phone otherwise. */
import React from "react";

import type { VehicleDetailView } from "@/src/features/vehicle/useVehicleDetail";
import { useVehicleSupport } from "../dealerDialogContext";
import { useDesk } from "../tokens";
import { OwnerTrustReport } from "./OwnerTrustReport";
import { OwnershipHistorySheet } from "./Sheets";
import { useVehicleScreen } from "./useVehicleScreen";
import { VehicleDesktop } from "./VehicleDesktop";
import { VehicleMobile } from "./VehicleMobile";

export function VehicleRedesign({ view, backToDesk }: { view: VehicleDetailView; backToDesk?: () => void }) {
  const desk = useDesk();
  const screen = useVehicleScreen(view, desk);
  useVehicleSupport(screen.reference, "Submission details");
  return <>
    {desk ? <VehicleDesktop s={screen} backToDesk={backToDesk} /> : <VehicleMobile s={screen} backToDesk={backToDesk} />}
    {screen.ownershipOpen ? <OwnershipHistorySheet report={view.cartrust} car={screen.title} vin={screen.sub?.vin}
      onClose={screen.closeOwnership} /> : null}
    {screen.trustReportOpen && screen.sub?.id ? <OwnerTrustReport id={screen.sub.id} reference={screen.reference}
      offer={screen.offer.saved} canRecordOffer={screen.canEdit} savingOffer={screen.outcome.saving}
      onRecordOffer={screen.outcome.saveOffer} onClose={screen.closeTrustReport} /> : null}
  </>;
}
