/**
 * Build a WhatsApp deep-link that works on iOS, Android and Web.
 * Handles South African phone numbers: strips non-digits, converts leading 0 -> 27.
 */
export function buildWhatsappUrl(phone: string, message: string): string {
  const digits = (phone || "").replace(/\D/g, "");
  let intl = digits;
  if (intl.startsWith("0")) intl = "27" + intl.slice(1);
  else if (intl.startsWith("27")) intl = intl;
  else if (intl.length === 9) intl = "27" + intl; // already stripped leading 0
  return `https://wa.me/${intl}?text=${encodeURIComponent(message)}`;
}

/** TradeAPP staff to the dealer who loaded a car: a greeting naming the car. TradeAPP makes no offer of its own and
 * prices nothing (#331), so the message carries no price (#1126). */
export function buildDealerMessage(opts: {
  dealerFirstName?: string;
  reference?: string;
  year: number;
  make: string;
  model: string;
  derivative: string;
}): string {
  const name = opts.dealerFirstName ? `Hi ${opts.dealerFirstName},` : "Hi,";
  const ref = opts.reference ? `${opts.reference} — ` : "";
  const car = `${ref}${opts.year} ${opts.make} ${opts.model} ${opts.derivative}`.trim();
  return [name, `regarding ${car}.`, "— TradeApp"].join(" ");
}
