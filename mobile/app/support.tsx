/**
 * Public Support page.
 *
 * Mounted as a top-level route at `/support` so it's reachable without
 * authentication (added to PUBLIC_ROUTES in app/_layout.tsx). Dave links
 * this URL from App Store Connect's Support URL field — Apple reviewers
 * click it before approving, so it MUST render a real page (not a 404).
 *
 * Follows the exact structural pattern of ./privacy.tsx so the two public
 * pages feel consistent to anyone reading them: same inline-markdown
 * mini-parser, same block types, same hardcoded light theme, same max-720
 * article column.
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
import { TRADE_FLOW_REDESIGN } from "@/src/features/flags";
import { TradeSupport } from "@/src/features/help/TradeSupport";

// --- Content model --------------------------------------------------------
// Keep in sync with privacy.tsx's block schema.
type Block =
  | { kind: "h2"; text: string }
  | { kind: "h3"; text: string }
  | { kind: "p"; text: string }
  | { kind: "ul"; items: string[] }
  | { kind: "hr" };

const BLOCKS: Block[] = [
  { kind: "p", text: "Need help with TradeAPP? We've got you." },

  { kind: "h2", text: "Contact" },
  { kind: "p", text: "Email: `dave@fourbuy.co.za`" },
  {
    kind: "p",
    text: "We typically respond within one business day (Mon–Fri, 09:00–17:00 SAST).",
  },

  { kind: "h2", text: "Common questions" },

  { kind: "h3", text: "I can't log in" },
  {
    kind: "ul",
    items: [
      "Confirm you're using the email address your dealership admin registered.",
      "Tap **Forgot password** on the login screen to reset.",
      "If your account was deactivated, contact your dealership admin.",
    ],
  },

  { kind: "h3", text: "My submission is stuck on \"Pending\"" },
  {
    kind: "p",
    text: "TradeAPP's pricing team reviews each submission manually. Most are priced within 2 business hours during trading days. If a submission has been pending more than 24 hours, email `dave@fourbuy.co.za` with the TA- reference.",
  },

  { kind: "h3", text: "I need to order a VIN-linked report" },
  {
    kind: "p",
    text: "On the vehicle detail screen, scroll to **Order a VIN-Linked Report** and pick the report type. Reports are charged on your monthly invoice.",
  },

  { kind: "h3", text: "Billing and invoices" },
  {
    kind: "p",
    text: "Monthly invoices are generated on the 1st of each month and emailed to your dealership admin. If you need a reprint, log in and go to **Billing → Download Invoice PDF**. For queries, email `dave@fourbuy.co.za`.",
  },

  { kind: "h3", text: "How do I delete my account?" },
  {
    kind: "p",
    text: "Open the app → **Profile → Settings → Delete my account**. Your account is deactivated immediately. TradeAPP retains your dealership records for legal and auditing purposes.",
  },

  { kind: "h2", text: "Report a bug" },
  { kind: "p", text: "Email `dave@fourbuy.co.za` with:" },
  {
    kind: "ul",
    items: [
      "What you were doing when it happened",
      "Which screen you were on",
      "A screenshot if possible",
      "Your TA-reference number if relevant",
    ],
  },

  { kind: "hr" },

  { kind: "p", text: "TradeAPP (Pty) Ltd · `dave@fourbuy.co.za`" },
];

// --- Minimal inline-markdown parser ---------------------------------------
// Same tiny parser used by privacy.tsx. Supports **bold**, `code`, and
// bare http(s) links.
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
    case "hr":
      return <View style={styles.hr} />;
  }
}

// --- Page -----------------------------------------------------------------
/** The redesigned Support page (3b) when the trade-flow flag is on (#193); today's otherwise. */
export default function Support() {
  return TRADE_FLOW_REDESIGN ? <TradeSupport /> : <SupportScreen />;
}

function SupportScreen() {
  return (
    <ScrollView
      style={styles.outer}
      contentContainerStyle={styles.scrollContent}
      testID="support-screen"
    >
      <View style={styles.topBar}>
        <View style={styles.topBarInner}>
          <Text style={styles.topBarTitle}>TradeAPP — Support</Text>
          {Platform.OS === "web" ? (
            <Text
              style={styles.topBarLink}
              onPress={() => {
                if (typeof window !== "undefined") {
                  window.location.href = "/";
                }
              }}
              testID="support-back-link"
            >
              ← Back to TradeAPP
            </Text>
          ) : null}
        </View>
      </View>

      <View style={styles.article}>
        <Text style={styles.h1}>TradeAPP Support</Text>
        {BLOCKS.map((block, i) => (
          <BlockView key={i} block={block} />
        ))}
      </View>
    </ScrollView>
  );
}

// --- Styles ---------------------------------------------------------------
// Hardcoded light theme — same as privacy.tsx so the two public pages
// render identically regardless of the user's dark-mode preference.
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
  hr: {
    height: 1,
    backgroundColor: RULE,
    marginVertical: 20,
  },
});
