import { useCallback, useEffect, useState } from "react";
import { useFocusEffect } from "expo-router";
import { storage } from "@/src/utils/storage";
import { SCAN_BUFFER_KEY, SCAN_PARSED_KEY, SCAN_PHOTO_KEY } from "@/app/(app)/scan";
import * as ImagePicker from "expo-image-picker";
import { apiFetch } from "@/src/api";
import { decodeLicenseDisk, LicenseDiskInfo } from "@/src/utils/licenseDisk";
import { type WheelField } from "@/src/features/submit/fields";
import type { useSubmitFormState } from "@/src/features/submit/hooks/useSubmitFormState";

/** The make/model picker wheels and licence-disc scanning and decoding. */
export function useVehiclePicker(prev: ReturnType<typeof useSubmitFormState>) {
  const {
    make,
    setMake,
    fuelType,
    setFuelType,
    yearOfProduction,
    setYearOfProduction,
    transmission,
    setTransmission,
    model,
    setModel,
    derivative,
    setDerivative,
    setLicenseDisk,
    setLicenseDiskInfo,
    setManualLicenseNumber,
    setLicenseDiskPhoto,
    setColour,
    setVin,
    setEngineNo,
    setWheelField,
    options,
    setOptions,
    setVariantYearRange,
    params,
  } = prev;
  // Fetch options with current filters applied. Called before opening each wheel.
  const fetchOptions = useCallback(async (partial: Partial<Record<string, any>>) => {
    const params = new URLSearchParams();
    if (partial.make ?? make) params.set("make", partial.make ?? make ?? "");
    if (partial.fuel_type ?? fuelType) params.set("fuel_type", partial.fuel_type ?? fuelType ?? "");
    const y = partial.year_of_production ?? yearOfProduction;
    if (y != null) params.set("year_of_production", String(y));
    if (partial.transmission ?? transmission) params.set("transmission", partial.transmission ?? transmission ?? "");
    if (partial.model ?? model) params.set("model", partial.model ?? model ?? "");
    const q = params.toString();
    const data = await apiFetch(`/api/vehicles/options${q ? "?" + q : ""}`);
    setOptions({
      makes: data.makes || [],
      fuel_types: data.fuel_types || [],
      years: data.years || [],
      transmissions: data.transmissions || [],
      models: data.models || [],
      derivatives: data.derivatives || [],
      derivative_mm_codes: data.derivative_mm_codes || {},
    });
  }, [make, fuelType, yearOfProduction, transmission, model]);
  // Whenever a full make/model/derivative triple is available, fetch the
  // manufacture-year range for that variant (unfiltered by year) so we can
  // warn the user when the registration year falls outside the years the
  // variant was actually built (i.e. registered after the model was
  // discontinued).
  useEffect(() => {
    let cancelled = false;
    if (!make || !model || !derivative) {
      setVariantYearRange(null);
      return;
    }
    (async () => {
      const params = new URLSearchParams();
      params.set("make", make);
      params.set("model", model);
      params.set("derivative", derivative);
      try {
        const data = await apiFetch(`/api/vehicles/options?${params.toString()}`);
        const years: number[] = (data.years || []) as number[];
        if (!cancelled && years.length > 0) {
          setVariantYearRange({ min: Math.min(...years), max: Math.max(...years) });
        } else if (!cancelled) {
          setVariantYearRange(null);
        }
      } catch {
        if (!cancelled) setVariantYearRange(null);
      }
    })();
    return () => { cancelled = true; };
  }, [make, model, derivative]);
  const openWheel = async (field: WheelField) => {
    // For the discrete pickers, we don't need to hit the API.
    // Recon-category wheel is also discrete (fixed 5-option list).
    const isDiscrete =
      field === "service_history" ||
      field === "colour" ||
      field === "year_registered" ||
      (typeof field === "string" && field.startsWith("recon_category:"));
    if (!isDiscrete) {
      await fetchOptions({});
    }
    setWheelField(field);
  };
  // Whenever the picks change, clear downstream fields that no longer apply.
  const setMakePick = (v: string) => { setMake(v); setFuelType(null); setYearOfProduction(null); setTransmission(null); setModel(null); setDerivative(null); };
  const setFuelPick = (v: string) => { setFuelType(v); setYearOfProduction(null); setTransmission(null); setModel(null); setDerivative(null); };
  const setYearPick = (v: number) => { setYearOfProduction(v); setTransmission(null); setModel(null); setDerivative(null); };
  const setTransPick = (v: string) => { setTransmission(v); setModel(null); setDerivative(null); };
  const setModelPick = (v: string) => { setModel(v); setDerivative(null); };
  // Apply a decoded licence-disc payload to Section 01 form state. The
  // mapping below MUST stay in sync with the native scan path so the
  // final Submit state is byte-identical whether the scan came from the
  // native camera / native gallery (via `useFocusEffect` below) or from
  // the web desktop in-page file picker (via `handleWebDesktopScan`).
  // Keep the setter calls (and their `(prev) => prev || …` guards)
  // exactly as they were in the original useFocusEffect inline block.
  //
  // CASE-RESOLVER: eNaTIS discs emit the make in SHOUTING-CASE
  // ("TOYOTA", "LAND ROVER"), but the catalogue stores title-case
  // ("Toyota", "Land Rover") and backend `/api/vehicles/options`
  // filters CASE-SENSITIVELY. If `options.makes` is loaded at scan
  // time we resolve to its canonical casing in-line; if not, we stash
  // the raw scanned string into `pendingScannedMake` and kick off a
  // catalogue fetch so the useEffect reconciler below swaps it to the
  // canonical form once `options.makes` populates. Without this, the
  // Fuel Type picker returns zero options for every scan performed
  // before the dealer opens Make / Fuel / Year themselves.
  const [pendingScannedMake, setPendingScannedMake] = useState<string | null>(null);
  const applyLicenseDiskParsed = useCallback((parsed: LicenseDiskInfo | null) => {
    setLicenseDiskInfo(parsed);
    if (!parsed) return;
    // Resolve the vehicle's NUMBER PLATE off the parsed disc.
    //
    // SA licence-disc terminology (confirmed with Dave 2026-10-23, with
    // reference to his Nissan NP200 physical disc):
    //   • "Licence no. / Lisensienr." (e.g. JS38YRGP)
    //     — this IS the alphanumeric NUMBER PLATE and the value
    //     TransUnion queries on. The parser (`_parse_license_disk_string`
    //     in the backend) exposes it as `licenseNumber`, with
    //     `licenceNo` as a legacy alias. This populates the Submit
    //     form's "Registration (Licence Disc)" input.
    //   • "Veh. register no. / Vrt.registernr." (e.g. CFV481X)
    //     — eNaTIS administrative Register / Control Number. The
    //     parser exposes it as `registerNumber` / `registration`. We
    //     do NOT seed Registration from this field — it's displayed
    //     as a muted secondary row in the Decoded card for context
    //     only.
    //
    // Only auto-populate the manual input if the dealer hasn't
    // already typed something.
    const scannedPlate =
      parsed.licenseNumber ||
      (parsed as any).licenceNo ||
      null;
    if (scannedPlate) {
      setManualLicenseNumber((prev) => prev || String(scannedPlate).toUpperCase());
    }
    if (parsed.colour) setColour((prev) => prev || parsed.colour!);
    if (parsed.vin) setVin(parsed.vin);
    if (parsed.engineNo) setEngineNo(parsed.engineNo);
    if (parsed.make) {
      const diskMake = parsed.make.trim();
      const makes = options.makes || [];
      if (makes.length > 0) {
        const match = makes.find(
          (m: any) => String(m).toLowerCase() === diskMake.toLowerCase(),
        );
        setMake((prev) => prev || (match ? String(match) : diskMake));
      } else {
        // Catalogue not loaded yet — defer resolution. Trigger an
        // unfiltered /api/vehicles/options fetch so `options.makes`
        // populates immediately; the reconciler useEffect downstream
        // then swaps to canonical casing.
        setPendingScannedMake(diskMake);
        fetchOptions({}).catch(() => {});
      }
    }
  }, [options.makes, fetchOptions]);
  // Reconcile a stashed scanned make against the catalogue once it
  // loads. Runs on every `options.makes` update. If a case-insensitive
  // match is found and the user hasn't already overridden Make with
  // something else in the meantime, swap to canonical. If no match at
  // all (catalogue coverage gap), fall back to the raw scanned string.
  useEffect(() => {
    if (!pendingScannedMake) return;
    const makes = options.makes || [];
    if (makes.length === 0) return;
    const match = makes.find(
      (m: any) => String(m).toLowerCase() === pendingScannedMake.toLowerCase(),
    );
    if (match) {
      setMake((prev) => (!prev || prev === pendingScannedMake) ? String(match) : prev);
    } else {
      setMake((prev) => prev || pendingScannedMake);
    }
    setPendingScannedMake(null);
  }, [options.makes, pendingScannedMake]);
  // Web desktop (>=1024px): in-page file-picker + decode fallback. On
  // native and narrow web, the Scan button still navigates to `scan.tsx`;
  // this handler is only wired into the web-desktop branch. See
  // `onScanPress` assignment below.
  const [webScanning, setWebScanning] = useState(false);
  const [webScanError, setWebScanError] = useState<string | null>(null);
  // Shared POST + apply used by BOTH the click-to-upload path
  // (`handleWebDesktopScan`) and the drag-and-drop path
  // (`handleDroppedLicenseFile`). Keeping this logic in one place
  // ensures the error-banner wording, loading state, and
  // `applyLicenseDiskParsed` call sequence stay identical across the
  // two entry points.
  const decodeAndApplyLicenseImage = useCallback(async (b64DataUrl: string) => {
    if (webScanning) return;
    setWebScanError(null);
    setWebScanning(true);
    let json: any;
    try {
      json = await apiFetch("/api/vehicles/license-disk/decode", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ image_base64: b64DataUrl }),
      });
    } catch (apiErr: any) {
      setWebScanning(false);
      setWebScanError(
        apiErr?.message ||
          "Could not read the barcode on that photo. Please try a clearer, close-up shot of the license disc.",
      );
      return;
    }
    setWebScanning(false);
    if (json?.raw) setLicenseDisk(json.raw);
    setLicenseDiskPhoto(b64DataUrl);
    applyLicenseDiskParsed(json?.parsed || null);
  }, [webScanning, applyLicenseDiskParsed]);
  // Drag-and-drop entry: validates mime, reads the dropped file into a
  // base64 data URL, then funnels through the shared decoder. Non-image
  // drops surface an inline error without hitting the backend.
  const handleDroppedLicenseFile = useCallback((file: File) => {
    if (webScanning) return;
    if (!file || !file.type || !file.type.startsWith("image/")) {
      setWebScanError("Please drop an image file (JPG, PNG, WEBP, HEIC).");
      return;
    }
    setWebScanError(null);
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (typeof result === "string") {
        decodeAndApplyLicenseImage(result);
      }
    };
    reader.onerror = () => {
      setWebScanError("Could not read the dropped file.");
    };
    try {
      reader.readAsDataURL(file);
    } catch {
      setWebScanError("Could not read the dropped file.");
    }
  }, [webScanning, decodeAndApplyLicenseImage]);
  const handleWebDesktopScan = useCallback(async () => {
    if (webScanning) return;
    setWebScanError(null);
    try {
      const res = await ImagePicker.launchImageLibraryAsync({
        base64: true,
        quality: 0.8,
        allowsEditing: false,
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
      });
      if (res.canceled || !res.assets?.[0]?.base64) return;
      const b64 = `data:image/jpeg;base64,${res.assets[0].base64}`;
      await decodeAndApplyLicenseImage(b64);
    } catch (err: any) {
      setWebScanning(false);
      setWebScanError(err?.message || "Something went wrong reading the photo.");
    }
  }, [webScanning, decodeAndApplyLicenseImage]);
  // ------ License disc parsing on focus ------
  useFocusEffect(
    useCallback(() => {
      (async () => {
        const buf = await storage.getItem<string>(SCAN_BUFFER_KEY, "");
        const parsedStr = await storage.getItem<string>(SCAN_PARSED_KEY, "");
        // Either a raw PDF-417 string, OR an OCR-only parsed payload
        // (backend Gemini fallback) should trigger auto-fill.
        if (buf || parsedStr) {
          if (buf) setLicenseDisk(buf);
          let parsed: LicenseDiskInfo | null = null;
          try {
            parsed = parsedStr
              ? JSON.parse(parsedStr)
              : (buf ? decodeLicenseDisk(buf) : null);
          } catch {
            parsed = buf ? decodeLicenseDisk(buf) : null;
          }
          setLicenseDiskInfo(parsed);
          // --- DIAG (temporary): what shape does licenseDiskInfo have at the
          //     moment the UI will try to render it? Remove once the native
          //     "License Number" bug is pinned.
          try {
            console.log("[DIAG licenseDiskInfo keys]", Object.keys(parsed ?? {}));
            console.log("[DIAG licenseDiskInfo.licenseNumber]", parsed?.licenseNumber);
            console.log("[DIAG licenseDiskInfo.licenceNo]", (parsed as any)?.licenceNo);
            console.log("[DIAG licenseDiskInfo full]", JSON.stringify(parsed));
          } catch (diagErr) {
            console.log("[DIAG licenseDiskInfo] stringify-failed", diagErr);
          }
          // Field mapping lives in `applyLicenseDiskParsed` so the web
          // desktop in-page scan path produces the same Submit state as
          // this native route. `applyLicenseDiskParsed` calls
          // `setLicenseDiskInfo(parsed)` again — a no-op for the second
          // call, kept so the helper is standalone.
          applyLicenseDiskParsed(parsed);
          // Also pull the licence-disc photograph if the scan flow
          // captured one (camera still-frame or gallery upload).
          const photo = await storage.getItem<string>(SCAN_PHOTO_KEY, "");
          if (photo) setLicenseDiskPhoto(photo);
          await storage.removeItem(SCAN_BUFFER_KEY);
          await storage.removeItem(SCAN_PARSED_KEY);
          await storage.removeItem(SCAN_PHOTO_KEY);
        }
      })();
    }, [])
  );

  return {
    fetchOptions,
    openWheel,
    setMakePick,
    setFuelPick,
    setYearPick,
    setTransPick,
    setModelPick,
    pendingScannedMake,
    setPendingScannedMake,
    applyLicenseDiskParsed,
    webScanning,
    setWebScanning,
    webScanError,
    setWebScanError,
    decodeAndApplyLicenseImage,
    handleDroppedLicenseFile,
    handleWebDesktopScan,
  };
}
