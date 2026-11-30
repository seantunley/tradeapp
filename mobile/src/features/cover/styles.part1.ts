import { StyleSheet, Platform } from "react-native";
import { spacing, radius, fonts } from "@/src/theme";

export const stylesPart1 = StyleSheet.create({
  heading: {
    fontSize: 20,
    fontWeight: "700",
    marginBottom: spacing.md,
  },
  subheading: { fontSize: 12, lineHeight: 17, marginBottom: spacing.md },
  // "How Give Cover works" explainer callout — sits below the tabs
  // to keep the primary control (Available / Given switch) at the top
  // while still surfacing the fee + rules to first-time users.
  explainerCard: {
    borderWidth: 1,
    borderRadius: radius.md,
    padding: spacing.md,
    marginBottom: spacing.md,
    gap: 6,
  },
  explainerHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginBottom: 4,
  },
  explainerIcon: {
    width: 32, height: 32, borderRadius: 16,
    alignItems: "center", justifyContent: "center",
    borderWidth: 1,
  },
  explainerTitle: {
    fontSize: 14,
    fontWeight: "800",
    letterSpacing: 0.2,
  },
  explainerBulletRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    paddingLeft: 2,
  },
  explainerBullet: {
    fontSize: 12,
    lineHeight: 17,
    flex: 1,
  },
  tabRow: {
    flexDirection: "row",
    gap: spacing.sm,
    marginBottom: spacing.md,
    alignItems: "center",
    // ScrollView's inner content sizes to its children — with no
    // flex:1 on the buttons each pill widens to fit its text on a
    // single line ("Cover given · 12" no longer wraps).
  },
  tabBtn: {
    flexShrink: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  tabBtnText: {
    fontSize: 12,
    fontWeight: "800",
    letterSpacing: 0.2,
    // Explicit single line so long counts ("Cover given · 27") never
    // wrap onto two lines even in narrow containers.
    flexShrink: 0,
    whiteSpace: "nowrap" as any,
  },
  card: {
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1,
    borderRadius: radius.md,
    padding: spacing.sm,
    marginBottom: spacing.sm,
    gap: spacing.sm,
  },
  thumb: {
    width: 96,
    height: 72,
    borderRadius: 10,
    backgroundColor: "#000",
  },
  thumbEmpty: { alignItems: "center", justifyContent: "center" },
  cardBody: { flex: 1, minWidth: 0 },
  cardTopRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 2,
    gap: spacing.sm,
  },
  ref: {
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.8,
    fontFamily: fonts.mono,
  },
  name: { fontSize: 15, fontWeight: "800" },
  deriv: { fontSize: 12, marginTop: 1 },
  meta: { fontSize: 11, marginTop: 4 },
  updatedAt: { fontSize: 10, marginTop: 6, fontStyle: "italic" },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  pillText: { fontSize: 11, fontWeight: "800" },
  blockedWrap: {
    flex: 1, alignItems: "center", justifyContent: "center",
    padding: spacing.xl, gap: spacing.sm,
  },
  blockedTitle: { fontSize: 17, fontWeight: "800" },
  blockedSub: { fontSize: 13, textAlign: "center" },
  emptyBox: {
    borderWidth: 1, borderRadius: radius.md, padding: spacing.xl,
    alignItems: "center", gap: spacing.sm,
  },
  emptyTitle: { fontSize: 14, fontWeight: "800", marginTop: 4 },
  // Swipe-to-decline action rendered on the RIGHT of the row when the
  // pricing agent drags leftwards.
  declineActionWrap: {
    justifyContent: "center",
    alignItems: "flex-end",
    marginBottom: spacing.sm,
  },
  restoreActionWrap: {
    justifyContent: "center",
    alignItems: "flex-start",
    marginBottom: spacing.sm,
  },
  // Small "×" icon button rendered on the RIGHT of each Available card
  // on WEB only (native uses the swipe gesture instead). Sits inside
  // the row's flexbox, right of the body text and just before the
  // chevron. Tap → decline. Border is a light danger tint so it looks
  // secondary next to the primary "Cover this" pill.
  webDeclineBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    marginRight: 4,
    ...(Platform.OS === "web" ? ({ cursor: "pointer" as any } as any) : {}),
  },
  // ---------- WeBuyCars-style grid (web only) ----------
  gridContainer: {
    flexDirection: "row",
    flexWrap: "wrap" as const,
    marginHorizontal: -8, // negative margin cancels the per-col padding
  },
  gridCol: {
    paddingHorizontal: 8,
    paddingBottom: 16,
  },
  gridCard: {
    borderRadius: radius.lg,
    borderWidth: 1,
    overflow: "hidden",
    // Full-height so cards in the same row line up regardless of
    // per-card content length (derivative, footnote, etc.).
    height: "100%",
    display: "flex" as any,
    flexDirection: "column",
    ...(Platform.OS === "web" ? ({
      transitionProperty: "transform, box-shadow, border-color" as any,
      transitionDuration: "180ms" as any,
    } as any) : {}),
  },
  gridImgWrap: {
    width: "100%",
    aspectRatio: 4 / 3,
    position: "relative" as any,
    ...(Platform.OS === "web" ? ({ cursor: "pointer" as any } as any) : {}),
  },
  gridImg: {
    width: "100%",
    height: "100%",
  },
  gridImgEmpty: {
    alignItems: "center",
    justifyContent: "center",
  },
  gridRefBadge: {
    position: "absolute" as any,
    top: 10,
    left: 10,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    backgroundColor: "rgba(0,0,0,0.55)",
  },
  gridRefBadgeText: {
    color: "#fff",
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.5,
  },
  gridStatusBadge: {
    position: "absolute" as any,
    top: 10,
    right: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
  },
  gridStatusBadgeText: {
    color: "#fff",
    fontSize: 11,
    fontWeight: "800",
  },
  gridBody: {
    padding: 12,
    gap: 4,
    flex: 1,
  },
  gridTitle: {
    fontSize: 16,
    fontWeight: "800",
    letterSpacing: -0.2,
  },
  gridDeriv: {
    fontSize: 13,
    fontWeight: "600",
  },
  gridMetaRow: {
    flexDirection: "row",
    flexWrap: "wrap" as const,
    gap: 6,
    marginTop: 6,
  },
  gridMetaChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: "rgba(255,255,255,0.05)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.10)",
  },
  gridMetaChipText: {
    fontSize: 11,
    fontWeight: "700",
  },
  gridFootnote: {
    fontSize: 11,
    fontStyle: "italic",
    marginTop: 6,
  },
  // -- "Your cover" price chip for cards on the Cover-given tab --
  // Shown INSIDE the card body (below the meta chips) so the agent
  // sees the price they placed at a glance without needing to open
  // the vehicle detail. A small footnote below reminds them the
  // whole card is tappable for changes.
  gridCoveredBlock: {
    marginTop: 8,
    gap: 4,
  },
  gridCoveredChip: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "baseline",
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 8,
    borderWidth: 1,
  },
  gridCoveredChipLabel: {
    fontSize: 10,
    fontWeight: "900",
    letterSpacing: 0.8,
    textTransform: "uppercase",
  },
  gridCoveredChipValue: {
    fontSize: 16,
    fontWeight: "900",
    letterSpacing: -0.2,
  },
  gridActionRow: {
    flexDirection: "row",
    gap: 8,
    padding: 12,
    paddingTop: 0,
  },
  gridBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: radius.sm,
    ...(Platform.OS === "web" ? ({ cursor: "pointer" as any } as any) : {}),
  },
  gridBtnFull: {
    flex: 1,
  },
  gridBtnPrimary: {
    flex: 1,
  },
  gridBtnGhost: {
    flex: 1,
    borderWidth: 1.5,
    backgroundColor: "transparent",
  },
  gridBtnText: {
    // Neutral mid-grey — readable on both dark and light page bgs when
    // used inside a transparent/ghost ‘Restore' button. Explicit overrides
    // (`colors.onPrimary`, `colors.danger`) at the call-site handle the
    // Place-Cover and Decline variants.
    color: "#9CA3AF",
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 0.2,
  },
  declineAction: {
    width: 100,
    height: "100%",
    borderRadius: radius.md,
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    // Match the row's bottom margin so the action height lines up with
    // the neighbouring card exactly.
  },
  declineActionText: {
    color: "#fff",
    fontSize: 12,
    fontWeight: "800",
    letterSpacing: 0.5,
  },
  // Bottom-anchored Undo snackbar (shown for 5s after each decline).
  snackbarWrap: {
    position: "absolute",
    left: 0,
    right: 0,
    alignItems: "center",
    ...(Platform.OS === "web" ? ({ pointerEvents: "box-none" as any } as any) : {}),
  },
  snackbar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 999,
    minWidth: 260,
    maxWidth: 460,
    shadowColor: "#000",
    shadowOpacity: 0.25,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
  snackbarText: {
    flex: 1,
    fontSize: 12,
    fontWeight: "700",
  },
  snackbarBtn: {
    paddingHorizontal: 4,
    paddingVertical: 2,
  },
});
