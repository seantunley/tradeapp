import { formatZAR } from "@/src/utils/format";

// -----------------------------------------------------------------------------
// Types
// -----------------------------------------------------------------------------
export type Bucket = "pending" | "priced" | "delivered" | "deleted";

export type PublicSubmission = {
  id: string;
  reference: string;
  status: "pending" | "priced";
  seller: {
    full_name: string;
    phone: string;
    email: string;
    consent_accepted_at?: string;
    consent_ip?: string;
  };
  vehicle: {
    year: number;
    make: string;
    model: string;
    derivative?: string | null;
    vin?: string | null;
    mileage: number;
    colour?: string | null;
    transmission?: string | null;
    fuel_type?: string | null;
    date_of_test?: string | null;
    license_disk_data?: string | null;
  };
  condition: {
    overall: string;
    accident_damage: boolean;
    damage_notes?: string | null;
    service_history: string;
  };
  photos: Record<string, string | null>;
  price?: number | null;
  price_notes?: string | null;
  priced_at?: string | null;
  delivered_email_at?: string | null;
  delivered_whatsapp_at?: string | null;
  last_whatsapp_message?: string | null;
  last_email_subject?: string | null;
  last_email_body?: string | null;
  // Soft-delete markers — populated when an admin has moved this lead
  // into the Deleted silo. Nullable so pending / priced / delivered
  // rows stay untouched.
  deleted_at?: string | null;
  deleted_by?: string | null;
  deleted_by_email?: string | null;
  created_at: string;
  ip_address?: string | null;
  utm_source?: string | null;
  utm_medium?: string | null;
  utm_campaign?: string | null;
  market_values?: {
    status?: string;
    fetched_at?: string;
    trade_price_zar?: number | null;
    retail_price_zar?: number | null;
    adjusted_trade_zar?: number | null;
    adjusted_retail_zar?: number | null;
    market_price_zar?: number | null;
    new_price_zar?: number | null;
    mm_code?: string | null;
  } | null;
};

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------
export const fmtZAR = formatZAR;

 // one shared formatter (APP-11)

export const fmtDateTime = (iso?: string | null) => {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("en-ZA", {
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
};

export const fmtDate = (iso?: string | null) => {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleDateString("en-ZA", { day: "2-digit", month: "short", year: "numeric" });
  } catch {
    return iso;
  }
};

export const fmtKm = (n?: number) => (n ? n.toLocaleString("en-ZA") + " km" : "—");

export const parseIntSafe = (s: string) => {
  const n = parseInt(s.replace(/\s|,/g, ""), 10);
  return Number.isFinite(n) ? n : NaN;
};

export const defaultWaTemplate = (sub: PublicSubmission) => {
  const y = sub.vehicle.year;
  const mk = sub.vehicle.make;
  const md = sub.vehicle.model;
  const price = fmtZAR(sub.price || 0);
  return (
    `Hi ${sub.seller.full_name.split(" ")[0] || "there"} 👋

Thanks for requesting a valuation from TradeAPP

For your ${y} ${mk} ${md} we're offering:
${price}

Full valuation PDF (valid 30 days):
{{pdf_url}}

If you'd like to accept, just reply to this WhatsApp. We'll come to you, pay you on the spot and take care of all the admin.

Ref: ${sub.reference}
— TradeAPP`
  );
};

export const defaultEmailSubject = (sub: PublicSubmission) =>
  `Your TradeAPP valuation for the ${sub.vehicle.year} ${sub.vehicle.make} ${sub.vehicle.model} — ${sub.reference}`;

export const defaultEmailBody = (sub: PublicSubmission) => {
  return (
    `Hi ${sub.seller.full_name},

Thank you for requesting a valuation from TradeAPP

Vehicle: ${sub.vehicle.year} ${sub.vehicle.make} ${sub.vehicle.model}${sub.vehicle.derivative ? " " + sub.vehicle.derivative : ""}
Mileage: ${fmtKm(sub.vehicle.mileage)}

Our valuation: ${fmtZAR(sub.price || 0)}

The full valuation (with our reconditioning breakdown) is attached to this email as a PDF.

If you'd like to accept our offer, simply reply to this email and we'll be in touch to arrange collection at a time and place that suits you.

Kind regards,
The TradeAPP Team`
  );
};
