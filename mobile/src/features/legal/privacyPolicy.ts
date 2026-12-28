/** The privacy policy (docs/privacy-policy.md is the source of truth): shared by /privacy and its redesign (#211). */
// --- Content model --------------------------------------------------------
// Each block is a tagged union so the renderer is a simple switch.
// Keep the markdown source in /app/docs/privacy-policy.md as the SOURCE OF
// TRUTH — update both when the policy changes.
export type Block =
  | { kind: "h2"; text: string }
  | { kind: "h3"; text: string }
  | { kind: "p"; text: string }
  | { kind: "ul"; items: string[] }
  | { kind: "table"; headers: string[]; rows: string[][] };

export const EFFECTIVE_DATE = "8 October 2026";
export const LAST_UPDATED = "28 December 2026";

export const BLOCKS: Block[] = [
  { kind: "p", text: `**Effective date:** ${EFFECTIVE_DATE}  \n**Last updated:** ${LAST_UPDATED}` },

  { kind: "h2", text: "1. Who we are" },
  { kind: "p", text: "TradeApp is a vehicle valuation and dealer management platform." },
  {
    kind: "ul",
    items: [
      "**Operator:** TradeApp (business registration number: TBC)",
      "**Platform:** TradeApp (iOS app + web app at `https://www.tradeapp.co.za`)",
      "**Contact:** `dave@fourbuy.co.za`",
      "**Information Officer:** David Reid",
    ],
  },
  {
    kind: "p",
    text: "This policy describes how we collect, use, store, and share your personal information when you use TradeApp. We handle personal information in line with the **Protection of Personal Information Act, 2013 (POPIA)**.",
  },

  { kind: "h2", text: "2. Who this policy applies to" },
  {
    kind: "ul",
    items: [
      "**Dealership users** — admins, pricing agents, and regular dealers who log into TradeApp to value, buy, and sell vehicles.",
      "**Dealership customers** — individuals whose vehicle data is submitted into TradeApp by a dealer (for valuations, resale, or roadworthy verification).",
      "**Website visitors** — anyone who browses the public pages of `www.tradeapp.co.za`.",
    ],
  },

  { kind: "h2", text: "3. Information we collect" },
  { kind: "h3", text: "3.1 From dealership users (your dealer account)" },
  {
    kind: "ul",
    items: [
      "Full name, email address, phone number, dealership name and address",
      "Password (stored as a one-way hash — we never see your actual password)",
      "Role (admin / dealer / managerial dealer)",
      "Dealership billing details (banking info, VAT number)",
      "Profile photo (optional)",
    ],
  },
  { kind: "h3", text: "3.2 Vehicle submission data" },
  {
    kind: "ul",
    items: [
      "Licence disc contents: VIN, Register Number, Licence Number, Make, Model, Engine Number, Year, Expiry Date",
      "Vehicle photos uploaded by the dealer",
      "Odometer / mileage, condition notes, pricing requests",
      "Where your device was when you loaded a vehicle (its exact location, how accurate that is, and the time), if you allow it. We read it only while you load a new vehicle, never in the background. If you save the vehicle as a draft, its location is kept with the draft until the draft is sent or deleted. Only TradeApp staff can see it; other dealers can't. If staff open it on a map, the location is sent to Google Maps. If you don't allow it, you can still load the vehicle",
      "Associated owner details only where the dealer explicitly captures them for roadworthy or ownership reports (plate number, mileage, owner ID for ownership reports)",
    ],
  },
  { kind: "h3", text: "3.3 Billing and transaction data" },
  {
    kind: "p",
    text: "TradeApp does not currently take payments, hold card details or keep wallet balances. We keep your dealership's invoice details (see 3.1) so they can be printed on documents. If a billing service is added, this policy will be updated before it starts.",
  },
  { kind: "h3", text: "3.4 Usage data" },
  {
    kind: "ul",
    items: [
      "Login timestamps, actions taken in the app, features used",
      "Device model, operating system version, app version",
      "IP address and approximate location (for security logging)",
    ],
  },
  { kind: "h3", text: "3.5 Third-party VIN report data" },
  {
    kind: "p",
    text: "When you order a VIN report (factory options, ownership, accident history or service history), we pass the VIN and (where required) plate number to the vehicle data provider for that report. The provider returns vehicle data which we store and display to you.",
  },
  { kind: "h3", text: "3.6 Communications" },
  {
    kind: "ul",
    items: [
      "Support emails you send us",
      "Push notification tokens (for in-app alerts)",
      "Your mobile number, where you ask for a link by SMS or choose WhatsApp alerts",
    ],
  },

  { kind: "h2", text: "4. How we use this information" },
  {
    kind: "ul",
    items: [
      "**Service delivery** — valuations, submissions, VIN reports, deal tracking, stock management",
      "**Vehicle location** — checking that the province given for a vehicle is correct",
      "**Invoice details** — printing your dealership's invoice details on documents",
      "**Account management** — authentication, role-based access, security",
      "**Platform improvement** — understanding usage patterns to improve features",
      "**Legal compliance** — tax records, consumer protection, dispute resolution",
      "**Communication** — service updates, account notices, support responses",
    ],
  },
  {
    kind: "p",
    text: "We **do not** use your data for third-party advertising, cross-site tracking, or sell your personal information to anyone.",
  },

  { kind: "h2", text: "5. How we share this information" },
  { kind: "h3", text: "5.1 Service providers (processors)" },
  {
    kind: "p",
    text: "We use the following third-party processors. Each handles only the data strictly needed to perform their service:",
  },
  {
    kind: "table",
    headers: ["Processor", "Role", "Data processed", "Location"],
    rows: [
      ["Neon", "Primary database, including uploaded photos, licence disc scans and PDF reports", "All data held in TradeApp", "Germany (Frankfurt)"],
      ["Railway", "Hosting of the TradeApp server", "All data passing through the server", "Netherlands (Amsterdam)"],
      ["Cloudflare", "Hosting of the web app; network security and traffic routing in front of the app; bot checks on public forms", "IP address, browser and request details, and the content of requests that pass through it", "Global network (region as configured by the provider)"],
      ["Postmark", "Transactional email delivery", "Name, email address, email content", "Region as configured by the provider"],
      ["BulkSMS", "SMS delivery (a link to scan a licence disc with your phone)", "Mobile number, message text", "Region as configured by the provider"],
      ["Meta (WhatsApp)", "WhatsApp alerts you choose to receive", "Mobile number, name, vehicle description", "USA (region as configured by the provider)"],
      ["Apple, Google (Firebase) and your web browser's push service", "Push notifications", "Device push token, notification content", "USA (region as configured by the provider)"],
      ["Google", "Text and image processing provider (licence disc reading)", "Licence disc photos (the vehicle details printed on the disc)", "USA (region as configured by the provider)"],
      ["OpenAI or Anthropic (one at a time, as chosen by TradeApp)", "Text processing provider (market estimates, tyre estimates, recall guidance, advert copy)", "Vehicle details only (VIN, make, model, year, mileage, condition, specification, market values, vehicle report findings)", "USA (region as configured by the provider)"],
      ["Vehicle data providers", "VIN reports (ownership, accident history, factory options, service history) and vehicle values", "VIN, plate, make, model, year", "South Africa, Netherlands, United Kingdom"],
    ],
  },
  { kind: "h3", text: "5.2 Legal disclosures" },
  {
    kind: "p",
    text: "We may disclose data if compelled by South African law, a court order, or to protect the rights, property or safety of TradeApp, our users, or the public.",
  },
  { kind: "h3", text: "5.3 Business transfers" },
  {
    kind: "p",
    text: "If TradeApp is sold or restructured, data may transfer to the new entity under this same Privacy Policy.",
  },

  { kind: "h2", text: "6. International transfers of personal information" },
  {
    kind: "p",
    text: "Some of our processors are located outside South Africa or process data outside it: Neon (Germany), Railway (Netherlands), Cloudflare (global network), Postmark, Meta, Apple, Google, OpenAI, Anthropic, and some vehicle data providers. In line with POPIA Section 72, we only transfer personal information to countries that:",
  },
  {
    kind: "ul",
    items: [
      "Have substantially similar data protection laws, OR",
      "Where the processor is bound by binding corporate rules / adequate safeguards",
    ],
  },

  { kind: "h2", text: "7. How long we keep your information" },
  {
    kind: "table",
    headers: ["Data type", "Retention period"],
    rows: [
      ["Active account data", "For the life of your account"],
      ["Vehicle submissions", "5 years after submission (tax + audit)"],
      ["Billing + invoices", "7 years (SARS requirement)"],
      ["Support tickets", "2 years after resolution"],
      ["Login + usage logs", "12 months"],
      ["Deleted accounts", "Soft-deleted for 30 days, then anonymised / purged"],
    ],
  },

  { kind: "h2", text: "8. Your rights under POPIA" },
  { kind: "p", text: "You have the right to:" },
  {
    kind: "ul",
    items: [
      "**Access** — request a copy of the personal information we hold about you",
      "**Correct** — ask us to fix inaccurate or incomplete information",
      "**Delete** — ask us to delete your account and associated personal data (subject to legal retention requirements above)",
      "**Object** — object to processing in specific circumstances",
      "**Lodge a complaint** with the **Information Regulator** (South Africa) at https://inforegulator.org.za if you believe we've mishandled your data",
    ],
  },
  {
    kind: "p",
    text: "To exercise any of these rights, email `dave@fourbuy.co.za`. We respond within 30 days.",
  },

  { kind: "h2", text: "9. Children" },
  {
    kind: "p",
    text: "TradeApp is a business-to-business platform intended for licensed vehicle dealerships. We do not knowingly collect personal information from children under 18. If you believe a child has provided us with information, email us and we will remove it.",
  },

  { kind: "h2", text: "10. Security" },
  { kind: "p", text: "We implement reasonable technical and organisational safeguards:" },
  {
    kind: "ul",
    items: [
      "Passwords hashed with industry-standard algorithms (never stored in plain text)",
      "All API traffic over HTTPS/TLS 1.2+",
      "JWT-based authentication with 2-hour token expiry",
      "Role-based access controls",
      "Regular security review of third-party dependencies",
      "Encrypted backups",
    ],
  },
  {
    kind: "p",
    text: "No system is perfectly secure. If a data breach materially affects your personal information, we will notify you and the Information Regulator in line with POPIA Section 22.",
  },

  { kind: "h2", text: "11. Cookies and local storage" },
  { kind: "p", text: "TradeApp's web app uses:" },
  {
    kind: "ul",
    items: [
      "**Local storage** — to hold your authentication token so you stay logged in",
      "**Essential session cookies** — for login and security",
    ],
  },
  {
    kind: "p",
    text: "We do **not** use advertising cookies, cross-site tracking, or third-party analytics on the dealer-facing portions of the platform.",
  },

  { kind: "h2", text: "12. Permissions requested by the iOS app" },
  {
    kind: "table",
    headers: ["Permission", "Why we ask"],
    rows: [
      ["Camera", "Scanning licence disc barcodes and taking vehicle photos"],
      ["Location (while using the app)", "Saving where a vehicle was loaded, only while you load it"],
      ["Photo library", "Uploading existing vehicle photos"],
      ["Notifications", "Pricing updates, deal status changes, account alerts"],
    ],
  },
  {
    kind: "p",
    text: "You can revoke any of these permissions in iOS Settings → TradeApp at any time without losing core functionality (except camera/photo-dependent features).",
  },

  { kind: "h2", text: "13. Changes to this policy" },
  {
    kind: "p",
    text: "We may update this policy from time to time. Material changes will be announced in-app and via email at least 14 days before taking effect. Continued use after the effective date means you accept the updated policy.",
  },

  { kind: "h2", text: "14. Contact" },
  {
    kind: "ul",
    items: [
      "**Email:** `dave@fourbuy.co.za`",
      "**Information Officer:** David Reid",
      "**Information Regulator (SA):** https://inforegulator.org.za",
    ],
  },
];

// --- Minimal inline-markdown parser ---------------------------------------
// Supports **bold**, `code`, and bare http(s) links. Everything else is
// rendered as plain text. Deliberately tiny — this isn't a markdown
// renderer, it just preserves the voice of the source doc.
export type InlineToken =
  | { kind: "text"; value: string }
  | { kind: "bold"; value: string }
  | { kind: "code"; value: string }
  | { kind: "link"; value: string };

export function tokenizeInline(src: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  const pattern = /(\*\*[^*]+\*\*)|(`[^`]+`)|(https?:\/\/[^\s)]+)/g;
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(src)) !== null) {
    if (match.index > cursor) {
      tokens.push({ kind: "text", value: src.slice(cursor, match.index) });
    }
    const [raw] = match;
    if (raw.startsWith("**")) {
      tokens.push({ kind: "bold", value: raw.slice(2, -2) });
    } else if (raw.startsWith("`")) {
      tokens.push({ kind: "code", value: raw.slice(1, -1) });
    } else {
      tokens.push({ kind: "link", value: raw });
    }
    cursor = match.index + raw.length;
  }
  if (cursor < src.length) {
    tokens.push({ kind: "text", value: src.slice(cursor) });
  }
  return tokens;
}
