/** My car (Car Feed #479): what the screen writes about the covers and draws on the gauge, from the API's figures. */
import { expiry, rand } from "../format";
import { isOpen, type Cover } from "./model";

/** "R 322 000–R 338 000" over the open covers (one amount when they agree), or null when none is open. */
export function coverRange(covers: Cover[], now = Date.now()) {
  const a = covers.filter((c) => isOpen(c, now)).map((c) => c.price_zar);
  if (!a.length) return null;
  const lo = Math.min(...a), hi = Math.max(...a);
  return lo === hi ? rand(lo) : `${rand(lo)}–${rand(hi)}`;
}

/** A cover's Status cell, as main shows it on the cover card: Declined, or the cover's own time left. */
export function coverStatus(c: Cover, now = Date.now()): { text: string; warn: boolean } {
  if (c.status === "declined") return { text: "Declined", warn: false };
  const e = expiry(c.expires_at, now);
  return e.text ? { text: e.text.replace(/^Expires in /, "") + (e.expired ? "" : " left"), warn: e.warn } : { text: "Open", warn: false };
}

/**
 * The gauge around the TransUnion trade value (app.js carGauge): the band 5% either side of it, and a scale wide
 * enough for every cover and the retail value. Null without a trade value: the gauge never draws a value of its own.
 */
export function gaugeFigures(trade: number | null | undefined, retail: number | null | undefined, amounts: number[]) {
  if (typeof trade !== "number" || trade <= 0) return null;
  const k = (n: number) => Math.round(n / 1000) * 1000;
  const lo = k(trade * 0.95), hi = k(trade * 1.05);
  const min = Math.floor((Math.min(lo, ...amounts) * 0.92) / 1000) * 1000;
  const max = Math.ceil((Math.max(typeof retail === "number" ? retail : hi, hi, ...amounts) * 1.03) / 1000) * 1000;
  return { lo, hi, min, max };
}

const digits = (p: string) => p.replace(/[^\d+]/g, "");
export const telHref = (p: string) => `tel:${digits(p)}`;
/** South African numbers for WhatsApp: 082… → 2782…. */
export const waHref = (p: string) => {
  const d = digits(p).replace(/^\+/, "");
  return `https://wa.me/${d.startsWith("0") ? `27${d.slice(1)}` : d}`;
};

/** The phone's Deal done / No deal bar shows once the page has scrolled past the hero (`.cbar.on`). */
export const showBar = (scrollY: number) => scrollY > 360;
