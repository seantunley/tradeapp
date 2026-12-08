/** Support's contact details and FAQ (#211). Contacts are today's (owner's decision, 3 December 2026): change them here. */
export const CONTACT = {
  whatsapp: "27848819073", // country code, no "+"
  phone: "+27 84 881 9073",
  email: "dave@fourbuy.co.za",
  hours: "Mon–Fri 08:00–17:00 · Sat 08:00–13:00",
};

/** The prototype's five questions and answers (data.js FAQ). Covers have no timer: the 14 days are the car's place in
 * the live feed, and covers stay open until the outcome (#454). No fees (#209). */
export const FAQ: [string, string][] = [
  ["How do covers work?", "Dealers place a number on your vehicle without seeing anyone else's. You see every cover and who gave it, and choose one, or decline all."],
  ["Does TradeAPP buy my vehicle?", "No. The vehicle is valued at its TransUnion trade value. Buyers are always other dealers who place cover."],
  ["How long do covers stay open?", "Your car is in the live feed for 14 days from when you load it, and dealers can give covers until then. Covers you have stay open after that, until you record the outcome."],
  ["Who can give cover?", "Managers and pricing agents at verified dealerships."],
  ["Can I contact the dealer who covered my car?", "Yes. Every cover on your car shows the dealer's name with Call and WhatsApp, so you can talk before you accept."],
];

export const matchesFaq = (q: string, [question, answer]: [string, string]) =>
  !q.trim() || `${question} ${answer}`.toLowerCase().includes(q.trim().toLowerCase());
