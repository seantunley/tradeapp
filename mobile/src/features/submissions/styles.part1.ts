import { StyleSheet } from "react-native";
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
  // Deal-outcome filter chip row — sits directly below the greeting/new
  // header. Chips are subtle by default; the active one lights up in
  // the outcome's tint (amber for Pending, emerald for Done Deal, red
  // for No deal). Count badges make the split obvious at a glance.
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
