/** Support's contact details and FAQ (#211). Contacts are today's (owner's decision, 3 December 2026): change them here. */
export const CONTACT = {
  whatsapp: "27848819073", // country code, no "+"
  phone: "+27 84 881 9073",
  email: "dave@fourbuy.co.za",
  hours: "Mon–Fri 08:00–17:00 · Sat 08:00–13:00",
};

export const FAQ_TOPICS = ["Getting started", "Covers", "Reports & values", "Account"] as const;
export type FaqTopic = (typeof FAQ_TOPICS)[number];
type Faq = readonly [topic: FaqTopic, question: string, answer: string];

export const FAQ: readonly Faq[] = [
  ["Covers", "How do covers work?", "Other dealers can give you a price for your vehicle. Open it under Current covers or Submissions to compare the offers and see who gave each one."],
  ["Covers", "Does TradeAPP buy my vehicle?", "The buyers are other dealers. TradeAPP lets you submit your vehicle, compare covers, and record the deal outcome."],
  ["Covers", "How long do covers stay open?", "The vehicle stays in the live feed for 14 days from submission. Covers you receive stay open until you record the outcome."],
  ["Covers", "Who can give cover?", "Dealers with Give cover permission can place covers. If you need access, check with your dealership manager."],
  ["Covers", "Can I contact the dealer who covered my car?", "Open your submission and select Contact next to the cover. You can call or use WhatsApp before making a decision."],
  ["Getting started", "How do I submit a vehicle?", "Open Get cover. Scan or upload the licence disc, or enter the plate and VIN. Check the vehicle details before completing the submission."],
  ["Getting started", "How do I resume a saved draft?", "On Get cover, select Resume draft next to Current covers to continue your latest draft. Use Saved drafts to pick another vehicle."],
  ["Covers", "Where can I see new covers?", "Open Alerts from the desktop sidebar or use Recent activity on Home. Open the vehicle to review its covers."],
  ["Reports & values", "Where do I find the Trust Report?", "Open a vehicle in Give cover or Submissions and select Trust Report. In Give cover on the web, the preview includes download and print options."],
  ["Reports & values", "Why are trade and retail values labelled as estimates?", "When TransUnion has no value and an estimate is available, TradeAPP marks it in amber. The estimate uses the M&M code, year and model."],
  ["Account", "How do I reset my password?", "Select Forgot password on the sign-in screen and follow the instructions sent to your email address."],
  ["Account", "Where do I manage my profile or security?", "Select your dealership name on the desktop sidebar to open Profile. You can review your details and manage sign-in settings under Security."],
];

export function matchesFaq(query: string, [topic, question, answer]: Faq) {
  const text = `${topic} ${question} ${answer}`.toLowerCase();
  return query.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).every(word => text.includes(word));
}
