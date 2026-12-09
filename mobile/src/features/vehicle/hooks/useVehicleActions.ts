import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Platform } from "react-native";
import { toast } from "@/src/components/feedback/toast";
import { useFocusEffect } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import type { ReportOrder } from "@/src/types/vehicle";
import { PHOTO_ORDER } from "@/src/types/vehicle";
import { apiFetch, grantedUrl, withSession } from "@/src/api";
import { CarouselPhoto } from "@/src/components/PhotoCarousel";
import { resolvePhoto } from "@/src/utils/vehicle-detail";
import { useAuth } from "@/src/context/AuthContext";
import { useActingDealership } from "@/src/features/groups/DealershipSwitcher";
import { takeScan } from "@/src/features/scan/discScan";
import type { useVehicleCore } from "@/src/features/vehicle/hooks/useVehicleCore";
import type { useVehicleIdentity } from "@/src/features/vehicle/hooks/useVehicleIdentity";
import type { useVehicleDeal } from "@/src/features/vehicle/hooks/useVehicleDeal";
import type { useVehicleData } from "@/src/features/vehicle/hooks/useVehicleData";

/** CarTrust viewer, admin declining, and the AI tools. A car is valued at its TransUnion trade value (#331). */
export function useVehicleActions(prev: ReturnType<typeof useVehicleCore> & ReturnType<typeof useVehicleIdentity> & ReturnType<typeof useVehicleDeal> & ReturnType<typeof useVehicleData>) {
  const owner = useAuth().user?.id;
  const acting = useActingDealership(); // part of the record's scope, as in useVehicleData
  const {
    id,
    attach,
    openAdBlurb,
    router,
    sub,
    setSub,
    setAnalysing,
    setEstimatingTyres,
    setDeclineModal,
    declineNote,
    setDeclineNote,
    setDeclining,
    cartrust,
    loadSub,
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
      const session = await withSession();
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
          ...session,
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
      toast.error("Couldn't open the PDF", e);
    }
  };
  // Auto-refresh whenever the screen regains focus (e.g. dealer navigates
  // back to this vehicle after an admin has posted a price offer). Without
  // this the screen would stay stuck on "AWAITING PRICE OFFER" until the
  // dealer manually pulls to refresh or fully closes and reopens the app.
  // It reads the light record through useVehicleData's loadSub (#539): the open itself already loads it, so the first
  // focus doesn't read again, and a refresh never downloads every photo (it used to fetch the full ~3-4 MB record on
  // every open, 2.3 s on the owner's line). loadSub keeps the photos already shown, fetches them again from /media,
  // aborts an older read, and shows "expired" on a 404, as the open does.
  // With a disc to attach, nothing is read first: the refresh follows the PATCH, so a read started before it can never
  // answer after it and put back the old VIN or disc photo (#540 review). A change of account or acting dealership (the
  // record's scope in useVehicleData) is no later focus: the open's own read covers it, and clearing `attach` after the
  // attach doesn't refresh a second time.
  const lastFocus = useRef<{ id?: string; owner?: string; acting?: string | null; attach?: string } | null>(null);
  useFocusEffect(
    useCallback(() => {
      const was = lastFocus.current;
      const later = was?.id === id && was?.owner === owner && was?.acting === acting;
      lastFocus.current = { id, owner, acting, attach };
      if (attach !== "1") {
        if (later && was?.attach !== "1") void loadSub();
        return;
      }
      // Leaving the screen, another car, account or acting dealership cancels this run: from then on it does nothing
      // at all (no record, toast, refresh or param change), whatever its scan or PATCH answers (#540 review).
      let cancelled = false;
      (async () => {
        // "attach license disk" side-effect: the user just came back from
        // /scan?returnPath=attachDisk. Consume the stashed scan payload,
        // PATCH the sub non-billably, then refresh and show a toast.
        let patchedOk = false;
        try {
          // Taken and removed in one step, for this user only (#240), so a re-focus can't re-trigger the PATCH
          // (the route param can linger) and another account's scan is never attached.
          const scan = await takeScan(owner, `attach:${id}`);
          if (cancelled) return;
          const raw = scan?.raw ?? "";
          const photo = scan?.photo ?? "";
          if (!raw || !raw.trim()) {
            toast.warning("No scan detected", "The scanner didn't return any data. Please try scanning the licence disc again.");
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
              if (cancelled) return;
              setSub(patched.submission);
              patchedOk = true;
              toast.success("Licence disc attached", `VIN ${patched.vin} is now on this submission — VIN-linked reports are unlocked.`);
            } catch (patchErr: any) {
              if (cancelled) return;
              toast.error("Could not attach licence disc", patchErr, "Something went wrong updating this submission. Please try again.");
            }
          }
        } catch (e) {
          if (cancelled) return;
          console.log("attach license disk flow failed", e);
        }
        // The refresh, only now: it aborts every older light and media read and reads this car again under the current
        // user and dealership. After a PATCH always; otherwise only on a later focus (the open already read it).
        if (patchedOk || later) void loadSub();
        // Clear the `attach` param from the URL so refreshes don't
        // re-trigger the flow.
        try {
          router.setParams({ attach: undefined } as any);
        } catch (_e) {
          /* setParams is optional-safe */
        }
      })();
      return () => {
        cancelled = true;
      };
    }, [id, attach, owner, acting, loadSub])
  );
  const carouselPhotos: CarouselPhoto[] = useMemo(() => {
    if (!sub) return [];
    const main = PHOTO_ORDER.map((p) => ({
      uri: resolvePhoto(sub.photos || {}, p.key, p.fallback),
      label: p.label,
      slot: sub.photos?.[p.key] ? p.key : p.fallback,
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
      toast.error("Couldn't decline the vehicle", e);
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
      toast.error("Couldn't run the market analysis", e);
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
      toast.error("Couldn't estimate the tyres", e);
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
      toast.error("Couldn't load vehicle insights", e);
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
      toast.error("Couldn't write the advert copy", e);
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
    { name: string }
  > = {
    lightstone_verification: { name: "Vehicle Verification Report" },
    lightstone_repair: { name: "Vehicle Repair History Report" },
    car_vertical: { name: "International Vehicle History Report" },
    kredo_cartrust: { name: "Ownership Report" },
    // BMW factory options — live Bimmervin lookup, only offered on
    // BMW and MINI vehicles.
    bmw_options: { name: "BMW Factory Options" },
    // Mercedes factory options — live mbtools.com lookup, offered on
    // any Mercedes-family vehicle (Mercedes-Benz, AMG, Maybach, Smart).
    mb_options: { name: "Mercedes Factory Options" },
    // Outvin multi-make datacard — covers 30+ manufacturers.
    // The display name is REWRITTEN per-submission by VinLinkedReportsCard
    // to the actual make name (e.g. "Volkswagen Factory Options") — the
    // generic label below only shows up for orders on submissions where
    // the make couldn't be resolved.
    outvin_spec: { name: "Factory Options" },
    // JLR Online Service History — live osh.landrover.com scrape, only
    // offered on Land Rover / Range Rover / Jaguar vehicles.
    landrover_osh: { name: "Land Rover / Jaguar Service History" },
    // Porsche VIN Decode — rule-based decoder, no external API (Outvin
    // doesn't carry Porsche data).
    porsche_vin: { name: "Porsche VIN Decode" },
    // Ferrari VIN Decode — same rule-based pattern as Porsche; only
    // offered on Ferrari-tagged submissions.
    ferrari_vin: { name: "Ferrari VIN Decode" },
    // Kredo VIN accident / claim history — live lookup, one report per
    // submission.
    kredo_vin_history: { name: "Accident / Claim History" },
  };

  return {
    openCartrust,
    carouselPhotos,
    averageRating,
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
