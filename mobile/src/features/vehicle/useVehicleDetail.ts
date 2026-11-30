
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
    dealDoneOptimistic,
    isAdmin,
    isOwningDealer,
    user,
    parseMoneyInput,
    dealOfferInput,
  } = vm;
  // Effective deal-outcome boolean. The optimistic override lets the
  // Deal toggle buttons and the Advertising Blurb lock react in the
  // same frame as the user's tap, even before the PATCH /deal round-
  // trip returns. When no override is active we fall through to the
  // server-persisted value on `sub.deal.done`.
  const rawDealDone = (sub as any)?.deal?.done;

  const effectiveDealDone: boolean | null =
    dealDoneOptimistic !== undefined
      ? dealDoneOptimistic
      : rawDealDone === true
        ? true
        : rawDealDone === false
          ? false
          : null;
    const dealerOfferAmount = (sub as any)?.deal?.dealer_offer_zar as
    | number
    | null
    | undefined;
  const dealerOfferAt = (sub as any)?.deal?.dealer_offer_at as
    | string
    | null
    | undefined;
  const canEditDealerOffer =
    !isAdmin && isOwningDealer && !!((user as any)?.is_manager ?? (user as any)?.is_pricing_agent);
  const parsedDealerOffer = parseMoneyInput(dealOfferInput);
  const dealerOfferDirty =
    parsedDealerOffer !== null &&
    parsedDealerOffer !== (dealerOfferAmount ?? null);
  return { ...vm, rawDealDone, effectiveDealDone , dealerOfferAmount, dealerOfferAt, canEditDealerOffer, parsedDealerOffer, dealerOfferDirty };
}

export type VehicleDetailView = ReturnType<typeof deriveVehicleDetailView>;
