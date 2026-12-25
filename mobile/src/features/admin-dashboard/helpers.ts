export const PHOTO_ORDER: { key: string; fallback?: string; label: string }[] = [
  { key: "front_quarter", label: "Front Quarter" },
  { key: "front", label: "Front" },
  { key: "driver_side", fallback: "side_right", label: "Driver's Side" },
  { key: "passenger_side", fallback: "side_left", label: "Passenger Side" },
  { key: "rear", label: "Rear" },
  { key: "interior", label: "Interior" },
];

/** Where the car's valuation comes from (#331): its TransUnion trade value, none, or an offer made before that. */
export function valuationSource(s: { price: number | null; price_source?: string | null }): string {
  if (s.price == null) return "No valuation set on the car"; // TransUnion's own answer is on the TransUnion card (#1126)
  return s.price_source === "transunion" ? "TransUnion trade value" : "Earlier TradeApp offer";
}

/** Turn a report_orders type slug into a human title matching the mobile UI. */
export function formatReportName(type: string): string {
  const map: Record<string, string> = {
    lightstone: "Lightstone Report",
    carvertical: "CarVertical Report",
    kredo_cartrust: "CarTrust Report",
  };
  return map[type] || type.replace(/_/g, " ");
}
