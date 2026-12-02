/**
 * Public Privacy Policy page.
 *
 * Mounted as a top-level route at `/privacy` so it's reachable without
 * authentication (added to PUBLIC_ROUTES in app/_layout.tsx). Dave links
 * this URL from App Store Connect.
 *
 * The markdown source lives at /app/docs/privacy-policy.md. We embed a
 * structured copy of it here (plain React Native primitives) so the page
 * renders identically on native and web without pulling in a markdown
 * library or configuring a Metro resolver.
 */
import React from "react";
import {
  View,
  Text,
  ScrollView,
  StyleSheet,
  Platform,
  Linking,
} from "react-native";

// --- Content model --------------------------------------------------------
// Each block is a tagged union so the renderer is a simple switch.
// Keep the markdown source in /app/docs/privacy-policy.md as the SOURCE OF
// TRUTH — update both when the policy changes.
type Block =
  | { kind: "h2"; text: string }
  | { kind: "h3"; text: string }
  | { kind: "p"; text: string }
  | { kind: "ul"; items: string[] }
  | { kind: "table"; headers: string[]; rows: string[][] };

const EFFECTIVE_DATE = "8 October 2026";
const LAST_UPDATED = "8 October 2026";

const BLOCKS: Block[] = [
  { kind: "p", text: `**Effective date:** ${EFFECTIVE_DATE}  \n**Last updated:** ${LAST_UPDATED}` },

  { kind: "h2", text: "1. Who we are" },
  { kind: "p", text: "TradeAPP is a vehicle valuation and dealer management platform." },
  {
    kind: "ul",
    items: [
      "**Operator:** TradeAPP (business registration number: TBC)",
      "**Platform:** TradeAPP (iOS app + web app at `https://www.tradeapp.co.za`)",
      "**Contact:** `dave@fourbuy.co.za`",
      "**Information Officer:** David Reid",
    ],
  },
  {
    kind: "p",
    text: "This policy describes how we collect, use, store, and share your personal information when you use TradeAPP. We handle personal information in line with the **Protection of Personal Information Act, 2013 (POPIA)**.",
  },

  { kind: "h2", text: "2. Who this policy applies to" },
  {
    kind: "ul",
    items: [
      "**Dealership users** — admins, pricing agents, and regular dealers who log into TradeAPP to value, buy, and sell vehicles.",
      "**Dealership customers** — individuals whose vehicle data is submitted into TradeAPP by a dealer (for valuations, resale, or roadworthy verification).",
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
      "Associated owner details only where the dealer explicitly captures them for roadworthy or CarTrust reports (plate number, mileage, owner ID for CarTrust)",
    ],
  },
  { kind: "h3", text: "3.3 Billing and transaction data" },
  {
    kind: "ul",
    items: [
      "Wallet balance, credit/debit history",
      "Invoices and statements",
      "Payment records (if you pay via Stripe, Stripe stores card details — we only see masked card metadata and transaction IDs)",
    ],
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
    text: "When you order a VIN report (Outvin, Kredo CarTrust, Kredo VIN History, Land Rover OSH), we pass the VIN and (where required) plate number to the relevant vendor. The vendor returns vehicle data which we store and display to you.",
  },
  { kind: "h3", text: "3.6 Communications" },
  {
    kind: "ul",
    items: ["Support emails you send us", "Push notification tokens (for in-app alerts)"],
  },

  { kind: "h2", text: "4. How we use this information" },
  {
    kind: "ul",
    items: [
      "**Service delivery** — valuations, submissions, VIN reports, deal tracking, stock management",
      "**Billing** — invoicing, wallet management, payments",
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
      ["Cloudinary", "Hosting of older vehicle photos and PDF reports only (no new uploads; being moved to our own storage)", "Vehicle photos, PDF reports", "USA (Cloudinary data centres)"],
      ["Stripe", "Payment processing", "Masked card data, transaction records", "USA / EU"],
      ["Resend", "Transactional email delivery", "Email address, email content", "USA / EU"],
      ["Kredo (Pty) Ltd", "VIN reports (CarTrust, VIN History, Vehicle Values)", "VIN, plate, make, model, year", "South Africa"],
      ["Outvin", "VIN OEM factory decode", "VIN", "Netherlands"],
      ["Jaguar Land Rover (OSH portal)", "Land Rover service history lookups", "VIN", "United Kingdom"],
      ["Emergent LLM Platform (GPT, Gemini, Sora)", "Licence disc OCR, text/image generation", "Licence disc photos, make/model text", "USA"],
      ["MongoDB (via Emergent cloud infrastructure)", "Primary database", "All operational data", "Google Cloud Platform, us-central1 (Council Bluffs, Iowa, USA)"],
    ],
  },
  { kind: "h3", text: "5.2 Legal disclosures" },
  {
    kind: "p",
    text: "We may disclose data if compelled by South African law, a court order, or to protect the rights, property or safety of TradeAPP, our users, or the public.",
  },
  { kind: "h3", text: "5.3 Business transfers" },
  {
    kind: "p",
    text: "If TradeAPP is sold or restructured, data may transfer to the new entity under this same Privacy Policy.",
  },

  { kind: "h2", text: "6. International transfers of personal information" },
  {
    kind: "p",
    text: "Some of our processors (Cloudinary, Stripe, Resend, Outvin, Jaguar Land Rover, Emergent LLM) are located outside South Africa. In line with POPIA Section 72, we only transfer personal information to countries that:",
  },
  {
    kind: "ul",
    items: [
      "Have substantially similar data protection laws, OR",
      "Where the processor is bound by binding corporate rules / adequate safeguards, OR",
      "Where you have consented to the transfer (by using the service)",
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
    text: "TradeAPP is a business-to-business platform intended for licensed vehicle dealerships. We do not knowingly collect personal information from children under 18. If you believe a child has provided us with information, email us and we will remove it.",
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
  { kind: "p", text: "TradeAPP's web app uses:" },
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
      ["Photo library", "Uploading existing vehicle photos"],
      ["Notifications", "Pricing updates, deal status changes, account alerts"],
    ],
  },
  {
    kind: "p",
    text: "You can revoke any of these permissions in iOS Settings → TradeAPP at any time without losing core functionality (except camera/photo-dependent features).",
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
type InlineToken =
  | { kind: "text"; value: string }
  | { kind: "bold"; value: string }
  | { kind: "code"; value: string }
  | { kind: "link"; value: string };

function tokenizeInline(src: string): InlineToken[] {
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

function InlineText({ src, style }: { src: string; style?: any }) {
  // Render \n as a real line break (used by the top header block).
  const parts = src.split("\n");
  return (
    <Text style={style}>
      {parts.map((line, lineIdx) => (
        <React.Fragment key={lineIdx}>
          {lineIdx > 0 ? "\n" : null}
          {tokenizeInline(line).map((t, i) => {
            if (t.kind === "text") return <Text key={i}>{t.value}</Text>;
            if (t.kind === "bold") return <Text key={i} style={styles.bold}>{t.value}</Text>;
            if (t.kind === "code") return <Text key={i} style={styles.code}>{t.value}</Text>;
            // link
            return (
              <Text
                key={i}
                style={styles.link}
                onPress={() => Linking.openURL(t.value).catch(() => {})}
              >
                {t.value}
              </Text>
            );
          })}
        </React.Fragment>
      ))}
    </Text>
  );
}

// --- Block renderers ------------------------------------------------------
function Table({ headers, rows }: { headers: string[]; rows: string[][] }) {
  return (
    <View style={styles.table}>
      <View style={[styles.tableRow, styles.tableHeaderRow]}>
        {headers.map((h, i) => (
          <View key={i} style={styles.tableCell}>
            <Text style={[styles.tableCellText, styles.tableHeaderText]}>{h}</Text>
          </View>
        ))}
      </View>
      {rows.map((row, ri) => (
        <View
          key={ri}
          style={[styles.tableRow, ri % 2 === 1 && styles.tableRowAlt]}
        >
          {row.map((cell, ci) => (
            <View key={ci} style={styles.tableCell}>
              <InlineText src={cell} style={styles.tableCellText} />
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}

function BlockView({ block }: { block: Block }) {
  switch (block.kind) {
    case "h2":
      return <Text style={styles.h2}>{block.text}</Text>;
    case "h3":
      return <Text style={styles.h3}>{block.text}</Text>;
    case "p":
      return <InlineText src={block.text} style={styles.p} />;
    case "ul":
      return (
        <View style={styles.ul}>
          {block.items.map((item, i) => (
            <View key={i} style={styles.li}>
              <Text style={styles.liBullet}>•</Text>
              <InlineText src={item} style={styles.liText} />
            </View>
          ))}
        </View>
      );
    case "table":
      return <Table headers={block.headers} rows={block.rows} />;
  }
}

// --- Page -----------------------------------------------------------------
export default function PrivacyScreen() {
  return (
    <ScrollView
      style={styles.outer}
      contentContainerStyle={styles.scrollContent}
      testID="privacy-screen"
    >
      <View style={styles.topBar}>
        <View style={styles.topBarInner}>
          <Text style={styles.topBarTitle}>TradeAPP — Privacy Policy</Text>
          {Platform.OS === "web" ? (
            <Text
              style={styles.topBarLink}
              onPress={() => {
                if (typeof window !== "undefined") {
                  window.location.href = "/";
                }
              }}
              testID="privacy-back-link"
            >
              ← Back to TradeAPP
            </Text>
          ) : null}
        </View>
      </View>

      <View style={styles.article}>
        <Text style={styles.h1}>Privacy Policy — TradeAPP</Text>
        {BLOCKS.map((block, i) => (
          <BlockView key={i} block={block} />
        ))}
      </View>
    </ScrollView>
  );
}

// --- Styles ---------------------------------------------------------------
// Hardcoded light theme — the privacy page is public and must render the
// same whether or not the user has a dark-mode preference set in the app.
const INK = "#111827";
const INK_SOFT = "#374151";
const RULE = "#e5e7eb";
const CODE_BG = "#f3f4f6";
const LINK = "#1d4ed8";

const styles = StyleSheet.create({
  outer: {
    flex: 1,
    backgroundColor: "#ffffff",
  },
  scrollContent: {
    paddingBottom: 64,
  },
  topBar: {
    borderBottomWidth: 1,
    borderBottomColor: RULE,
    backgroundColor: "#ffffff",
  },
  topBarInner: {
    maxWidth: 720,
    width: "100%",
    alignSelf: "center",
    paddingHorizontal: 20,
    paddingVertical: 16,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 8,
  },
  topBarTitle: {
    fontSize: 15,
    fontWeight: "600",
    color: INK,
  },
  topBarLink: {
    fontSize: 14,
    color: LINK,
    textDecorationLine: "underline",
  },
  article: {
    maxWidth: 720,
    width: "100%",
    alignSelf: "center",
    paddingHorizontal: 20,
    paddingTop: 24,
  },
  h1: {
    fontSize: 28,
    fontWeight: "700",
    color: INK,
    marginBottom: 16,
    lineHeight: 36,
  },
  h2: {
    fontSize: 20,
    fontWeight: "700",
    color: INK,
    marginTop: 28,
    marginBottom: 10,
    lineHeight: 28,
  },
  h3: {
    fontSize: 16,
    fontWeight: "600",
    color: INK,
    marginTop: 16,
    marginBottom: 6,
    lineHeight: 22,
  },
  p: {
    fontSize: 15,
    lineHeight: 24,
    color: INK_SOFT,
    marginBottom: 12,
  },
  bold: {
    fontWeight: "700",
    color: INK,
  },
  code: {
    fontFamily: Platform.select({
      ios: "Menlo",
      android: "monospace",
      default: "ui-monospace, SFMono-Regular, Menlo, monospace",
    }),
    fontSize: 14,
    backgroundColor: CODE_BG,
    color: INK,
  },
  link: {
    color: LINK,
    textDecorationLine: "underline",
  },
  ul: {
    marginBottom: 12,
    gap: 6,
  },
  li: {
    flexDirection: "row",
    alignItems: "flex-start",
    paddingLeft: 4,
  },
  liBullet: {
    width: 16,
    fontSize: 15,
    lineHeight: 24,
    color: INK_SOFT,
  },
  liText: {
    flex: 1,
    fontSize: 15,
    lineHeight: 24,
    color: INK_SOFT,
  },
  table: {
    borderWidth: 1,
    borderColor: RULE,
    borderRadius: 6,
    overflow: "hidden",
    marginBottom: 16,
    marginTop: 4,
  },
  tableRow: {
    flexDirection: "row",
    borderBottomWidth: 1,
    borderBottomColor: RULE,
  },
  tableHeaderRow: {
    backgroundColor: "#f9fafb",
  },
  tableRowAlt: {
    backgroundColor: "#fcfcfd",
  },
  tableCell: {
    flex: 1,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRightWidth: 1,
    borderRightColor: RULE,
  },
  tableCellText: {
    fontSize: 13,
    lineHeight: 20,
    color: INK_SOFT,
  },
  tableHeaderText: {
    fontWeight: "700",
    color: INK,
  },
});
