/** My car (Car Feed #479): what the screen writes about the covers and draws on the gauge, from the API's figures. */
import { rand } from "../format";
import { coverResult, isOpen, type Cover } from "./model";

export const coverDealerName = (c: Cover) => c.agent_dealership_name?.trim() || c.agent_name?.trim() || "Dealer";

export function coverAgentName(c: Cover) {
  const agent = c.agent_name?.trim();
  return agent && agent.toLowerCase() !== coverDealerName(c).toLowerCase() ? agent : null;
}

/** "R 322 000–R 338 000" over the open covers (one amount when they agree), or null when none is open. */
export function coverRange(covers: Cover[]) {
  const a = covers.filter(isOpen).map((c) => c.price_zar);
  if (!a.length) return null;
  const lo = Math.min(...a), hi = Math.max(...a);
  return lo === hi ? rand(lo) : `${rand(lo)}–${rand(hi)}`;
}

/** A cover's Status (Result once the deal is closed) cell: what became of it (#462, coverResult), Declined, or Open.
 *  Covers have no timer (#454). */
export function coverStatus(c: Cover, deal: any): { text: string; tone: "green" | "sand" | "white"; bought: boolean; result: boolean } {
  const r = coverResult(c, deal);
  if (r) return { text: r.text, tone: r.bought ? "green" : "sand", bought: r.bought, result: true };
  if (c.status === "closed" || c.status === "accepted" || c.status === "expired") {
    const text = c.status === "accepted" ? "Accepted" : c.status === "expired" ? "Expired" : "Closed";
    return { text, tone: "sand", bought: false, result: false };
  }
  return { text: c.status === "declined" ? "Declined" : "Active", tone: c.status === "declined" ? "sand" : "white", bought: false, result: false };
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
