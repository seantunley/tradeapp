import type { useSubmitFields } from "./hooks/useSubmitFields";
import { vinProblem, vinUnknown } from "@/src/utils/vin";

type Details = Pick<ReturnType<typeof useSubmitFields>,
  "manualLicenseNumber" | "vin" | "yearRegistered" | "yearOfProduction" | "make" | "model" | "derivative" | "colour" | "fuelType" |
  "transmission" | "mileage" | "bodyType" | "variantYearRange" | "manualEntry">;

/** In reading order, for both the form's inline feedback and its final validation. */
export function vehicleErrors(v: Details) {
  const badVin = vinProblem(v.vin);
  const min = v.manualEntry ? null : v.variantYearRange?.min;
  return {
    registration: v.manualLicenseNumber?.trim().length > 20 ? "Use up to 20 characters for the registration." : undefined,
    vin: badVin ? `Check the VIN. ${badVin}` : undefined,
    year_registered: !v.yearRegistered ? "Choose the year registered." :
      min && v.yearRegistered < min ? `Registration year cannot be earlier than ${min} — the first year this variant was built.` : undefined,
    year_of_production: v.yearOfProduction && String(v.yearOfProduction).length === 4 ? undefined : "Enter a four-digit year of production.",
    make: v.make?.trim() ? undefined : "Enter the make.",
    model: v.model?.trim() ? undefined : "Enter the model.",
    derivative: v.derivative?.trim() ? undefined : "Enter the derivative.",
    colour: vinUnknown(v.vin) && !v.colour ? "Choose a colour or scan the licence disc." : undefined,
    fuel_type: v.fuelType?.trim() ? undefined : "Enter the fuel type.",
    transmission: v.transmission?.trim() ? undefined : "Enter the transmission.",
    mileage: /^\d+$/.test((v.mileage || "").replace(/[, ]/g, "")) ? undefined : "Enter the current mileage.",
    body: v.bodyType ? undefined : "Choose the body type.",
  };
}
