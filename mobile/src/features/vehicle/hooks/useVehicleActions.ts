import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Platform, Alert } from "react-native";
import { useFocusEffect } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import type { ReportOrder } from "@/src/types/vehicle";
import { PHOTO_ORDER } from "@/src/types/vehicle";
import { apiFetch, grantedUrl } from "@/src/api";
import { storage } from "@/src/utils/storage";
import { TOKEN_KEY } from "@/src/api";
import { CarouselPhoto } from "@/src/components/PhotoCarousel";
import { formatZAR, parseRand } from "@/src/utils/format";
import { resolvePhoto, confirmAsync } from "@/src/utils/vehicle-detail";
import { SCAN_BUFFER_KEY, SCAN_PARSED_KEY, SCAN_PHOTO_KEY } from "@/src/features/vehicle/constants";
import type { useVehicleCore } from "@/src/features/vehicle/hooks/useVehicleCore";
import type { useVehicleIdentity } from "@/src/features/vehicle/hooks/useVehicleIdentity";
import type { useVehicleDeal } from "@/src/features/vehicle/hooks/useVehicleDeal";
import type { useVehicleData } from "@/src/features/vehicle/hooks/useVehicleData";

/** CarTrust viewer, admin pricing and declining, and the AI tools. */
export function useVehicleActions(prev: ReturnType<typeof useVehicleCore> & ReturnType<typeof useVehicleIdentity> & ReturnType<typeof useVehicleDeal> & ReturnType<typeof useVehicleData>) {
  const {
    id,
    attach,
    openAdBlurb,
    router,
    sub,
    setSub,
    setPriceModal,
    priceInput,
    setPriceInput,
    notesInput,
    setNotesInput,
    changeCommentInput,
    setChangeCommentInput,
    setSubmittingPrice,
    setAnalysing,
    setEstimatingTyres,
    setDeclineModal,
    declineNote,
    setDeclineNote,
    setDeclining,
    cartrust,
    KREDO_VIN_HISTORY_DEALER_COST_ZAR,
    setExpired,
  } = prev;
  const openCartrust = async () => {
    if (!cartrust || !sub) return;
    try {
      // On native we hand the URL DIRECTLY to expo-web-browser so iOS
      // opens the PDF inline in Safari View Controller (full scroll +
      // zoom + built-in share) instead of the share sheet. To keep the
      // endpoint authenticated the link carries a five-minute download grant for this one path (grantedUrl),
      // never the sign-in token: `get_user_flexible` accepts the Bearer header or such a grant.
      //
      // IMPORTANT: tokens are stored via `storage.secureSet` (Keychain /
      // SecureStore); reading with `getItem` (AsyncStorage) returns null
      // and the request goes out unauthenticated → 401.
      const token = await storage.secureGet<string>(TOKEN_KEY, "");
      const base = process.env.EXPO_PUBLIC_BACKEND_URL || "";
      // Cache-buster: the endpoint's PDF payload has churned twice in
      // Aug 2026 (compact local render → full Kredo 5-page → merged
      // with valuation). Fresh URL every open keeps the browser / OS
      // PDF viewer from serving a stale blob.
      const ts = Date.now();

      if (Platform.OS === "web") {
        // Web: fetch as blob (with header) → object URL → open new tab.
        // We can't rely on ?access_token because on web the browser
        // will happily follow a redirect and expose the token in
        // history/logs; the header + blob route is safer.
        const res = await fetch(`${base}/api/kredo/cartrust/pdf/${sub.id}?t=${ts}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          cache: "no-store" as any,
        });
        if (!res.ok) throw new Error(`Server returned ${res.status}`);
        const blob = await res.blob();
        const objUrl = URL.createObjectURL(blob);
        await WebBrowser.openBrowserAsync(objUrl);
        setTimeout(() => URL.revokeObjectURL(objUrl), 60_000);
      } else {
        // Native: use the authenticated https URL directly — Safari
        // View Controller / Chrome Custom Tab render PDFs inline.
        const authedUrl = await grantedUrl(`/api/kredo/cartrust/pdf/${sub.id}`, `t=${ts}`);
        await WebBrowser.openBrowserAsync(authedUrl, {
          // Prefer a modal-style in-app viewer with a Done button.
          presentationStyle: WebBrowser.WebBrowserPresentationStyle.PAGE_SHEET,
          controlsColor: "#ffffff",
          toolbarColor: "#000000",
        });
      }
    } catch (e: any) {
      Alert.alert("Could not open PDF", e?.message || String(e));
    }
  };
  // Auto-refresh whenever the screen regains focus (e.g. dealer navigates
  // back to this vehicle after an admin has posted a price offer). Without
  // this the screen would stay stuck on "AWAITING PRICE OFFER" until the
  // dealer manually pulls to refresh or fully closes and reopens the app.
  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      (async () => {
        try {
          const data = await apiFetch(`/api/submissions/${id}`);
          if (!cancelled) setSub(data.submission);
        } catch (e: any) {
          // If the sub was purged while the user had this screen open
          // (rare, but possible during a focus-refresh), surface the
          // same "expired" branch as the initial load handler.
          const msg: string = (e?.message || "").toLowerCase();
          if (msg.includes("not found") || msg.includes("404")) {
            if (!cancelled) {
              setSub(null);
              setExpired(true);
            }
          }
          /* other errors are ignored — initial load already surfaced them */
        }

        // "attach license disk" side-effect: the user just came back from
        // /scan?returnPath=attachDisk. Consume the stashed scan payload,
        // PATCH the sub non-billably, then refresh and show a toast.
        if (attach === "1" && !cancelled) {
          try {
            const raw = await storage.getItem<string>(SCAN_BUFFER_KEY, "");
            const photo = await storage.getItem<string>(SCAN_PHOTO_KEY, "");
            // Wipe the storage IMMEDIATELY so a re-focus can't
            // re-trigger the PATCH (route param can linger).
            await storage.removeItem(SCAN_BUFFER_KEY);
            await storage.removeItem(SCAN_PARSED_KEY);
            await storage.removeItem(SCAN_PHOTO_KEY);
            if (!raw || !raw.trim()) {
              Alert.alert(
                "No scan detected",
                "The scanner didn't return any data. Please try scanning the licence disc again.",
              );
            } else {
              try {
                const patched = await apiFetch(
                  `/api/submissions/${id}/license-disk`,
                  {
                    method: "PATCH",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                      license_disk_data: raw,
                      license_disk_photo: photo || undefined,
                    }),
                  },
                );
                if (!cancelled) {
                  setSub(patched.submission);
                  Alert.alert(
                    "Licence disc attached",
                    `VIN ${patched.vin} is now on this submission — VIN-linked reports are unlocked. Your invoice was not affected.`,
                  );
                }
              } catch (patchErr: any) {
                Alert.alert(
                  "Could not attach licence disc",
                  patchErr?.message ||
                    "Something went wrong updating this submission. Please try again.",
                );
              }
            }
          } catch (e) {
            console.log("attach license disk flow failed", e);
          }
          // Clear the `attach` param from the URL so refreshes don't
          // re-trigger the flow.
          try {
            router.setParams({ attach: undefined } as any);
          } catch (_e) {
            /* setParams is optional-safe */
          }
        }
      })();
      return () => {
        cancelled = true;
      };
    }, [id, attach])
  );
  const carouselPhotos: CarouselPhoto[] = useMemo(() => {
    if (!sub) return [];
    const main = PHOTO_ORDER.map((p) => ({
      uri: resolvePhoto(sub.photos || {}, p.key, p.fallback),
      label: p.label,
    })).filter((p) => !!p.uri);
    // Append any reconditioning photos so tapping a recon thumbnail opens
    // the shared full-screen carousel. Supports both new multi-photo
    // (`photos: []`) and legacy single (`photo: string`) shapes.
    const reconPhotos: CarouselPhoto[] = (sub.reconditioning_items || []).flatMap((r) => {
      const label = r.category || r.label || "Recon";
      const list = Array.isArray(r.photos) && r.photos.length > 0
        ? r.photos
        : r.photo
          ? [r.photo]
          : [];
      return list.map((uri) => ({ uri: uri as string, label: `Recon · ${label}` }));
    });
    return [...main, ...reconPhotos];
  }, [sub]);
  const averageRating = useMemo(() => {
    if (!sub) return null;
    // New submissions use the four weighted pillars. Weightings:
    //   Mechanical 30% · Cosmetic 25% · Interior 25% · General 20%.
    const m = sub.mechanical_condition;
    const c = sub.cosmetic_condition;
    const i = sub.interior_condition;
    const h = sub.history_condition;
    if ([m, c, i, h].every((x) => typeof x === "number" && x > 0)) {
      return (m as number) * 0.3 + (c as number) * 0.25 + (i as number) * 0.25 + (h as number) * 0.2;
    }
    // Partial pillar data → weighted score over just the pillars we have,
    // renormalising the weights so they still sum to 1.
    const partial: [number, number][] = [
      [m as number, 0.3],
      [c as number, 0.25],
      [i as number, 0.25],
      [h as number, 0.2],
    ].filter(([v]) => typeof v === "number" && v > 0) as [number, number][];
    if (partial.length > 0) {
      const totalW = partial.reduce((s, [, w]) => s + w, 0);
      return partial.reduce((s, [v, w]) => s + v * w, 0) / totalW;
    }
    // Legacy submissions (pre-pillar rewrite) fall back to a simple average.
    const legacy = [sub.exterior_condition, sub.interior_condition, sub.tyre_condition].filter(
      (x): x is number => typeof x === "number" && x > 0
    );
    if (legacy.length === 0) return null;
    return legacy.reduce((a, b) => a + b, 0) / legacy.length;
  }, [sub]);
  const handleOfferPrice = async () => {
    const price = parseRand(priceInput) ?? NaN;
    if (isNaN(price) || price <= 0) {
      Alert.alert("Invalid price", "Please enter a valid price");
      return;
    }
    // Price UPDATES require a rationale comment (backend enforces this
    // too, but stopping the request client-side gives a nicer error
    // than a 400).
    if (sub?.status === "priced" && changeCommentInput.trim().length < 3) {
      Alert.alert(
        "Reason required",
        "Please tell the dealer why the offer has changed. This will be logged in the price history.",
      );
      return;
    }
    // Two-step confirmation: the "Confirm Price" button in the modal is
    // the FIRST step; this final confirmation is the explicit second step
    // so admins can't accidentally submit a wrong number.
    const vehicleLabel = `${sub?.year ?? ""} ${sub?.make_name ?? ""} ${sub?.derivative_name || sub?.model_name || ""}`.trim();
    const ok = await confirmAsync(
      "Confirm price",
      `Offer ${formatZAR(price)} for ${vehicleLabel}?\n\nThis will be shown to the dealer immediately.`,
      "Confirm price",
    );
    if (!ok) return;

    setSubmittingPrice(true);
    try {
      await apiFetch(`/api/admin/submissions/${id}/price`, {
        method: "POST",
        body: JSON.stringify({
          price,
          notes: notesInput.trim() || null,
          change_comment: changeCommentInput.trim() || null,
        }),
      });
      const refreshed = await apiFetch(`/api/submissions/${id}`);
      setSub(refreshed.submission);
      setPriceModal(false);
      setPriceInput("");
      setNotesInput("");
      setChangeCommentInput("");
    } catch (e: any) {
      Alert.alert("Error", e.message);
    } finally {
      setSubmittingPrice(false);
    }
  };
  const handleDeclineOffer = async () => {
    if (!sub) return;
    setDeclining(true);
    try {
      await apiFetch(`/api/admin/submissions/${id}/decline`, {
        method: "POST",
        body: JSON.stringify({ admin_note: declineNote.trim() || null }),
      });
      const refreshed = await apiFetch(`/api/submissions/${id}`);
      setSub(refreshed.submission);
      setDeclineModal(false);
      setDeclineNote("");
    } catch (e: any) {
      Alert.alert("Could not decline", e.message || "Please try again.");
    } finally {
      setDeclining(false);
    }
  };
  const handleMarketAnalysis = async () => {
    if (!sub) return;
    setAnalysing(true);
    try {
      const data = await apiFetch(`/api/submissions/${id}/market-analysis`, { method: "POST" });
      setSub({ ...sub, market_analysis: data, market_analysis_at: data.generated_at });
    } catch (e: any) {
      Alert.alert("Analysis failed", e.message);
    } finally {
      setAnalysing(false);
    }
  };
  const handleTyreEstimate = async () => {
    if (!sub) return;
    setEstimatingTyres(true);
    try {
      const data = await apiFetch(`/api/submissions/${id}/tyre-estimate`, { method: "POST" });
      setSub({ ...sub, tyre_estimate: data, tyre_estimate_at: data.generated_at });
    } catch (e: any) {
      Alert.alert("Tyre estimate failed", e.message);
    } finally {
      setEstimatingTyres(false);
    }
  };
  // Vehicle Insights (Aug 2026) — GPT-5.2 recalls & known issues summary.
  // Result is cached on the submission doc so subsequent opens don't
  // re-spend LLM budget.
  const [loadingInsights, setLoadingInsights] = useState(false);
  // Both AI cards start collapsed by default — dealers explicitly expand
  // them when they want the deep dive; keeps the vehicle detail lean.
  const [tyreCollapsed, setTyreCollapsed] = useState(true);
  const [insightsCollapsed, setInsightsCollapsed] = useState(true);
  // Ad Blurb (Feb 2027) — GPT-5.2 marketing copy generator.
  const [loadingAdBlurb, setLoadingAdBlurb] = useState(false);
  const [adBlurbCollapsed, setAdBlurbCollapsed] = useState(true);
  const handleFetchInsights = async () => {
    if (!sub) return;
    setLoadingInsights(true);
    try {
      const data = await apiFetch(`/api/submissions/${id}/vehicle-insights`, { method: "POST" });
      setSub({ ...sub, vehicle_insights: data, vehicle_insights_at: data.generated_at } as any);
    } catch (e: any) {
      Alert.alert("Vehicle insights failed", e?.message || "Please try again in a moment.");
    } finally {
      setLoadingInsights(false);
    }
  };
  const handleFetchAdBlurb = async (refresh?: boolean) => {
    if (!sub) return;
    setLoadingAdBlurb(true);
    try {
      const path = `/api/submissions/${id}/ad-blurb${refresh ? "?refresh=1" : ""}`;
      const data = await apiFetch(path, { method: "POST" });
      setSub({ ...sub, ad_blurb: data } as any);
      // Expand automatically on the first generation so the dealer
      // sees the result without a second tap.
      if (refresh || !((sub as any)?.ad_blurb)) {
        setAdBlurbCollapsed(false);
      }
    } catch (e: any) {
      Alert.alert("Advert copy failed", e?.message || "Please try again in a moment.");
    } finally {
      setLoadingAdBlurb(false);
    }
  };
  // Deep-link support: external callers can arrive with
  // `?openAdBlurb=1` (e.g. the dealer tapping a push-notification CTA
  // or a Home-screen quick action) to jump straight into the
  // Advertising Blurb card. We expand the card immediately and
  // auto-generate the blurb if the submission doesn't have one yet so
  // the dealer sees the copy without any extra taps. The former
  // Stock-List origin for this deep-link was retired in Feb 2027 but
  // the mechanism itself is kept for future entry points.
  const [adBlurbDeepLinked, setAdBlurbDeepLinked] = useState(false);
  if (!adBlurbDeepLinked && sub && openAdBlurb === "1") {
    setAdBlurbDeepLinked(true);
    setAdBlurbCollapsed(false);
  }
  const adBlurbAutoTriggered = useRef(false);
  useEffect(() => {
    if (!adBlurbDeepLinked || adBlurbAutoTriggered.current || !sub) return;
    adBlurbAutoTriggered.current = true;
    // Generating the copy is an action, as if the dealer had tapped Generate: started after this commit.
    if (!(sub as any)?.ad_blurb) queueMicrotask(() => handleFetchAdBlurb(false));
  }, [adBlurbDeepLinked, sub]); // eslint-disable-line react-hooks/exhaustive-deps
  const REPORT_CATALOG: Record<
    ReportOrder["type"] | "kredo_cartrust",
    { name: string; cost_zar: number }
  > = {
    lightstone_verification: { name: "Lightstone Vehicle Verification Report", cost_zar: 100 },
    lightstone_repair: { name: "Lightstone Vehicle Repair History Report", cost_zar: 50 },
    car_vertical: { name: "Car Vertical Report", cost_zar: 200 },
    kredo_cartrust: { name: "Kredo CarTrust Vehicle Report", cost_zar: 200 },
    // BMW factory options — live Bimmervin lookup, only offered on
    // BMW and MINI vehicles.
    bmw_options: { name: "BMW Factory Options", cost_zar: 20 },
    // Mercedes factory options — live mbtools.com lookup, offered on
    // any Mercedes-family vehicle (Mercedes-Benz, AMG, Maybach, Smart).
    mb_options: { name: "Mercedes Factory Options", cost_zar: 20 },
    // Outvin multi-make datacard — R20/lookup, covers 30+ manufacturers.
    // The display name is REWRITTEN per-submission by VinLinkedReportsCard
    // to the actual make name (e.g. "Volkswagen Factory Options") — the
    // generic label below only shows up for orders on submissions where
    // the make couldn't be resolved.
    outvin_spec: { name: "Factory Options", cost_zar: 20 },
    // JLR Online Service History — live osh.landrover.com scrape, only
    // offered on Land Rover / Range Rover / Jaguar vehicles.
    landrover_osh: { name: "Land Rover / Jaguar Service History", cost_zar: 20 },
    // Porsche VIN Decode — rule-based decoder, no external API. Sold
    // at R20 to match the other OEM-datacard tier since Outvin doesn't
    // carry Porsche data.
    porsche_vin: { name: "Porsche VIN Decode", cost_zar: 20 },
    // Ferrari VIN Decode — same rule-based pattern as Porsche. Sold
    // at R20; only offered on Ferrari-tagged submissions.
    ferrari_vin: { name: "Ferrari VIN Decode", cost_zar: 20 },
    // Kredo VIN accident / claim history — R100 live lookup, one charge
    // per submission, billed to the dealer's next invoice.
    kredo_vin_history: { name: "Accident / Claim History (Kredo VIN)", cost_zar: KREDO_VIN_HISTORY_DEALER_COST_ZAR },
  };

  return {
    openCartrust,
    carouselPhotos,
    averageRating,
    handleOfferPrice,
    handleDeclineOffer,
    handleMarketAnalysis,
    handleTyreEstimate,
    loadingInsights,
    setLoadingInsights,
    tyreCollapsed,
    setTyreCollapsed,
    insightsCollapsed,
    setInsightsCollapsed,
    loadingAdBlurb,
    setLoadingAdBlurb,
    adBlurbCollapsed,
    setAdBlurbCollapsed,
    handleFetchInsights,
    handleFetchAdBlurb,
    adBlurbAutoTriggered,
    REPORT_CATALOG,
  };
}
