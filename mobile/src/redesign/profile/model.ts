/** Profile (#3a): what each card shows, from the signed-in user and their dealership. */
import type { User } from "@/src/context/AuthContext";
import type { DealershipInvoiceFields } from "@/src/features/profile/useProfile";

export const NOT_SET = "Not set";
export type Row = { k: string; v: string; wide?: boolean };

const val = (v?: string | null) => (v && v.trim()) || NOT_SET;

/** What only TradeApp changes on each card (#1613): an admin does, so the dealer is sent to Support. */
export const BY_SUPPORT = { contact: "your name, mobile number or email", invoice: "the company name or VAT number" };

export const initials = (u: User) =>
  ((u.dealer_info?.first_name?.[0] ?? "") + (u.dealer_info?.last_name?.[0] ?? "")).toUpperCase() || u.email[0].toUpperCase();

export const fullName = (u: User) => `${u.dealer_info?.first_name ?? ""} ${u.dealer_info?.last_name ?? ""}`.trim() || u.email;

/** Managerial rights at their dealership (the server's is_manager). */
export const isManager = (u: User | null | undefined) => !!(u?.is_manager ?? u?.is_pricing_agent);

/** The company details only a manager saves (the server's rule, routes/account.py): bank details, address, email, notes. */
export const managerOnly = (key: string) => key.startsWith("bank_") || ["address", "contact_email", "invoice_notes"].includes(key);
export const MANAGER_NOTE = "Only a manager at your dealership can change the greyed-out fields.";

/** "Manager · gives cover": the user's rights at their dealership. */
export function roleLine(u: User) {
  const manager = isManager(u);
  const gives = u.is_cover_agent ?? u.is_pricing_agent;
  return `${manager ? "Manager" : "Dealer"}${gives ? " · gives cover" : ""}`;
}

type D = (DealershipInvoiceFields & { province?: string | null }) | null;

export function cards(u: User, d: D) {
  const company = d?.name || u.dealership?.name || u.company_info?.company_name;
  return {
    contact: [
      { k: "First name", v: val(u.dealer_info?.first_name) },
      { k: "Surname", v: val(u.dealer_info?.last_name) },
      { k: "Email", v: u.email },
      { k: "Phone", v: val(u.dealer_info?.phone) },
      { k: "Job title", v: val(u.dealer_info?.job_title) },
      { k: "Role", v: roleLine(u) },
    ],
    invoice: [
      { k: "Company", v: val(company) },
      { k: "VAT no.", v: val(d?.vat_no) },
      { k: "Contact person", v: val(d?.contact_person) },
      { k: "Website", v: val(d?.website) },
    ],
    // One address field today (the design splits street, suburb, city and postcode).
    address: [
      { k: "Address", v: val(d?.address ?? u.dealership?.address), wide: true },
      { k: "Province", v: val(d?.province ?? u.dealership?.province) },
    ],
    banking: [
      { k: "Bank", v: val(d?.bank_name) },
      { k: "Account holder", v: val(d?.bank_account_holder) },
      { k: "Account no.", v: val(d?.bank_account_no) },
      { k: "Branch code", v: val(d?.bank_branch_code) },
    ],
  } satisfies Record<string, Row[]>;
}

/** What stops a password change before it is sent (the server checks the same, and whether the password is breached). */
export function passwordProblem(current: string, next: string, confirm: string): string | null {
  if (!current) return "Enter your current password.";
  if (next.trim().length < 12) return "Your new password needs at least 12 characters.";
  if (next !== confirm) return "The new passwords don't match.";
  if (next.trim() === current.trim()) return "Choose a new password, different from your current one.";
  return null;
}

export const passkeyLine = (n: number) => (n ? `${n} passkey${n > 1 ? "s" : ""}` : "No passkeys yet");
