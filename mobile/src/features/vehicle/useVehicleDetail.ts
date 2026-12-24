
import { useVehicleCore } from "@/src/features/vehicle/hooks/useVehicleCore";
import { useVehicleIdentity } from "@/src/features/vehicle/hooks/useVehicleIdentity";
import { useVehicleDeal } from "@/src/features/vehicle/hooks/useVehicleDeal";
import { useVehicleData } from "@/src/features/vehicle/hooks/useVehicleData";
import { useVehicleActions } from "@/src/features/vehicle/hooks/useVehicleActions";
import { useVehicleDocuments } from "@/src/features/vehicle/hooks/useVehicleDocuments";

/** State, data loading and every handler of the VehicleDetail screen, returned as one view model. */
export function useVehicleDetail() {
  const s1 = useVehicleCore();
  const s2 = { ...s1, ...useVehicleIdentity(s1) };
  const s3 = { ...s2, ...useVehicleDeal(s2) };
  const s4 = { ...s3, ...useVehicleData(s3) };
  const s5 = { ...s4, ...useVehicleActions(s4) };
  const s6 = { ...s5, ...useVehicleDocuments(s5) };
  return s6;
}

export type VehicleDetailVM = ReturnType<typeof useVehicleDetail>;

/** Values derived once the screen has its data (`sub` is present). */
export function deriveVehicleDetailView(vm: VehicleDetailVM & { sub: NonNullable<VehicleDetailVM["sub"]> }) {
  const {
    sub,
    isAdmin,
    isOwningDealer,
    user,
    parseMoneyInput,
    dealOfferInput,
  } = vm;
  const rawDealDone = sub?.deal?.done;
  const effectiveDealDone: boolean | null = rawDealDone === true ? true : rawDealDone === false ? false : null;
    const dealerOfferAmount = sub?.deal?.dealer_offer_zar as
    | number
    | null
    | undefined;
  const dealerOfferAt = sub?.deal?.dealer_offer_at as
    | string
    | null
    | undefined;
  const canEditDealerOffer =
    !isAdmin && isOwningDealer && !!(user?.is_manager ?? user?.is_pricing_agent);
  const parsedDealerOffer = parseMoneyInput(dealOfferInput);
  const dealerOfferDirty =
    parsedDealerOffer !== null &&
    parsedDealerOffer !== (dealerOfferAmount ?? null);
  return { ...vm, rawDealDone, effectiveDealDone , dealerOfferAmount, dealerOfferAt, canEditDealerOffer, parsedDealerOffer, dealerOfferDirty };
}

export type VehicleDetailView = ReturnType<typeof deriveVehicleDetailView>;
