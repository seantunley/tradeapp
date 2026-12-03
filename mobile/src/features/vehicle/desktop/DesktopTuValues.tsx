/**
 * TransUnion vehicle values on desktop web: the shared TuValuesCard fed from the `tuValues` state and the persisted
 * `tu_values_*` fields. Used by the current desktop layout and the trade-flow redesign's Market tab.
 */
import React from "react";
import { TuValuesCard } from "@/src/components/vehicle/TuValuesCard";
import type { VehicleDetailView } from "@/src/features/vehicle/useVehicleDetail";

export function DesktopTuValues({ view }: { view: VehicleDetailView }) {
  const { sub, fetchTuValues, tuValues } = view;
  return (
    <TuValuesCard
      testIdPrefix="web-market-values"
      vin={sub?.vin}
      licenseNumber={sub?.license_number}
      onRefresh={() => fetchTuValues()}
      state={tuValues.kind as any}
      error={tuValues.kind === "error" ? tuValues.message : null}
      snapshot={{
        mmCode:
          tuValues.kind === "ok"
            ? tuValues.mmCode ?? null
            : tuValues.kind === "catalogued_no_values"
            ? tuValues.mmCode
            : (sub?.tu_values_mm_code ?? null) ||
              (sub?.mm_code && String(sub.mm_code).toUpperCase() !== "FREETEXT" ? String(sub.mm_code) : null),
        newListPriceZar:
          tuValues.kind === "catalogued_no_values"
            ? tuValues.listPrice
            : typeof sub?.tu_values_list_price === "number" ? sub.tu_values_list_price : null,
        tradeZar: tuValues.kind === "ok" ? tuValues.trade : typeof sub?.tu_values_trade === "number" ? sub.tu_values_trade : null,
        retailZar: tuValues.kind === "ok" ? tuValues.retail : typeof sub?.tu_values_retail === "number" ? sub.tu_values_retail : null,
        fetchedAt:
          tuValues.kind === "ok" || tuValues.kind === "not_in_catalogue" || tuValues.kind === "catalogued_no_values"
            ? tuValues.fetchedAt
            : sub?.tu_values_fetched_at ?? null,
        resultCode: tuValues.kind === "not_in_catalogue" ? tuValues.resultCode : null,
      }}
    />
  );
}
