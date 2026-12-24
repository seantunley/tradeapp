import { StyleSheet, Platform } from "react-native";
import { spacing } from "@/src/theme";
import { type Palette } from "@/src/theme/ThemeContext";

export const makeStylesPart3 = (colors: Palette) => StyleSheet.create({
  gridBody: {
    padding: 10,
    gap: 3,
    flex: 1,
    justifyContent: "space-between",
  },
  gridTitle: {
    fontSize: 14,
    fontWeight: "800",
    letterSpacing: -0.1,
  },
  gridDeriv: {
    fontSize: 12,
    fontWeight: "600",
  },
  // Dedicated M&M catalogue code line for the compact grid card.
  gridMmLine: {
    color: colors.textSecondary,
    fontSize: 11,
    fontWeight: "600",
    marginTop: 2,
    fontVariant: ["tabular-nums"],
    fontFamily: Platform.select({
      ios: "Menlo",
      android: "monospace",
      default: "ui-monospace, SFMono-Regular, Menlo, monospace",
    }),
  },
  gridMetaRow: {
    flexDirection: "row",
    flexWrap: "wrap" as const,
    gap: 5,
    marginTop: 4,
  },
  gridMetaChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 999,
    backgroundColor: "rgba(255,255,255,0.05)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.10)",
  },
  gridMetaChipText: {
    fontSize: 10,
    fontWeight: "700",
  },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: spacing.sm, padding: spacing.lg },
  emptyTitle: { color: colors.text, fontSize: 18, fontWeight: "700", marginTop: spacing.sm },
  emptyText: { color: colors.textSecondary, fontSize: 14, textAlign: "center" },
});
