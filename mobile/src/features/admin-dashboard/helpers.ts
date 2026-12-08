

// Resolve the M&M catalogue code for an admin list row.
export function _resolveSubMmCode(s: {
  mm_code?: string | null;
  tu_values_mm_code?: string | null;
}): string | null {
  const stored = s.mm_code;
  if (stored && String(stored).toUpperCase() !== "FREETEXT") {
    const t = String(stored).trim();
    if (t) return t;
  }
  const tu = s.tu_values_mm_code;
  if (tu) {
    const t = String(tu).trim();
    if (t) return t;
  }
  return null;
}

export const PHOTO_ORDER: { key: string; fallback?: string; label: string }[] = [
  { key: "front_quarter", label: "Front Quarter" },
  { key: "front", label: "Front" },
  { key: "driver_side", fallback: "side_right", label: "Driver's Side" },
  { key: "passenger_side", fallback: "side_left", label: "Passenger Side" },
  { key: "rear", label: "Rear" },
  { key: "interior", label: "Interior" },
];

/** Format a ZAR amount for the market-value + report cost tiles. */
export function fmtZar(v: number | null | undefined): string {
  if (v == null || Number.isNaN(v) || v === 0) return "—";
  return `R ${Number(v).toLocaleString("en-ZA", { maximumFractionDigits: 0 })}`;
}

/** Where the car's valuation comes from (#331): its TransUnion trade value, none, or an offer made before that. */
export function valuationSource(s: { price: number | null; price_source?: string | null }): string {
  if (s.price == null) return "No TransUnion valuation";
  return s.price_source === "transunion" ? "TransUnion trade value" : "Earlier TradeAPP offer";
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

// ---------------------------------------------------------------
// Admin cockpit "Home" charcoal palette — Batch A design refresh
// (approved 2026-01-29). These values are HARDCODED on purpose so
// the restyle is scoped to the home view and does not propagate
// into the dealer app, native app, narrow web, or any other admin
// sub-module (submissions / dealers / rewards / ads /
// catalogue / partner-api) which continue to use the theme-driven
// `colors` palette.
// ---------------------------------------------------------------
export const COCKPIT = {
  bg: "#151515",
  card: "#202020",
  cardElev: "#242424",
  border: "#3E3E3E",
  textPrimary: "#F6F6F4",
  textSecondary: "#B9B9B9",
  textMuted: "#8A8A8A",
};
