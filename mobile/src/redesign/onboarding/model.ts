/** Shared wizard data and validation; the server is authoritative on submission. */
export const PROVINCES = ["Eastern Cape", "Free State", "Gauteng", "KwaZulu-Natal", "Limpopo", "Mpumalanga", "Northern Cape", "North West", "Western Cape"];
export const ROLES = ["Dealer principal", "Used car manager", "Sales executive"];
export const STEPS = ["Your details", "Business identity", "Dealership operations", "Supporting documents", "Preferences and declarations", "Review and submit"];
export const DESCRIPTIONS = [
  "Who should we contact about this application?",
  "Use the details registered for your business.",
  "Tell us where you trade and how your dealership operates.",
  "Add the documents that help us verify your dealership, or prepare them for later.",
  "Choose how we contact you and confirm your application.",
  "Check your details before sending your application to TradeApp.",
];

export const emptyForm = {
  first_name: "", surname: "", dealership: "", email: "", mobile: "", province: "", role: "", referral_code: "",
  registered_name: "", entity_type: "", company_reg_no: "", vat_registered: "", vat_no: "", tax_no: "",
  address: "", same_registered_address: true, registered_address: "", regions: [] as string[],
  additional_sites: [] as string[], website: "", accounts_contact_name: "", accounts_contact_phone: "",
  accounts_contact_email: "", notifications: "", privacy_acknowledged: false, application_declaration: false,
  marketing_opt_in: false,
};
export type Form = typeof emptyForm;
export type Key = keyof Form;
export type Problems = Partial<Record<Key, string>>;
export const LABELS: Record<Key, string> = {
  first_name: "First name", surname: "Surname", dealership: "Trading name", email: "Work email", mobile: "Mobile",
  province: "Home province", role: "Your role", referral_code: "Referral code", registered_name: "Registered name",
  entity_type: "Business type", company_reg_no: "CIPC number", vat_registered: "VAT registered", vat_no: "VAT number",
  tax_no: "Income tax number", address: "Trading address", same_registered_address: "Registered address is the same",
  registered_address: "Registered address", regions: "Regions covered", additional_sites: "Additional sites", website: "Website",
  accounts_contact_name: "Accounts contact name", accounts_contact_phone: "Accounts contact number",
  accounts_contact_email: "Accounts contact email", notifications: "Application updates", privacy_acknowledged: "Privacy policy acknowledged",
  application_declaration: "Application declaration accepted", marketing_opt_in: "Marketing updates",
};
export const STEP_KEYS: Key[][] = [
  ["first_name", "surname", "email", "mobile", "role", "referral_code"],
  ["registered_name", "dealership", "entity_type", "company_reg_no", "vat_registered", "vat_no", "tax_no"],
  ["address", "same_registered_address", "registered_address", "province", "regions", "additional_sites", "website",
    "accounts_contact_name", "accounts_contact_phone", "accounts_contact_email"],
  [],
  ["notifications", "privacy_acknowledged", "application_declaration", "marketing_opt_in"],
  [],
];
const emailOK = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim());

export function validate(f: Form): Problems {
  const p: Problems = {};
  if (!f.first_name.trim()) p.first_name = "Enter your first name.";
  if (!f.surname.trim()) p.surname = "Enter your surname.";
  if (!emailOK(f.email)) p.email = "Enter a valid email address.";
  if (!/^[0-9 +()-]{7,20}$/.test(f.mobile.trim()) || f.mobile.replace(/\D/g, "").length < 9) p.mobile = "Enter a valid mobile number.";
  if (!ROLES.includes(f.role)) p.role = "Choose your role.";
  if (f.referral_code && !/^[A-Za-z0-9-]{1,20}$/.test(f.referral_code.trim())) p.referral_code = "Use letters, numbers and hyphens.";
  if (f.registered_name.trim().length < 2) p.registered_name = "Enter the registered business name.";
  if (f.dealership.trim().length < 2) p.dealership = "Enter the trading name.";
  if (!f.entity_type) p.entity_type = "Choose your business type.";
  if (f.entity_type === "company" && !/^\d{4}\/\d{6}\/\d{2}$/.test(f.company_reg_no.trim())) p.company_reg_no = "Use YYYY/NNNNNN/NN.";
  if (!f.vat_registered) p.vat_registered = "Choose your VAT status.";
  if (f.vat_registered === "yes" && !/^4\d{9}$/.test(f.vat_no.trim())) p.vat_no = "Enter a 10-digit VAT number starting with 4.";
  if (f.tax_no && !/^\d{10}$/.test(f.tax_no.trim())) p.tax_no = "Enter a 10-digit tax number, or leave blank.";
  if (!f.address.trim()) p.address = "Enter the trading address.";
  if (!f.same_registered_address && !f.registered_address.trim()) p.registered_address = "Enter the registered address.";
  if (!PROVINCES.includes(f.province)) p.province = "Choose your home province.";
  if (!f.regions.length) p.regions = "Select at least one province.";
  if (f.additional_sites.some((site) => !site.trim())) p.additional_sites = "Enter each branch address or remove the empty branch.";
  if (f.accounts_contact_email && !emailOK(f.accounts_contact_email)) p.accounts_contact_email = "Enter a valid accounts email.";
  if (!f.notifications) p.notifications = "Choose how we should contact you.";
  if (!f.privacy_acknowledged) p.privacy_acknowledged = "Acknowledge the privacy policy.";
  if (!f.application_declaration) p.application_declaration = "Confirm the declaration.";
  for (const key of Object.keys(f) as Key[]) {
    const val = f[key];
    if (typeof val === "string" && /[\r\n\x00<>]/.test(val)) p[key] = "Use plain text on one line.";
  }
  if (f.additional_sites.some((site) => /[\r\n\x00<>]/.test(site))) p.additional_sites = "Use plain text on one line.";
  return p;
}

export function firstInvalidStep(p: Problems) {
  return STEP_KEYS.findIndex((keys) => keys.some((k) => p[k]));
}

/** `documentIds`: the supporting documents the applicant reviewed; the server refuses the submission if they changed (#728). */
export function submission(f: Form, token: string, revision: number, documentIds?: string[]) {
  const { first_name, surname, dealership, email, mobile, province, role, referral_code, ...onboarding } = f;
  return { first_name: first_name.trim(), surname: surname.trim(), dealership: dealership.trim(), email: email.trim(),
    mobile: mobile.trim(), province, role, referral_code: referral_code.trim() || null, draft_token: token,
    draft_revision: revision, onboarding: { ...onboarding, vat_no: f.vat_registered === "yes" ? f.vat_no.trim() : "",
      registered_address: f.same_registered_address ? f.address.trim() : f.registered_address.trim() },
    ...(documentIds ? { document_ids: documentIds } : {}) };
}

export const ENTITY_LABELS: Record<string, string> = { company: "Registered company", sole_proprietor: "Sole proprietor", other: "Other registered entity" };
export const VAT_LABELS: Record<string, string> = { yes: "Yes", no: "No", unsure: "Not sure" };
export const CONTACT_LABELS: Record<string, string> = { email: "Email", phone: "Phone", both: "Email and phone" };
export function displayValue(f: Form, k: Key) {
  const val = f[k];
  if (k === "tax_no" || k === "vat_no") return typeof val === "string" && val ? "•••• " + val.slice(-4) : "Not supplied";
  if (k === "entity_type") return ENTITY_LABELS[f.entity_type] || "Not supplied";
  if (k === "vat_registered") return VAT_LABELS[f.vat_registered] || "Not supplied";
  if (k === "notifications") return CONTACT_LABELS[f.notifications] || "Not supplied";
  if (k === "registered_address" && f.same_registered_address) return f.address || "Not supplied";
  if (typeof val === "boolean") return val ? "Yes" : "No";
  if (Array.isArray(val)) return val.join("; ") || "None";
  return val || "Not supplied";
}

/** Required-field completion, independent of the current step or optional fields. */
export function requiredProgress(f: Form): number {
  const keys: Key[] = ["first_name", "surname", "email", "mobile", "role", "registered_name", "dealership", "entity_type", "vat_registered", "address", "province", "regions", "notifications", "privacy_acknowledged", "application_declaration"];
  if (f.entity_type === "company") keys.push("company_reg_no");
  if (f.vat_registered === "yes") keys.push("vat_no");
  if (!f.same_registered_address) keys.push("registered_address");
  const errors = validate(f);
  return Math.round(100 * keys.filter((k) => !errors[k]).length / keys.length);
}
export function formatCipc(value: string): string {
  if (/[^0-9/]/.test(value)) return value;
  const digits = value.replace(/\D/g, "");
  if (digits.length > 12) return value;
  return [digits.slice(0, 4), digits.slice(4, 10), digits.slice(10)].filter(Boolean).join("/");
}

// Local numbers may arrive with the trunk zero or with the country code via autofill.
// Keep explicit international numbers intact. The visual prefix is never counted as input.
export function mobileForDisplay(value: string) {
  return value.replace(/^\+27\s*/, "");
}
export function mobileForDraft(value: string) {
  const digits = value.replace(/[ ()-]/g, "");
  if (!/^\d+$/.test(digits)) return value;
  if (/^27\d{9}$/.test(digits)) return "+" + digits;
  if (/^0\d{9}$/.test(digits)) return "+27" + digits.slice(1);
  if (/^[1-9]\d{8}$/.test(digits)) return "+27" + digits;
  return value;
}
