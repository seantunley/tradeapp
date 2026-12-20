import { StyleSheet, Platform } from "react-native";
import { spacing, radius, fonts } from "@/src/theme";
import { type Palette } from "@/src/theme/ThemeContext";

export const makeStylesPart1 = (colors: Palette) => StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  brandStrip: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    paddingBottom: 4,
    backgroundColor: colors.bg,
    alignItems: "flex-start",
  },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    backgroundColor: colors.paper,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  greeting: { color: colors.text, fontSize: 24, fontWeight: "800", fontFamily: fonts.heading, letterSpacing: 0.3 },
  subGreeting: { color: colors.textSecondary, fontSize: 14, marginTop: 4, letterSpacing: 0.1 },
  newBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: colors.primary,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: radius.sm,
  },
  newBtnText: { color: colors.onPrimary, fontWeight: "800", letterSpacing: 0.5 },
  // Deal-outcome filter chip row — sits directly below the greeting/new
  // header. Chips are subtle by default; the active one lights up in
  // the outcome's tint (amber for Pending, emerald for Done Deal, red
  // for No Deal). Count badges make the split obvious at a glance.
  // Deal filter tiles (Feb 2027 Change 12).
  // Three equal-width tiles aligned to the header's lg horizontal
  // padding so the row doesn't bleed closer to the screen edge than
  // the title above it. Each tile carries its intrinsic accent
  // colour PERSISTENTLY (not only when selected) — border + label +
  // count stay opaque for contrast. Only borders are muted
  // when unselected. The old dot indicator was removed to cut
  // visual noise; the tile itself IS the colour chip.
  dealFilterRow: {
    flexDirection: "row",
    alignItems: "stretch",
    gap: 10,
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.sm,
  },
  filterTile: {
    flex: 1,
    minHeight: 60,
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 10,
    borderRadius: 14,
    backgroundColor: colors.card,
  },
  filterTileLabel: {
    fontSize: 12,
    fontWeight: "900",
    letterSpacing: 0.5,
    textTransform: "uppercase",
    textAlign: "center",
  },
  filterTileCount: {
    minWidth: 28,
    paddingHorizontal: 8,
    paddingVertical: 1,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 2,
  },
  filterTileCountTxt: {
    fontSize: 13,
    fontWeight: "900",
    letterSpacing: 0.3,
  },
  // Legacy pill chip (kept for backwards references if anything else
  // in the file still points at it; the live screen uses filterTile).
  dealChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderWidth: 1,
    borderRadius: 999,
    backgroundColor: colors.card,
  },
  dealChipDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  dealChipLabel: {
    fontSize: 12,
    fontWeight: "800",
    letterSpacing: 0.2,
  },
  dealChipCount: {
    minWidth: 20,
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
  },
  dealChipCountTxt: {
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.2,
  },
  silosRow: {
    flexDirection: "row",
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.md,
    paddingBottom: spacing.sm,
    backgroundColor: colors.bg,
  },
  silo: {
    minHeight: 44,
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
  },
  siloActive: {
    borderColor: colors.neon,
    backgroundColor: colors.neon + "12",
  },
  siloLabel: { color: colors.textSecondary, fontSize: 13, fontWeight: "700", letterSpacing: 0.3 },
  siloLabelActive: { color: colors.text },
  siloBadge: {
    minWidth: 24,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: radius.pill,
    backgroundColor: colors.border,
    alignItems: "center",
  },
  siloBadgeActive: { backgroundColor: colors.neon },
  siloBadgeText: { color: colors.text, fontSize: 11, fontWeight: "800" },
  siloBadgeTextActive: { color: colors.onPrimary },
  // Feb 2027 Change 12 — align filter row + list to the same lg
  // horizontal padding the header uses so the three affordances read
  // as a single column of content down the screen.
  list: { paddingHorizontal: spacing.lg, paddingTop: spacing.md, paddingBottom: spacing.xl },
  // --- Change 20d (web desktop table) ------------------------------
  // Dense sortable table layout gated at Platform === "web" &&
  // width >= 1024. All colours/radii pull from the same palette the
  // other web redesigns use so no new tokens are introduced.
  webTableScroll: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.xl,
  },
  webTableWrap: {
    backgroundColor: "#0F0F10",
    borderWidth: 1,
    borderColor: "#2C2C2E",
    borderRadius: 14,
    overflow: "hidden",
  },
  webTableHeadRow: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#1C1C1E",
    paddingVertical: 10,
    paddingHorizontal: 14,
    gap: 12,
    borderBottomWidth: 1,
    borderBottomColor: "#2C2C2E",
  },
  webTableHeadCell: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    minHeight: 20,
  },
  webTableHeadTxt: {
    color: colors.textSecondary,
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.9,
    textTransform: "uppercase",
  },
  webTableRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 10,
    paddingHorizontal: 14,
    gap: 12,
    borderBottomWidth: 1,
    borderBottomColor: "#2C2C2E",
    ...(Platform.OS === "web" ? ({ cursor: "pointer" as any } as any) : {}),
  },
  webTableCell: {
    justifyContent: "center",
    minHeight: 44,
  },
  webTableThumbCol: {
    width: 56,
    alignItems: "center",
    justifyContent: "center",
  },
  webTableThumb: {
    width: 48,
    height: 36,
    borderRadius: 6,
    backgroundColor: "#1C1C1E",
  },
  webTableThumbEmpty: {
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: "#2C2C2E",
  },
  webTableTitle: {
    color: colors.text,
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 0.1,
  },
  webTableSubtitle: {
    color: colors.textSecondary,
    fontSize: 11,
    fontWeight: "600",
    marginTop: 2,
  },
  // Dedicated M&M catalogue code line on web-desktop table rows.
  // Appears on its own line between the derivative subtitle and the
  // reference text. Mono/tabular so codes line up vertically across
  // rows; muted so it reads as a secondary identifier.
  webTableMmLine: {
    color: colors.textSecondary,
    fontSize: 11,
    fontWeight: "600",
    marginTop: 2,
    fontVariant: ["tabular-nums"],
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
  },
  webTableValue: {
    color: colors.text,
    fontSize: 13,
    fontWeight: "600",
  },
  webTableValueBold: {
    color: colors.text,
    fontSize: 13,
    fontWeight: "800",
  },
  webTableValueMuted: {
    color: colors.textDisabled,
    fontSize: 13,
    fontWeight: "600",
  },
  webTableStatusChip: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    borderWidth: 1,
  },
  webTableStatusDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  webTableStatusTxt: {
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.2,
  },
  webTableCaretCol: {
    width: 24,
    alignItems: "flex-end",
    justifyContent: "center",
  },
  // --- Change 20a: horizontal row card (web ≥1200 only) --------------
  // Native and narrow web continue to render the vertical hero card
  // defined further down (styles.card + styles.heroImgWrap + …). These
  // styles are only referenced from the `isWideWebList` branch in
  // renderItem so they're inert on native.
  rowCard: {
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
    marginBottom: spacing.md,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
  },
  rowThumbWrap: { width: 160, height: 120, borderRadius: radius.md, overflow: "hidden", flexShrink: 0 },
  rowThumb: { width: "100%", height: "100%", backgroundColor: colors.paper },
  rowThumbEmpty: { alignItems: "center", justifyContent: "center" },
  rowInfo: { flex: 1, minWidth: 0, paddingVertical: 2 },
  rowTitle: { fontSize: 18, fontWeight: "700", color: colors.text },
  rowSubtitle: { fontSize: 14, color: colors.textSecondary, marginTop: 2 },
  // Dedicated M&M catalogue code line in native/narrow-web card rows.
  // Rendered immediately below the derivative subtitle so dealers can
  // scan the code without opening the vehicle detail. Hidden entirely
  // when no code resolves — the row collapses, no empty gap.
  rowMmLine: {
    fontSize: 12,
    color: colors.textSecondary,
    marginTop: 2,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
    fontFamily: Platform.select({
      ios: "Menlo",
      android: "monospace",
      default: "ui-monospace, SFMono-Regular, Menlo, monospace",
    }),
  },
  rowSubmitterLine: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 6 },
  rowSubmitterTxt: { fontSize: 12, color: colors.textSecondary, flex: 1 },
  rowMeta: { flexShrink: 0, alignItems: "flex-start", gap: 4, minWidth: 150 },
  rowMetaChip: { flexDirection: "row", alignItems: "center", gap: 4 },
  rowMetaTxt: { fontSize: 13, color: colors.textSecondary },
  rowRef: { fontSize: 11, fontWeight: "700", color: colors.textSecondary, letterSpacing: 0.6, marginTop: 4 },
  rowOffer: {
    flexShrink: 0,
    minWidth: 140,
    alignItems: "flex-end",
    paddingLeft: spacing.md,
    borderLeftWidth: 1,
    borderLeftColor: colors.border,
  },
  rowOfferLabel: { fontSize: 10, fontWeight: "700", color: colors.textSecondary, letterSpacing: 0.8 },
  rowOfferAmount: { fontSize: 20, fontWeight: "800", color: colors.success, marginTop: 4 },
  rowOfferAmountMuted: { fontSize: 14, color: colors.textDisabled, fontStyle: "italic", marginTop: 4 },
  card: {
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
    marginBottom: spacing.md,
    overflow: "hidden",
  },
  // Feb 2027 hero-first layout. Full-bleed photo at the top (16:9ish)
  // with the TA-ref tucked into a subtle top-right pill overlay so it
  // stays discoverable without stealing attention from the car.
  heroImgWrap: {
    width: "100%",
    aspectRatio: 16 / 9,
    backgroundColor: colors.paper,
    position: "relative",
  },
  heroImg: {
    width: "100%",
    height: "100%",
  },
  heroImgEmpty: {
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.bg,
  },
});
