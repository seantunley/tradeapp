/**
 * Support 3b, Privacy 3c and Why 3d (docs/design/README.md): the privacy policy split into its sections for the
 * index, the FAQ and its search, and the contact details. The FAQ follows how TradeAPP works today (covers don't
 * expire yet; R50 on every submission). Pure, so it is tested without rendering.
 */
import type { Block } from "./privacyContent";

export type Section = { title: string; blocks: Block[] };

/** The policy's blocks grouped under their numbered headings; anything before the first heading is "Overview". */
export function policySections(blocks: Block[]): Section[] {
  const out: Section[] = [];
  for (const b of blocks) {
    if (b.kind === "h2") { out.push({ title: b.text, blocks: [] }); continue; }
    if (!out.length) out.push({ title: "Overview", blocks: [] });
    out[out.length - 1].blocks.push(b);
  }
  return out;
}

export const FAQ: [string, string][] = [
  ["How does blind cover work?", "Dealers place a number on your vehicle without seeing anyone else's. You see every cover and choose one, or decline them all."],
  ["Does TradeAPP buy my vehicle?", "No. TradeAPP values the vehicle. Buyers are always other dealers who place cover."],
  ["What does a submission cost?", "R50 per vehicle (VAT included), charged on your monthly invoice whether or not covers come in."],
  ["How long do covers stay open?", "Until you accept one or decline them all. Covers don't expire."],
  ["Who can give cover?", "Managers and cover agents at verified dealerships."],
];

export function faqMatches(q: string): number[] {
  const t = q.trim().toLowerCase();
  return FAQ.map((_, i) => i).filter((i) => !t || `${FAQ[i][0]} ${FAQ[i][1]}`.toLowerCase().includes(t));
}

export const SUPPORT = {
  hours: "Mon–Fri 09:00–17:00 SAST",
  whatsapp: "27848819073",
  phone: "+27 84 881 9073",
  email: "dave@fourbuy.co.za",
};

export const feedbackMailto = (text: string) =>
  `mailto:${SUPPORT.email}?subject=${encodeURIComponent("TradeAPP feedback")}&body=${encodeURIComponent(text.trim())}`;

export const WHY: [string, string][] = [
  ["Verified dealers", "Every dealership is checked before it can trade."],
  ["TradeAPP valuation", "A trade range on every car, with TransUnion values alongside."],
  ["Blind cover", "Dealers bid without seeing each other. You see them all."],
  ["Know the vehicle", "VIN-linked accident, ownership and recall checks."],
];
