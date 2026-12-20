/** The management sheets load only after an authorised dealer opens one. */
import React, { useState, useSyncExternalStore } from "react";
import { ActivityIndicator } from "react-native";
import { useAuth } from "@/src/context/AuthContext";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";
import { useActingDealership } from "@/src/features/groups/DealershipSwitcher";
import { Btn } from "../../ui";
import { useDesk } from "../../tokens";

const Books = React.lazy(() => import("./Books"));
type Vehicle = { id: string; dealership_id: string; condition_revision?: number; reference?: string };

export function ReconManagement({ vehicle }: { vehicle?: Vehicle }) {
  const { user } = useAuth();
  const acting = useActingDealership();
  const generation = useSyncExternalStore(subscribeAuthGeneration, authGeneration, authGeneration);
  const dealer = acting ?? (user?.dealer_group ? null : user?.dealership_id);
  if (!user?.id || user.role !== "dealer" || !(user.is_manager ?? user.is_pricing_agent) || user.active === false ||
    !dealer || dealer === "all" || (vehicle && vehicle.dealership_id !== dealer)) return null;
  return <Entry key={[generation, user.id, dealer, vehicle?.id, vehicle?.condition_revision].join("|")}
    generation={generation} vehicle={vehicle} />;
}

function Entry({ vehicle, generation }: { vehicle?: Vehicle; generation: number }) {
  const [open, setOpen] = useState(false);
  const desk = useDesk();
  return <>
    <Btn label={vehicle ? "Record invoices" : "Recon costs"} icon={vehicle ? "submissions" : "tradingDesk"}
      small block={!desk} kind="graphite" testID={vehicle ? "recon-invoices" : "recon-costs"}
      onPress={() => setOpen(true)} />
    {open ? <React.Suspense fallback={<ActivityIndicator accessibilityLabel="Loading recon costs" />}>
      <Books generation={generation} vehicle={vehicle} close={() => setOpen(false)} />
    </React.Suspense> : null}
  </>;
}
