import { StyleSheet, Platform } from "react-native";
import { fonts } from "@/src/theme";

export const webStylesPart1 = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: "#0C0C0C",
  },
  scroll: {
    paddingHorizontal: 32,
    paddingTop: 20,
    paddingBottom: 64,
    gap: 20,
    maxWidth: 1480,
    width: "100%",
    marginHorizontal: "auto",
  },
  // ─── Phase 2 identity-edit tokens (web-desktop only) ─────────────
  // Inline VIN / Engine / Plate edit UI inside the Identity & Licence
  // card. Hidden entirely when the viewer isn't an admin or an
  // owning-dealership user, or when all three identity fields are
  // already populated. Each row shrinks to accommodate the input
  // width without stealing from the Save button; the error pill
  // wraps to a second row when it needs to.
  identityEditWrap: {
    gap: 10,
    paddingBottom: 4,
  },
  identityEditHint: {
    color: "#B5B8BE",
    fontSize: 13,
    lineHeight: 18,
  },
  identityEditRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    flexWrap: "wrap",
  },
  identityEditLabel: {
    color: "#B5B8BE",
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 1.1,
    textTransform: "uppercase",
    width: 72,
  },
  identityEditInput: {
    flex: 1,
    minWidth: 180,
    height: 40,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderColor: "#303236",
    borderRadius: 10,
    backgroundColor: "#101112",
    color: "#F5F5F5",
    fontSize: 14,
    fontFamily: fonts.mono,
    letterSpacing: 0.4,
  },
  identityEditSaveBtn: {
    paddingHorizontal: 16,
    height: 40,
    minWidth: 72,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#FFFFFF",
    borderRadius: 10,
  },
  identityEditSaveText: {
    color: "#111111",
    fontSize: 14,
    fontWeight: "700",
  },
  identityEditError: {
    width: "100%",
    color: "#F87171",
    fontSize: 13,
    marginTop: -2,
    paddingLeft: 82,
  },
  // ─── Phase 1 Hero + TU card tokens (Oct 2026 handover) ───────────
  // Colour palette (brief §5): page `#101112`, panel `#191A1C`,
  // border/divider `#303236`, primary text `#F5F5F5`, muted `#B5B8BE`.
  // Scoped to the web-desktop Vehicle Detail branch; never applied to
  // native, narrow web, or any other screen. The old `headerBlock` /
  // `headerLeft` / `headerDealer` / `miniCover*` styles above are kept
  // untouched so if any shared child still references them nothing
  // breaks — only the hero JSX has been migrated to the tokens below.

  heroCard: {
    flexDirection: "row",
    alignItems: "stretch",
    gap: 24,
    padding: 24,
    backgroundColor: "#191A1C",
    borderWidth: 1,
    borderColor: "#303236",
    borderRadius: 16,
    flexWrap: "wrap",
  },
  heroLeft: {
    flex: 1,
    minWidth: 320,
    gap: 20,
    minHeight: 88,
  },
  // 1 px vertical divider between the vehicle (left) and dealer (right)
  // columns. Rendered as a thin flex child so it sits exactly in the
  // 24 px gap without pushing other elements. Hides on narrow web via
  // flex-wrap: when `heroRight` wraps below, this View still renders
  // but visually collapses to a zero-impact hairline between a wrapped
  // left column and the next-row right column. Acceptable — the hero
  // reflows to a stacked layout before this edge case matters.
  heroDivider: {
    width: 1,
    alignSelf: "stretch",
    backgroundColor: "#303236",
  },
  heroRight: {
    width: 340,
    maxWidth: "100%",
    gap: 14,
    alignSelf: "flex-start",
  },
  heroMakeTile: {
    width: 88,
    height: 88,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#303236",
    backgroundColor: "#101112",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  heroMakeIconLarge: {
    width: 68,
    height: 68,
  },
  heroCoverFrame: {
    width: "100%",
    aspectRatio: 16 / 9,
    backgroundColor: "#101112",
    borderWidth: 1,
    borderColor: "#303236",
    borderRadius: 12,
    overflow: "hidden",
  },
  heroCoverImg: {
    width: "100%",
    height: "100%",
  },
  heroCoverEmpty: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  heroDealerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  heroAvatarFrame: {
    width: 64,
    height: 64,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#303236",
    backgroundColor: "#101112",
    overflow: "hidden",
    flexShrink: 0,
  },
  heroAvatarImg: {
    width: "100%",
    height: "100%",
  },
  heroAvatarFallback: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  heroAvatarFallbackText: {
    color: "#F5F5F5",
    fontSize: 22,
    fontWeight: "800",
    letterSpacing: 0.4,
  },
  heroDealerBody: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  heroDealerName: {
    color: "#F5F5F5",
    fontSize: 18,
    fontWeight: "700",
  },
  heroDealerRole: {
    color: "#B5B8BE",
    fontSize: 14,
    fontWeight: "500",
  },
  heroDealerCompanyRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 2,
  },
  heroDealerCompany: {
    color: "#B5B8BE",
    fontSize: 14,
    fontWeight: "600",
    flexShrink: 1,
  },
  heroHairline: {
    height: 1,
    width: "100%",
    backgroundColor: "#303236",
  },
  heroSubmittedRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  heroSubmittedText: {
    color: "#B5B8BE",
    fontSize: 13,
    fontWeight: "500",
  },
  // ─── TransUnion Values card tokens ───────────────────────────────
  tuCard: {
    backgroundColor: "#191A1C",
    borderWidth: 1,
    borderColor: "#303236",
    borderRadius: 16,
    padding: 20,
    gap: 20,
  },
  tuHeaderRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 16,
    flexWrap: "wrap",
  },
  tuHeaderBrand: {
    gap: 6,
    minWidth: 0,
    flexShrink: 1,
  },
  // The wordmark PNG is black-on-transparent; applying
  // `brightness(0) invert(1)` paints it pure white without a backing
  // tile. The `filter` property is web-only — RN typings reject it so
  // we cast — and it must live on this image element alone, never on a
  // parent that also contains dealer photos or coloured iconography.
  tuWordmark: {
    width: 150,
    height: 50,
    ...(Platform.OS === "web"
      ? { filter: "brightness(0) invert(1)" as any }
      : null),
  },
  tuSubtitle: {
    color: "#B5B8BE",
    fontSize: 14,
    fontWeight: "500",
  },
  tuRefreshBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#303236",
    backgroundColor: "#101112",
  },
  tuRefreshBtnText: {
    color: "#F5F5F5",
    fontSize: 14,
    fontWeight: "600",
  },
  tuValuesGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
  },
  tuValueBlock: {
    flex: 1,
    minWidth: 150,
    padding: 12,
    borderWidth: 1,
    borderColor: "#303236",
    borderRadius: 12,
    gap: 6,
  },
  tuValueLabel: {
    color: "#B5B8BE",
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 1.2,
  },
  tuValueAmount: {
    color: "#F5F5F5",
    fontSize: 26,
    lineHeight: 32,
    fontWeight: "700",
    fontVariant: ["tabular-nums"] as any,
  },
  tuMetaDivider: {
    height: 1,
    width: "100%",
    backgroundColor: "#303236",
  },
  tuMetaRow: {
    flexDirection: "row",
    alignItems: "flex-end",
    justifyContent: "space-between",
    gap: 12,
    flexWrap: "wrap",
  },
  tuMetaItem: {
    gap: 2,
    minWidth: 0,
  },
  tuMetaLabel: {
    color: "#B5B8BE",
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 1.2,
  },
  tuMetaValue: {
    color: "#F5F5F5",
    fontSize: 14,
    fontWeight: "600",
  },
  tuTimestamp: {
    color: "#B5B8BE",
    fontSize: 13,
    fontWeight: "500",
    marginTop: 10,
  },
  // ─── Unified TU card body ───────────────────────────────────────
  // Fixed-shape block that holds the four always-present rows (M&M
  // Code, New List Price, Trade Value, Retail Value). The layout is
  // intentionally identical across every discriminator state — only
  // the row values and the status note below change. Keeps the card
  // visually stable while the dealer scans / refreshes / corrects
  // input, instead of swapping between five divergent empty-state
  // panels.
  tuRowsBlock: {
    gap: 10,
    paddingTop: 2,
  },
  tuRow: {
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: "#1F2124",
    gap: 12,
  },
  tuRowLabel: {
    color: "#B5B8BE",
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0.72,
    textTransform: "uppercase",
    flexShrink: 0,
  },
  tuRowValue: {
    color: "#F5F5F5",
    fontSize: 20,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
    textAlign: "right",
    flexShrink: 1,
  },
});
