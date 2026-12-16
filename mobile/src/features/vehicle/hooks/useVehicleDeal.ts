import { useCallback, useEffect, useRef, useState } from "react";
import { ScrollView, Platform, Keyboard } from "react-native";
import { toast } from "@/src/components/feedback/toast";
import type { DealInfo } from "@/src/types/vehicle";
import { apiFetch } from "@/src/api";
import { type LiveListingsBrand } from "@/src/components/vehicle/modals/LiveListingsModal";
import { type CartrustReport, formatMoneyString } from "@/src/features/vehicle/vehicleTypes";
import type { useVehicleCore } from "@/src/features/vehicle/hooks/useVehicleCore";
import type { useVehicleIdentity } from "@/src/features/vehicle/hooks/useVehicleIdentity";

/** Deal tracking: My Offer and the deal outcome. The buy-in, profit and profit PDF are retired (#819, #833). */
export function useVehicleDeal(prev: ReturnType<typeof useVehicleCore> & ReturnType<typeof useVehicleIdentity>) {
  const {
    id,
    isCoverMode,
    sub,
    setSub,
  } = prev;
  const [dealSaving, setDealSaving] = useState(false);
  // Dealer's OWN pre-purchase offer to the seller (My Offer), kept as a string so the user can freely type.
  const [dealOfferInput, setDealOfferInput] = useState("");
  // Whether the collapsible past-offer history under the Dealer Offer
  // card is expanded. Closed by default — the current amount is what
  // matters day-to-day; history is a "look under the hood" gesture.
  const [dealerOfferHistoryOpen, setDealerOfferHistoryOpen] = useState(false);
  // Assign-Suppliers modal (managerial-only). The modal loads the
  // dealership's supplier catalog itself; we just gate visibility here.
  const [assignSuppliersOpen, setAssignSuppliersOpen] = useState(false);
  // Deal outcome optimistic UI — holds the local-overridden boolean
  // (true / false / null) while a PATCH is in flight so the Deal
  // toggles reflect taps instantly, and we revert on error.
  const [dealDoneOptimistic, setDealDoneOptimistic] =
    useState<boolean | null | undefined>(undefined);
  // Live-listings modal (Feb 2027 Change 13). Both brand sub-views
  // stay mounted while this is open so the model picker state inside
  // each brand card persists across brand switches and open / close
  // sessions — see LiveListingsModal.
  const [liveListingsOpen, setLiveListingsOpen] = useState(false);
  const [liveListingsBrand, setLiveListingsBrand] =
    useState<LiveListingsBrand>("autotrader");
  // Whenever the server-side `sub.deal` changes, mirror My Offer into the local form state.
  const serverDeal = sub?.deal as DealInfo | null | undefined;
  const dealKey = JSON.stringify([serverDeal?.done, serverDeal?.dealer_offer_zar]);
  const [seenDealKey, setSeenDealKey] = useState<string | null>(null);
  if (dealKey !== seenDealKey) {
    setSeenDealKey(dealKey);
    setDealOfferInput(serverDeal?.dealer_offer_zar != null ? formatMoneyString(String(serverDeal.dealer_offer_zar)) : "");
  }
  const parseMoneyInput = (raw: string): number | null => {
    // Accept "R 450 000", "450,000", "450000.50" — strips spaces, commas
    // and any leading "R". Returns null when the field is empty.
    const s = (raw || "").trim().replace(/[Rr]/g, "").replace(/[,\s]/g, "");
    if (!s) return null;
    const n = Number(s);
    return isFinite(n) ? n : null;
  };
  const fmtZar = (v: number | null | undefined) => {
    if (v == null || !isFinite(Number(v))) return "—";
    return `R ${Math.round(Number(v)).toLocaleString("en-ZA")}`;
  };
  // Deal-outcome toggle handler used by DealOutcomeCard. Flips the
  // local `dealDoneOptimistic` state BEFORE awaiting the PATCH so the
  // Deal Done / No Deal buttons react instantly. On success we clear
  // the optimistic override and let the server-returned `deal.done`
  // drive the UI; on failure we clear the override (reverting the
  // visual toggle to the persisted value) and surface a toast/alert.
  const setDealOutcomeOptimistic = useCallback(
    async (val: boolean | null) => {
      if (!sub) return;
      setDealDoneOptimistic(val);
      setDealSaving(true);
      try {
        const data = await apiFetch(`/api/submissions/${sub.id}/deal`, {
          method: "PATCH",
          body: JSON.stringify({ done: val }),
        });
        setSub((prev) => (prev ? { ...prev, deal: data.deal } : prev));
        setDealDoneOptimistic(undefined);
      } catch (e: any) {
        setDealDoneOptimistic(undefined);
        toast.error("Couldn't update the deal outcome", e);
      } finally {
        setDealSaving(false);
      }
    },
    [sub],
  );
  // Force the scroll view back to the top whenever we land on this
  // page in cover-mode (or when the submission id changes). Without
  // this, tapping a covered card from the /cover list occasionally
  // opened the vehicle detail scrolled down to the price bar, which
  // felt like it "jumped into the price input" instead of the top of
  // the valuation.
  const scrollRef = useRef<ScrollView | null>(null);
  useEffect(() => {
    if (!id) return;
    // Defer until after the initial layout so RN's ScrollView has a
    // frame to work against.
    const t = setTimeout(() => {
      try {
        scrollRef.current?.scrollTo({ x: 0, y: 0, animated: false });
      } catch { /* silent-ok: the scroll view may be gone already */ }
    }, 0);
    return () => clearTimeout(t);
  }, [id, isCoverMode]);
  // Track keyboard height so the cover-placement bar lifts above the
  // on-screen keyboard on native. On web the browser reflows the layout
  // automatically so we skip the listeners.
  const [kbHeight, setKbHeight] = useState(0);
  useEffect(() => {
    if (Platform.OS === "web") return;
    const showEvt = Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const hideEvt = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";
    const s = Keyboard.addListener(showEvt, (e) => setKbHeight(e?.endCoordinates?.height || 0));
    const h = Keyboard.addListener(hideEvt, () => setKbHeight(0));
    return () => { s.remove(); h.remove(); };
  }, []);
  const [cartrust, setCartrust] = useState<CartrustReport | null>(null);

  return {
    dealSaving,
    setDealSaving,
    dealOfferInput,
    setDealOfferInput,
    dealerOfferHistoryOpen,
    setDealerOfferHistoryOpen,
    assignSuppliersOpen,
    setAssignSuppliersOpen,
    dealDoneOptimistic,
    setDealDoneOptimistic,
    liveListingsOpen,
    setLiveListingsOpen,
    liveListingsBrand,
    setLiveListingsBrand,
    parseMoneyInput,
    fmtZar,
    setDealOutcomeOptimistic,
    scrollRef,
    kbHeight,
    setKbHeight,
    cartrust,
    setCartrust,
  };
}
