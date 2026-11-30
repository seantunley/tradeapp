import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ScrollView, Platform, Alert, Keyboard } from "react-native";
import * as WebBrowser from "expo-web-browser";
import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";
import type { DealInfo } from "@/src/types/vehicle";
import { apiFetch } from "@/src/api";
import { storage } from "@/src/utils/storage";
import { TOKEN_KEY } from "@/src/api";
import { type LiveListingsBrand } from "@/src/components/vehicle/modals/LiveListingsModal";
import { type OutcomeChoice, type CartrustReport, formatMoneyString } from "@/src/features/vehicle/vehicleTypes";
import type { useVehicleCore } from "@/src/features/vehicle/hooks/useVehicleCore";
import type { useVehicleIdentity } from "@/src/features/vehicle/hooks/useVehicleIdentity";

/** Deal tracking: purchase, reconditioning, sale, profit and the profit PDF. */
export function useVehicleDeal(prev: ReturnType<typeof useVehicleCore> & ReturnType<typeof useVehicleIdentity>) {
  const {
    colors,
    id,
    isCoverMode,
    sub,
    setSub,
  } = prev;
  // ---- Deal Tracking state ----------------------------------------------
  // Local input state for the four editable numeric fields — kept as
  // strings so the user can freely type (backend coerces on save). The
  // canonical persisted deal lives inside `sub.deal`.
  const [dealSaving, setDealSaving] = useState(false);
  const [dealDoneChoice, setDealDoneChoice] = useState<OutcomeChoice>("pending");
  const [dealSoldChoice, setDealSoldChoice] = useState<OutcomeChoice>("pending");
  const [dealPurchaseInput, setDealPurchaseInput] = useState("");
  const [dealReconInput, setDealReconInput] = useState("");
  const [dealSaleInput, setDealSaleInput] = useState("");
  // Dealer's OWN pre-purchase offer to the seller. Gates the rest of
  // the Deal Tracking flow — until this is set, Stage 1 / Stage 2 are
  // hidden. Only pricing agents ("managerial access") on the owning
  // dealership can set it.
  const [dealOfferInput, setDealOfferInput] = useState("");
  // Whether the collapsible past-offer history under the Dealer Offer
  // card is expanded. Closed by default — the current amount is what
  // matters day-to-day; history is a "look under the hood" gesture.
  const [dealerOfferHistoryOpen, setDealerOfferHistoryOpen] = useState(false);
  const [dealPdfDownloading, setDealPdfDownloading] = useState(false);
  // Assign-Suppliers modal (managerial-only). The modal loads the
  // dealership's supplier catalog itself; we just gate visibility here.
  const [assignSuppliersOpen, setAssignSuppliersOpen] = useState(false);
  // Deal outcome optimistic UI — holds the local-overridden boolean
  // (true / false / null) while a PATCH is in flight so the Deal
  // toggles reflect taps instantly, and we revert on error. The
  // legacy Deal Tracking state (dealDoneChoice / dealSoldChoice /
  // dealPurchaseInput / …) is still kept in the file so the numerous
  // downstream prop drills don't churn, but it is no longer rendered.
  const [dealDoneOptimistic, setDealDoneOptimistic] =
    useState<boolean | null | undefined>(undefined);
  // Live-listings modal (Feb 2027 Change 13). Both brand sub-views
  // stay mounted while this is open so the model picker state inside
  // each brand card persists across brand switches and open / close
  // sessions — see LiveListingsModal.
  const [liveListingsOpen, setLiveListingsOpen] = useState(false);
  const [liveListingsBrand, setLiveListingsBrand] =
    useState<LiveListingsBrand>("autotrader");
  // Whenever the server-side `sub.deal` changes, mirror BOTH the tri-
  // state choices and the numeric fields into the local form state so
  // the UI reflects persisted values on load.
  useEffect(() => {
    const d = (sub as any)?.deal as DealInfo | null | undefined;
    setDealDoneChoice(
      d?.done === true ? "yes" : d?.done === false ? "no" : "pending",
    );
    // Stage 2 default when the deal is done but no sale answer yet is
    // "no" (Not yet) — no "pending" option per user spec. When the
    // deal isn't done, Stage 2 is hidden anyway so the value is moot.
    setDealSoldChoice(
      d?.sold === true
        ? "yes"
        : d?.sold === false
          ? "no"
          : d?.done === true
            ? "no"
            : "pending",
    );
    setDealPurchaseInput(
      d?.purchase_price_zar != null
        ? formatMoneyString(String(d.purchase_price_zar))
        : ""
    );
    setDealReconInput(
      d?.recon_cost_zar != null
        ? formatMoneyString(String(d.recon_cost_zar))
        : ""
    );
    setDealSaleInput(
      d?.sale_price_zar != null
        ? formatMoneyString(String(d.sale_price_zar))
        : ""
    );
    setDealOfferInput(
      d?.dealer_offer_zar != null
        ? formatMoneyString(String(d.dealer_offer_zar))
        : ""
    );
  }, [
    (sub as any)?.deal?.done,
    (sub as any)?.deal?.sold,
    (sub as any)?.deal?.purchase_price_zar,
    (sub as any)?.deal?.recon_cost_zar,
    (sub as any)?.deal?.sale_price_zar,
    (sub as any)?.deal?.dealer_offer_zar,
  ]);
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
  const patchDeal = useCallback(
    async (
      patch: Partial<{
        done: boolean | null;
        purchase_price_zar: number | null;
        sold: boolean | null;
        recon_cost_zar: number | null;
        sale_price_zar: number | null;
        dealer_offer_zar: number | null;
      }>,
    ) => {
      if (!sub) return;
      setDealSaving(true);
      try {
        const data = await apiFetch(`/api/submissions/${sub.id}/deal`, {
          method: "PATCH",
          body: JSON.stringify(patch),
        });
        setSub((prev) =>
          prev ? { ...prev, deal: data.deal, deal_profit: data.profit } : prev,
        );
      } catch (e: any) {
        if (Platform.OS === "web") {
          (globalThis as any).alert?.(e?.message || "Failed to update deal.");
        } else {
          Alert.alert("Update failed", e?.message || "Please try again.");
        }
      } finally {
        setDealSaving(false);
      }
    },
    [sub],
  );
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
        setSub((prev) =>
          prev ? { ...prev, deal: data.deal, deal_profit: data.profit } : prev,
        );
        setDealDoneOptimistic(undefined);
      } catch (e: any) {
        setDealDoneOptimistic(undefined);
        if (Platform.OS === "web") {
          (globalThis as any).alert?.(e?.message || "Couldn't update deal outcome.");
        } else {
          Alert.alert("Update failed", e?.message || "Please try again.");
        }
      } finally {
        setDealSaving(false);
      }
    },
    [sub],
  );
  // ---- Explicit "Update Profit Analysis" save ----------------------------
  // We used to save numeric fields on blur, but if the user tapped the
  // back arrow before the field lost focus their last edit was silently
  // dropped. Now we hold pending edits in state and commit them ALL
  // together via a single PATCH when the user hits "Update Profit
  // Analysis". `dealFinancialsDirty` compares the current inputs to the
  // persisted values so we can enable/disable the button accordingly.
  // When the dealer flips Stage 1 to Yes, Stage 2 must have a definite
  // answer — either "yes" (sold) or "no" (not yet). If it's still on
  // the initial "pending" default from before Stage 1 was answered,
  // drop it to "no" so the buttons visibly reflect the correct state.
  useEffect(() => {
    if (dealDoneChoice === "yes" && dealSoldChoice === "pending") {
      setDealSoldChoice("no");
    }
  }, [dealDoneChoice, dealSoldChoice]);
  const choiceToApi = (c: OutcomeChoice): boolean | null =>
    c === "yes" ? true : c === "no" ? false : null;
  const dealFinancialsDirty = useMemo(() => {
    const d = (sub as any)?.deal as DealInfo | null | undefined;
    const persistedDone = d?.done === true ? "yes" : d?.done === false ? "no" : "pending";
    const persistedSold = d?.sold === true ? "yes" : d?.sold === false ? "no" : "pending";
    const cur = {
      done: dealDoneChoice,
      sold: dealSoldChoice,
      purchase_price_zar: parseMoneyInput(dealPurchaseInput),
      recon_cost_zar: parseMoneyInput(dealReconInput),
      sale_price_zar: parseMoneyInput(dealSaleInput),
    };
    return (
      cur.done !== persistedDone ||
      cur.sold !== persistedSold ||
      cur.purchase_price_zar !== (d?.purchase_price_zar ?? null) ||
      cur.recon_cost_zar !== (d?.recon_cost_zar ?? null) ||
      cur.sale_price_zar !== (d?.sale_price_zar ?? null)
    );
  }, [
    sub,
    dealDoneChoice,
    dealSoldChoice,
    dealPurchaseInput,
    dealReconInput,
    dealSaleInput,
  ]);
  const saveDealFinancials = useCallback(async () => {
    if (!dealFinancialsDirty) return;
    // Client-side guard mirroring the backend: sold=yes needs
    // done=yes first (recording a sale before a purchase makes no
    // sense).
    if (dealSoldChoice === "yes" && dealDoneChoice !== "yes") {
      if (Platform.OS === "web") {
        (globalThis as any).alert?.(
          "Mark the purchase as done before recording a sale.",
        );
      } else {
        Alert.alert(
          "Purchase not confirmed",
          "Mark the purchase as done before recording a sale.",
        );
      }
      return;
    }
    // Build the patch. Only include the sale block when the purchase
    // is confirmed — otherwise the backend cascades sold to null
    // anyway.
    await patchDeal({
      done: choiceToApi(dealDoneChoice),
      purchase_price_zar:
        dealDoneChoice === "yes" ? parseMoneyInput(dealPurchaseInput) : null,
      sold: dealDoneChoice === "yes" ? choiceToApi(dealSoldChoice) : null,
      recon_cost_zar:
        dealDoneChoice === "yes" && dealSoldChoice === "yes"
          ? parseMoneyInput(dealReconInput)
          : null,
      sale_price_zar:
        dealDoneChoice === "yes" && dealSoldChoice === "yes"
          ? parseMoneyInput(dealSaleInput)
          : null,
    });
  }, [
    dealFinancialsDirty,
    patchDeal,
    dealDoneChoice,
    dealSoldChoice,
    dealPurchaseInput,
    dealReconInput,
    dealSaleInput,
  ]);
  const handleDownloadProfitPdf = useCallback(async () => {
    if (!sub) return;
    setDealPdfDownloading(true);
    try {
      const url = `/api/submissions/${sub.id}/profit-analysis.pdf`;
      if (Platform.OS === "web") {
        // Fetch as blob + trigger a download link so the browser respects
        // our Content-Disposition filename instead of opening in-tab.
        // Auth token lives in SecureStore (persisted via `secureSet`),
        // so we MUST read it back with `secureGet` — the earlier
        // `storage.getItem` variant looked in AsyncStorage and always
        // resolved to null, which made the fetch fire without an
        // Authorization header → backend 401 → user saw "Download
        // failed (401)".
        const token = await storage.secureGet<string>(TOKEN_KEY, "");
        const base =
          process.env.EXPO_PUBLIC_BACKEND_URL ||
          (globalThis as any).location?.origin ||
          "";
        const res = await fetch(`${base}${url}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        if (!res.ok) throw new Error(`Download failed (${res.status})`);
        const blob = await res.blob();
        const objectUrl = URL.createObjectURL(blob);
        const a = (globalThis as any).document?.createElement("a");
        if (a) {
          a.href = objectUrl;
          a.download = `profit_analysis_${sub.reference || sub.id}.pdf`;
          a.click();
        }
        setTimeout(() => URL.revokeObjectURL(objectUrl), 500);
      } else {
        // Native (iOS / Android) — open the PDF inline in the in-app
        // WebBrowser, exactly like the reconditioning sheet does.
        // Previously the profit sheet went straight to a Share sheet
        // via FileSystem.downloadAsync + Sharing.shareAsync, which felt
        // heavier than needed — user just wants to preview.
        const token = await storage.secureGet<string>(TOKEN_KEY, "");
        const base = process.env.EXPO_PUBLIC_BACKEND_URL || "";
        try {
          const previewUrl = `${base}${url}?access_token=${encodeURIComponent(token || "")}`;
          const opened = await WebBrowser.openBrowserAsync(previewUrl, {
            dismissButtonStyle: "close",
            controlsColor: colors.text,
            toolbarColor: colors.paper,
            enableBarCollapsing: true,
          });
          if (opened.type === "cancel" || opened.type === "dismiss") return;
        } catch (previewErr) {
          // Only fall back to Sharing if the in-app browser fails —
          // download to cache then hand off to the OS share sheet so
          // the user isn't dead-ended.
          // eslint-disable-next-line no-console
          console.error("[profit-pdf] preview failed:", previewErr);
          const dest = `${FileSystem.cacheDirectory}profit_${sub.id}.pdf`;
          const dl = await FileSystem.downloadAsync(`${base}${url}`, dest, {
            headers: token ? { Authorization: `Bearer ${token}` } : {},
          });
          if (dl.status >= 200 && dl.status < 300) {
            const canShare = await Sharing.isAvailableAsync();
            if (canShare) {
              await Sharing.shareAsync(dl.uri, {
                mimeType: "application/pdf",
                dialogTitle: "Profit Analysis",
                UTI: "com.adobe.pdf",
              });
              return;
            }
          }
          throw new Error(`Download failed (${dl.status})`);
        }
      }
    } catch (e: any) {
      if (Platform.OS === "web") {
        (globalThis as any).alert?.(e?.message || "Failed to download PDF.");
      } else {
        Alert.alert("Download failed", e?.message || "Please try again.");
      }
    } finally {
      setDealPdfDownloading(false);
    }
  }, [sub]);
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
      } catch {
        // no-op
      }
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
    dealDoneChoice,
    setDealDoneChoice,
    dealSoldChoice,
    setDealSoldChoice,
    dealPurchaseInput,
    setDealPurchaseInput,
    dealReconInput,
    setDealReconInput,
    dealSaleInput,
    setDealSaleInput,
    dealOfferInput,
    setDealOfferInput,
    dealerOfferHistoryOpen,
    setDealerOfferHistoryOpen,
    dealPdfDownloading,
    setDealPdfDownloading,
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
    patchDeal,
    setDealOutcomeOptimistic,
    choiceToApi,
    dealFinancialsDirty,
    saveDealFinancials,
    handleDownloadProfitPdf,
    scrollRef,
    kbHeight,
    setKbHeight,
    cartrust,
    setCartrust,
  };
}
