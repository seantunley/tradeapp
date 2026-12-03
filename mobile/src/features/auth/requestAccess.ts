/**
 * Request dealer access (1b): the form's choices, what is required, and the WhatsApp message it sends. Accounts are
 * still created by a TradeAPP admin (public sign-up is off), so the request goes to the admin on WhatsApp as today.
 */
export const PROVINCES = ["Gauteng", "Western Cape", "KwaZulu-Natal", "Eastern Cape", "Free State", "Limpopo", "Mpumalanga", "North West", "Northern Cape"] as const;
export const ROLES = ["Dealer principal", "Used car manager", "Sales executive"] as const;
export const ADMIN_WHATSAPP = "27848819073";

export type AccessRequest = {
  firstName: string; surname: string; dealership: string; email: string; mobile: string;
  province: string; role: string; referral: string;
};

/** The first missing field, in form order, or null when the request can go. */
export function missingField(r: AccessRequest): string | null {
  const need: [keyof AccessRequest, string][] = [
    ["firstName", "first name"], ["surname", "surname"], ["dealership", "dealership name"], ["email", "work email"], ["mobile", "mobile"],
  ];
  const gap = need.find(([k]) => !r[k].trim());
  if (gap) return `Please enter your ${gap[1]}.`;
  if (!/^\S+@\S+\.\S+$/.test(r.email.trim())) return "Please enter a valid work email.";
  return null;
}

export function whatsappUrl(r: AccessRequest): string {
  const lines = [
    "Hi TradeAPP,", "", "I'd like to request dealer access.", "",
    `Name: ${r.firstName.trim()} ${r.surname.trim()}`,
    `Dealership: ${r.dealership.trim()}`,
    `Work email: ${r.email.trim()}`,
    `Mobile: ${r.mobile.trim()}`,
    `Province: ${r.province}`,
    `Role: ${r.role}`,
    ...(r.referral.trim() ? [`Referral code: ${r.referral.trim().toUpperCase()}`] : []),
  ];
  return `https://wa.me/${ADMIN_WHATSAPP}?text=${encodeURIComponent(lines.join("\n"))}`;
}
