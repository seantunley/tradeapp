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

import { BLOCKS, tokenizeInline, type Block } from "@/src/features/help/privacyContent";
import { TRADE_FLOW_REDESIGN } from "@/src/features/flags";
import { TradePrivacy } from "@/src/features/help/TradePrivacy";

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
/** The redesigned Privacy page (3c) when the trade-flow flag is on (#193); today's otherwise. */
export default function Privacy() {
  return TRADE_FLOW_REDESIGN ? <TradePrivacy /> : <PrivacyScreen />;
}

function PrivacyScreen() {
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
