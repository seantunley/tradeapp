/**
 * Profile 3a (docs/design/README.md): the four detail cards (Contact, Company invoice details, Business address,
 * Banking) from the signed-in user and their dealership's invoice details. Missing values read "Not set"; the
 * account number shows only its last four digits. Pure, so it is tested without rendering.
 */
import type { DealershipInvoiceFields } from "./useProfile";

export const NOT_SET = "Not set";
export type Card = { id: string; title: string; editable: boolean; rows: { k: string; v: string }[] };

const v = (x: unknown) => (x == null || String(x).trim() === "" ? NOT_SET : String(x));
export const masked = (acct?: string | null) => (acct && acct.trim() ? `••••${acct.replace(/\s/g, "").slice(-4)}` : NOT_SET);

export function profileCards(user: any, d: DealershipInvoiceFields | null): Card[] {
  const role = [user?.role === "admin" ? "Admin" : "Dealer", user?.is_cover_agent ?? user?.is_pricing_agent ? "gives cover" : ""].filter(Boolean).join(" · ");
  return [
    { id: "contact", title: "Contact", editable: false, rows: [
      { k: "Email", v: v(user?.email) }, { k: "Phone", v: v(user?.dealer_info?.phone) },
      { k: "Job title", v: v(user?.dealer_info?.job_title) }, { k: "Role", v: role },
    ] },
    { id: "company", title: "Company invoice details", editable: true, rows: [
      { k: "Company", v: v(d?.name || user?.company_info?.company_name) }, { k: "VAT no.", v: v(d?.vat_no) },
      { k: "Contact person", v: v(d?.contact_person) }, { k: "Website", v: v(d?.website) },
    ] },
    { id: "address", title: "Business address", editable: true, rows: [
      { k: "Address", v: v(d?.address || user?.company_info?.company_address) }, { k: "Company reg. no.", v: v(d?.company_reg_no) },
    ] },
    { id: "banking", title: "Banking", editable: true, rows: [
      { k: "Bank", v: v(d?.bank_name) }, { k: "Account holder", v: v(d?.bank_account_holder) },
      { k: "Account no.", v: masked(d?.bank_account_no) }, { k: "Branch code", v: v(d?.bank_branch_code) },
    ] },
  ];
}
