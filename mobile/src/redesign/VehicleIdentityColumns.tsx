import React from "react";

import { km, plateSortValue } from "./format";
import type { Col } from "./Table";
import { Plate } from "./ui";

type VehicleIdentity = { reference?: string | null; license_number?: string | null; mileage?: number | null };

export function vehicleIdentityColumns<T>(vehicle: (row: T) => VehicleIdentity, { mileageWidth = 94, plateWidth = 118, referenceWidth }: {
  mileageWidth?: number; plateWidth?: number; referenceWidth?: number;
} = {}): Col<T>[] {
  return [
    { key: "ref", label: "TA number", ...(referenceWidth ? { width: referenceWidth } : { minWidth: 123, flex: 0.85 }), sortValue: row => vehicle(row).reference?.trim(),
      render: row => vehicle(row).reference?.trim() || "—" },
    { key: "plate", label: "Registration", width: plateWidth, sortValue: row => plateSortValue(vehicle(row).license_number), render: row => {
      const plate = vehicle(row).license_number?.trim();
      return plate ? <Plate small text={plate} /> : "—";
    } },
    { key: "km", label: "Mileage", width: mileageWidth, align: "right", sortValue: row => vehicle(row).mileage,
      render: row => km(vehicle(row).mileage).replace(/ /g, "\u00a0") },
  ];
}
