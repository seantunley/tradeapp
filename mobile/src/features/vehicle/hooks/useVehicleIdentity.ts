import { parseTime, sastDate, sastParts } from "@/src/utils/sast";
import { useCallback, useEffect, useMemo, useState } from "react";
import { } from "react-native";
import { toast } from "@/src/components/feedback/toast";
import { apiFetch } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";
import { type KredoHistory, type CoverOffer } from "@/src/features/vehicle/vehicleTypes";
import type { useVehicleCore } from "@/src/features/vehicle/hooks/useVehicleCore";
import { withoutSource } from "@/src/utils/dataSources";

/** Editing the vehicle's identity fields and the BMW factory spec lookup. */
export function useVehicleIdentity(prev: ReturnType<typeof useVehicleCore>) {
  const {
    id,
    user,
    sub,
    setSub,
    isOwningDealer,
    tuValues,
    setTuValues,
    _tuFromSub,
    refetchSub,
    fetchTuValues,
  } = prev;
  // Resolve the initial TU-values state off the submission payload the
  // first time it lands (or whenever the vin / stored answer change).
  useEffect(() => {
    const resolved = _tuFromSub(sub);
    if (resolved) {
      setTuValues(resolved);
      return;
    }
    // TransUnion hasn't answered for this car yet and VIN is present: one
    // lookup, marked as the page's own (the server won't repeat an answer
    // or retry a recent failure for it, #553). Refresh asks again.
    if (sub && sub.vin && String(sub.vin).toUpperCase() !== "TBC") {
      if (tuValues.kind === "idle") fetchTuValues({ auto: true });
    }
  }, [sub?.id, sub?.tu_values_fetched_at, sub?.tu_values_last_attempt_at, sub?.vin, _tuFromSub, fetchTuValues]);
 // eslint-disable-line react-hooks/exhaustive-deps

  // ─── Manual identity edit (Phase 2 web-desktop only) ───────────────
  // Dealers who submit without a licence-disc scan — e.g. the disc was
  // damaged, missing, or they typed the plate in by hand on web — can
  // fill the three identity fields later from the Vehicle Detail page.
  // Draft state is a flat object keyed by field name; the save and
  // error maps mirror it so each row's spinner / error pill stay
  // independent of the others. All three fields hit the same backend
  // endpoint `PATCH /api/submissions/{id}/identity`.
  const [identityDraft, setIdentityDraft] = useState<{
    vin: string;
    engine_number: string;
    license_number: string;
  }>({ vin: "", engine_number: "", license_number: "" });
  const [identitySaving, setIdentitySaving] = useState<{
    vin: boolean;
    engine_number: boolean;
    license_number: boolean;
  }>({ vin: false, engine_number: false, license_number: false });
  const [identityError, setIdentityError] = useState<{
    vin: string | null;
    engine_number: string | null;
    license_number: string | null;
  }>({ vin: null, engine_number: null, license_number: null });
  // Only the owning dealership and admin can edit identity on a
  // submission. Mirrors the server-side gate so the UI matches what
  // the backend will actually accept.
  const canEditIdentity =
    !!user &&
    (user.role === "admin" || !!isOwningDealer);
  const _normIdentityInput = (v: string): string =>
    v.replace(/\s+/g, "").toUpperCase();
  // Field-specific minimum-length / shape rules. Returned as a boolean
  // for the `Save` button's disabled prop. Server-side validation is
  // authoritative — this just prevents obviously-invalid submissions
  // and keeps the Save button quiet until the input is viable.
  const _identityValid = (
    field: "vin" | "engine_number" | "license_number",
    raw: string,
  ): boolean => {
    const v = _normIdentityInput(raw);
    if (field === "vin") return /^[A-HJ-NPR-Z0-9]{17}$/.test(v);
    return v.length >= 4;
  };
  const saveIdentityField = useCallback(
    async (field: "vin" | "engine_number" | "license_number") => {
      const draft = _normIdentityInput(identityDraft[field]);
      if (!_identityValid(field, draft)) return;
      setIdentitySaving((s) => ({ ...s, [field]: true }));
      setIdentityError((e) => ({ ...e, [field]: null }));
      const asked = authGeneration();
      const saved = `${field === "vin" ? "VIN" : field === "engine_number" ? "Engine number" : "Licence number"} saved`;
      try {
        const resp: any = await apiFetch(`/api/submissions/${id}/identity`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ [field]: draft }),
        });
        // Signed out or switched while it was saving: no car data, no TransUnion lookup (paid), nothing to tell whoever is here now.
        if (asked !== authGeneration()) return;
        let shown = true; // the page shows the saved value
        const next = resp?.submission || resp;
        if (next && typeof next === "object" && next.id) {
          setSub(next as any);
          setIdentityDraft((d) => ({ ...d, [field]: "" }));
          if (field === "license_number") {
            // Plate now present — TU card can refresh immediately.
            fetchTuValues();
          }
        } else {
          shown = !!(await refetchSub()); // null when the car could not be read again
        }
        if (asked !== authGeneration()) return; // or while the car was read again
        if (shown) toast.success(saved);
        else toast.warning(saved, "This page may be out of date. Reload it to see the change.");
      } catch (err: any) {
        if (asked !== authGeneration()) return;
        const detail =
          (typeof err?.data?.detail === "string" && err.data.detail) ||
          err?.message ||
          "Could not save. Try again.";
        setIdentityError((e) => ({ ...e, [field]: detail }));
      } finally {
        setIdentitySaving((s) => ({ ...s, [field]: false }));
      }
    },
    [id, identityDraft, fetchTuValues, refetchSub],
  );
  const _formatTuMoney = (n: number | null): string => {
    if (n === null || !isFinite(n)) return "—";
    // "R 1 569 400"  (en-ZA uses space thousands sep)
    const whole = Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, "\u00A0");
    return `R\u00A0${whole}`;
  };
  const _formatTuFetchedAt = (iso: string | null): string => {
    if (!iso) return "";
    const d = parseTime(iso);
    if (!d) return iso;
    const sameDay = sastDate(d) === sastDate(new Date()); // SAST (#671)
    if (sameDay) {
      const { hours, minutes } = sastParts(d);
      return `Last updated today ${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
    }
    return `Last updated ${sastDate(d)}`;
  };
  // Bimmervin factory spec (BMW / MINI / Rolls-Royce / ALPINA) — admin-only,
  // on-demand button. First call spends ~3 credits (~€3 = R60); subsequent
  // calls for the same VIN come back cached for free.
  const bimmerSpec: any = (sub as any)?.bimmer_spec ?? null;
  const [bimmerLoading, setBimmerLoading] = useState(false);
  const isBimmerSupported = useMemo(() => {
    const mk = (sub?.make_name || sub?.make || "").toString().toUpperCase();
    // BMW factory options via Bimmervin — currently sold for BMW and MINI
    // only. Backend catalog is the source of truth (via supported_makes),
    // this frontend gate mirrors it so we don't render the row prematurely
    // before the catalog endpoint returns.
    return ["BMW", "MINI"].includes(mk);
  }, [sub?.make_name]);
  // Porsche VIN Decode — pure rule-based decoder, no external vendor.
  // Offered exclusively on Porsche-tagged submissions and coexists
  // with the (non-existent for Porsche) Outvin row. Backend catalog is
  // the source of truth via `supported_makes: ["Porsche"]`.
  const isPorscheSupported = useMemo(() => {
    const mk = (sub?.make_name || sub?.make || "").toString().toUpperCase();
    return mk === "PORSCHE";
  }, [sub?.make_name]);
  // Ferrari VIN Decode — same rule-based pattern as Porsche, gated
  // to Ferrari-tagged submissions.
  const isFerrariSupported = useMemo(() => {
    const mk = (sub?.make_name || sub?.make || "").toString().toUpperCase();
    return mk === "FERRARI";
  }, [sub?.make_name]);
  // JLR OSH service-history report — offered on Land Rover / Range Rover
  // / Jaguar submissions. Mirrors the backend catalog's `supported_makes`
  // list so admins never see the row on non-JLR vehicles.
  const isLandroverSupported = useMemo(() => {
    const mk = (sub?.make_name || sub?.make || "").toString().toUpperCase();
    return ["LAND ROVER", "LAND-ROVER", "LANDROVER", "RANGE ROVER", "RANGE-ROVER", "JAGUAR"].includes(mk);
  }, [sub?.make_name]);
  // Mercedes factory-options report (mbtools.com) — offered on any
  // Mercedes-family submission (Mercedes-Benz, Mercedes-AMG, Maybach,
  // Smart). Mirrors backend `is_mb_supported_make()`; broad substring
  // match keeps us robust to typos like "Mercedes Benz" vs "Mercedes-Benz".
  const isMbSupported = useMemo(() => {
    const mk = (sub?.make_name || sub?.make || "").toString().toUpperCase();
    if (!mk) return false;
    return (
      mk.includes("MERCEDES") ||
      mk.includes("MAYBACH") ||
      mk === "AMG" ||
      mk === "SMART"
    );
  }, [sub?.make_name]);
  // Outvin multi-make VIN datacard — 30+ marques covered. Row is
  // labelled dynamically as "<Make> Factory Options" (e.g.
  // "Volkswagen Factory Options"). Mirrors backend
  // `is_outvin_supported_make()`; comparison is punctuation & case
  // insensitive so "Alfa Romeo" / "ALFA" / "Land Rover" / "LANDROVER"
  // all resolve correctly.
  const isOutvinSupported = useMemo(() => {
    const raw = (sub?.make_name || sub?.make || "").toString();
    if (!raw) return false;
    const norm = raw.toUpperCase().replace(/[\s\-_]+/g, "");
    const OUTVIN_MAKES = new Set([
      "MERCEDESBENZ","MERCEDES","MERCEDESAMG","MERCEDESMAYBACH","MAYBACH",
      "BMW","MINI","LEXUS","TOYOTA","VOLVO","OPEL","AUDI","VOLKSWAGEN","VW",
      "SKODA","RENAULT","DACIA","LANCIA","LANDROVER","RANGEROVER","JAGUAR",
      "SEAT","POLESTAR","PEUGEOT","NISSAN","CITROEN","KIA","HYUNDAI","MAZDA",
      "DS","FORD","CHRYSLER","DODGE","JEEP","FIAT","ALFA","ALFAROMEO","SMART",
      "CHEVROLET","CHEVY","GMC","CADILLAC","BUICK","HUMMER","TESLA",
    ]);
    return OUTVIN_MAKES.has(norm);
  }, [sub?.make_name]);
  // Dynamic label for the Outvin row — "<Make> Factory Options (OEM
  // Datacard)". The trailing "(OEM Datacard)" suffix disambiguates it
  // from the make-specific decoder rows on submissions where both
  // apply — e.g. a BMW carries an existing Bimmervin row whose static
  // label is ALSO "BMW Factory Options", so without the suffix a
  // dealer sees two identical-looking rows.
  const outvinReportLabel = useMemo(() => {
    const raw = (sub?.make_name || sub?.make || "").toString().trim();
    if (!raw) return "Factory Options (OEM Datacard)";
    return `${raw} Factory Options (OEM Datacard)`;
  }, [sub?.make_name]);
  const fetchBimmerSpec = async () => {
    if (!id || bimmerLoading) return;
    setBimmerLoading(true);
    try {
      const r = await apiFetch(`/api/admin/submissions/${id}/bimmer-spec`, {
        method: "POST",
      });
      setSub((prev) => (prev ? { ...prev, bimmer_spec: r.bimmer_spec } : prev));
      if (r?.bimmer_spec?.status !== "ok") {
        toast.warning("No factory spec for this VIN", withoutSource(r?.bimmer_spec?.error, "The factory spec service has nothing for this VIN."));
      }
    } catch (e: any) {
      toast.error("Couldn't fetch the factory spec", e);
    } finally {
      setBimmerLoading(false);
    }
  };
  const [declineModal, setDeclineModal] = useState(false);
  const [declineNote, setDeclineNote] = useState("");
  const [declining, setDeclining] = useState(false);
  const [kredoHistory, setKredoHistory] = useState<KredoHistory | null>(null);
  const [kredoLoading, setKredoLoading] = useState(false);
  const [coverOffers, setCoverOffers] = useState<CoverOffer[]>([]);
  // Both the Cover Offers Received panel and the TradeAPP Offer History
  // are collapsed by default so the top of the page stays tight — the
  // dealer opens them on demand.
  const [coverOffersOpen, setCoverOffersOpen] = useState(true);
  const [priceHistoryOpen, setPriceHistoryOpen] = useState(false);
  // Cover-mode meta: the pricing agent's own placed cover (if any). Only populated when
  // `isCoverMode`. Kept out of `coverOffers` because that array is for
  // the OWNER's Cover Offers Received panel.
  const [coverMeta, setCoverMeta] = useState<
    { cover_revision?: number; my_cover: { price_zar: number; created_at: string; note?: string | null; status?: string } | null;
      /** #454: false once the car left the live feed or its deal concluded. */ can_place?: boolean } | null
  >(null);
  const [placingCover, setPlacingCover] = useState(false);
  const [decliningCover, setDecliningCover] = useState(false);
  const [coverPriceInput, setCoverPriceInput] = useState("");

  return {
    identityDraft,
    setIdentityDraft,
    identitySaving,
    setIdentitySaving,
    identityError,
    setIdentityError,
    canEditIdentity,
    _normIdentityInput,
    _identityValid,
    saveIdentityField,
    _formatTuMoney,
    _formatTuFetchedAt,
    bimmerSpec,
    bimmerLoading,
    setBimmerLoading,
    isBimmerSupported,
    isPorscheSupported,
    isFerrariSupported,
    isLandroverSupported,
    isMbSupported,
    isOutvinSupported,
    outvinReportLabel,
    fetchBimmerSpec,
    declineModal,
    setDeclineModal,
    declineNote,
    setDeclineNote,
    declining,
    setDeclining,
    kredoHistory,
    setKredoHistory,
    kredoLoading,
    setKredoLoading,
    coverOffers,
    setCoverOffers,
    coverOffersOpen,
    setCoverOffersOpen,
    priceHistoryOpen,
    setPriceHistoryOpen,
    coverMeta,
    setCoverMeta,
    placingCover,
    setPlacingCover,
    decliningCover,
    setDecliningCover,
    coverPriceInput,
    setCoverPriceInput,
  };
}
