

export type CoverSub = {
  id: string;
  year?: number | string;
  reference?: string;
  make_name?: string;
  model_name?: string;
  derivative_name?: string;
  year_of_production?: number;
  year_registered?: number;
  mileage?: number;
  thumbnail?: string | null;
  photos?: any;
  fuel_type?: string;
  transmission?: string;
  status?: string;
  my_cover?: {
    price_zar: number;
    created_at: string;
    updated_at?: string;
    status?: string; // "declined" when the car's owner declined it (#442)
    history?: { price_zar: number; at: string }[];
  } | null;
  // Only present on rows returned from the declined-silo endpoint.
  declined_at?: string;
  // #454: false once the car left the live feed or its deal concluded (no cover given or changed).
  can_place_cover?: boolean;
  // M&M catalogue code — stored at submit time; TU fallback.
  mm_code?: string | null;
  tu_values_mm_code?: string | null;
};

/** A car whose owner declined this dealer's cover: back in Available, to give another price (#460). */
export const redo = (s: CoverSub) => s.my_cover?.status === "declined";

// Resolve the M&M catalogue code for a cover row (stored → TU → null).
export function resolveSubMmCode(s: {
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

export type Tab = "available" | "given" | "declined";
