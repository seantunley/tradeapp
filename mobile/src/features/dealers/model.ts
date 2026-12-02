import { type Palette } from "@/src/theme/ThemeContext";

export type Dealer = {
  id: string;
  email: string;
  active?: boolean;
  is_pricing_agent?: boolean;
  is_manager?: boolean;
  is_cover_agent?: boolean;
  archived_at?: string | null;
  agreement_accepted_at?: string | null;
  dealer_info: { first_name: string; last_name: string; phone: string; job_title?: string | null };
  company_info: { company_name: string; company_address: string };
  submission_count: number;
  billable_count?: number;
  billable_total_zar?: number;
  reward_balance?: number;
  reward_lifetime_earned?: number;
  profile_pic?: string | null;
  cover_photo?: string | null;
  created_at: string;
  dealership_id?: string | null;
  dealership?: {
    id: string;
    name: string;
    address?: string;
    active?: boolean;
  } | null;
  // Populated by /api/admin/dealers when this dealer was created via
  // another dealer's referral link. Small subset only — never email/phone.
  referred_by?: {
    name: string;
    dealership?: string | null;
    code?: string | null;
  } | null;
};

// ---------------------------------------------------------------------------
// Batch C2a — Web admin cockpit charcoal palette.
//
// This file is reachable in two places:
//   • Native mobile route `/(app)/dealers` (opened from the admin home tile)
//   • Web admin cockpit (rendered inside WebAdminDashboard when
//     `view === "dealers"`)
//
// The native route MUST stay byte-identical. We therefore gate the retone
// on `Platform.OS === "web"`: on web, each component aliases `colors` to
// `COCKPIT_PALETTE` (so both the makeStyles output and every inline
// `colors.X` reference resolve to charcoal); on native, `colors` points
// to the theme palette exactly as before.
export const COCKPIT_PALETTE: Palette = {
  bg: "#151515",
  paper: "#202020",
  card: "#202020",
  cardElev: "#242424",
  border: "#3E3E3E",
  borderLight: "#3E3E3E",
  primary: "#F6F6F4",       // ivory ground for primary CTAs
  primaryDark: "#F6F6F4",
  neon: "#4ADE80",          // success green (billable meta, "active" switch)
  glow: "#F6F6F4",
  accent: "#60A5FA",
  warning: "#FBBF24",
  success: "#4ADE80",
  danger: "#F87171",
  text: "#F6F6F4",
  textSecondary: "#B9B9B9",
  textDisabled: "#8A8A8A",
  inputBg: "#151515",
  onPrimary: "#111111",     // text on ivory
  cta: "#F6F6F4",           // cockpit CTAs stay ivory (same as primary)
  onDanger: "#FFFFFF",
  overlay: "rgba(0,0,0,0.55)",
};
