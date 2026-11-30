import { StyleSheet, Platform } from "react-native";
import { spacing, radius, fonts } from "@/src/theme";
import { type Palette } from "@/src/theme/ThemeContext";

export const makeStylesPart1 = (colors: Palette, isWide: boolean) => StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    backgroundColor: colors.paper,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  headerTitle: { color: colors.text, fontSize: 24, fontWeight: "800", letterSpacing: 0.3 },
  brandTag: { color: colors.textSecondary, fontSize: 12, marginTop: 4, letterSpacing: 0.4 },
  scroll: { padding: 0 },
  banner: {
    // Outer positioning wrapper. On desktop we constrain the width and
    // centre the banner, but crucially we DO NOT clip overflow here so
    // that the avatar (position:absolute, bottom:-50) can hang below.
    // The rounded/clipped cover image lives inside `coverClip`. Width
    // is capped at 720 so the banner + avatar + identity block all
    // share the same visual column and the page doesn't push the
    // profile below the fold on desktop.
    ...(isWide
      ? {
          maxWidth: 720,
          width: "100%",
          alignSelf: "center",
          marginTop: spacing.md,
        }
      : {}),
    marginBottom: 60,
    position: "relative",
  },
  coverClip: {
    // Inner container that actually holds the cover image (or placeholder)
    // and clips it to a rounded rectangle on desktop / full-bleed banner
    // on mobile. We anchor on aspectRatio 16/9 (rather than fixed
    // heights) so the SAME uploaded photo crops identically across
    // phones, tablets, and desktop web — no more "top of the dealership
    // cut off on web". On desktop we cap the width so the banner
    // doesn't hog the whole viewport and push the profile below the
    // fold; the aspect ratio is preserved so nothing gets cropped.
    width: "100%",
    aspectRatio: 16 / 9,
    backgroundColor: colors.card,
    overflow: "hidden",
    ...(isWide
      ? {
          maxWidth: 720,
          alignSelf: "center",
          borderRadius: radius.lg,
          borderWidth: 1,
          borderColor: colors.border,
        }
      : {
          borderBottomWidth: 1,
          borderBottomColor: colors.border,
        }),
  },
  coverImg: {
    width: "100%",
    height: "100%",
  },
  coverPlaceholder: { flex: 1, alignItems: "center", justifyContent: "center", gap: 6 },
  placeholderText: { color: colors.textDisabled, fontSize: 10, fontWeight: "800", letterSpacing: 2 },
  avatarWrap: {
    position: "absolute",
    bottom: -50,
    left: isWide ? spacing.lg * 2 : spacing.lg,
    padding: 4,
    backgroundColor: colors.bg,
    borderRadius: 60,
    // Elevate above the cover clip so we don't get clipped by any parent
    // stacking context. On web this also helps ensure the avatar renders
    // above the banner border/shadow.
    zIndex: 2,
    ...(Platform.OS === "web" ? { boxShadow: "0 2px 8px rgba(0,0,0,0.15)" } as any : { elevation: 4 }),
  },
  avatarImg: {
    width: 100,
    height: 100,
    borderRadius: 50,
    borderWidth: 2,
    borderColor: colors.borderLight,
  },
  avatar: {
    width: 100,
    height: 100,
    borderRadius: 50,
    backgroundColor: colors.card,
    borderWidth: 2,
    borderColor: colors.borderLight,
    alignItems: "center",
    justifyContent: "center",
  },
  identity: {
    paddingHorizontal: spacing.lg,
    marginBottom: spacing.lg,
    marginTop: spacing.sm,
    ...(isWide
      ? { maxWidth: 720, width: "100%", alignSelf: "center", paddingHorizontal: spacing.lg * 2 }
      : {}),
  },
  name: { color: colors.text, fontSize: 24, fontWeight: "800", fontFamily: fonts.heading, letterSpacing: 0.3 },
  jobTitle: { color: colors.textSecondary, fontSize: 13, marginTop: 2, letterSpacing: 0.2, fontStyle: "italic" },
  email: { color: colors.textSecondary, fontSize: 15, marginTop: 4, letterSpacing: 0.1 },
  jobEditRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  jobInput: {
    flex: 1,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    color: colors.text,
    backgroundColor: colors.paper,
  },
  jobBtn: {
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.paper,
  },
  jobBtnPrimary: { backgroundColor: colors.text, borderColor: colors.text },
  jobBtnPrimaryText: { color: colors.onPrimary, fontWeight: "700" },
  jobBtnText: { color: colors.text, fontWeight: "600" },
  roleBadge: {
    marginTop: spacing.sm,
    alignSelf: "flex-start",
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.borderLight,
    backgroundColor: colors.card,
  },
  roleText: { color: colors.text, fontSize: 12, fontWeight: "700", letterSpacing: 0.5 },
  section: {
    marginHorizontal: spacing.lg,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: spacing.md,
    marginBottom: spacing.md,
    ...(isWide
      ? { maxWidth: 720, width: "100%", alignSelf: "center", marginHorizontal: "auto" }
      : {}),
  },
  sectionTitle: {
    color: colors.text,
    fontSize: 15,
    fontWeight: "700",
    letterSpacing: 0.3,
    marginBottom: spacing.sm,
  },
  row: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingVertical: 8,
    gap: spacing.md,
  },
  rowLabel: { color: colors.textSecondary, fontSize: 13 },
  rowValue: { color: colors.text, fontSize: 14, flex: 1, textAlign: "right" },
  rowValueGroup: {
    flex: 1,
    flexDirection: "row",
    justifyContent: "flex-end",
    alignItems: "center",
    gap: spacing.sm,
  },
  hintBox: {
    marginHorizontal: spacing.lg,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    padding: spacing.md,
    borderWidth: 1,
    borderColor: colors.border,
    borderStyle: "dashed",
    borderRadius: radius.md,
    backgroundColor: colors.card,
    marginBottom: spacing.md,
    ...(isWide ? { maxWidth: 720, width: "100%", alignSelf: "center" } : {}),
  },
  hintText: { color: colors.textSecondary, fontSize: 12, flex: 1, lineHeight: 17 },
  // Company Invoice Details section
  invoiceHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: spacing.xs,
  },
  invoiceEditBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.border,
  },
  invoiceEditBtnText: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: "600",
  },
  invoicePreviewCard: {
    marginTop: spacing.md,
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    // Palette uses `card`, not `surface` — the previous key resolved to
    // undefined which RN Web rendered as transparent.
    backgroundColor: colors.card,
    gap: 4,
  },
  invoicePreviewCompany: {
    color: colors.text,
    fontSize: 15,
    fontWeight: "700",
  },
  invoicePreviewMeta: {
    color: colors.textSecondary,
    fontSize: 12,
    lineHeight: 16,
  },
  invoicePreviewEmpty: {
    color: colors.textSecondary,
    fontSize: 12,
    fontStyle: "italic",
    lineHeight: 16,
  },
  downloadInvoiceBtn: {
    marginTop: spacing.md,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderRadius: radius.md,
    backgroundColor: colors.primary,
  },
  downloadInvoiceBtnText: {
    color: colors.onPrimary,
    fontWeight: "700",
    fontSize: 14,
  },
  // Invoice-editor modal
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.55)",
    justifyContent: "flex-end",
  },
  modalSheet: {
    // The palette exposes `card` / `paper` / `cardElev` — NOT `surface`
    // or `background`. Using undefined values on RN Web renders as
    // transparent, which is what made the sheet see-through. `paper`
    // is our darkest "solid canvas" hue and the correct choice for a
    // full-height modal card.
    backgroundColor: colors.paper,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderTopWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.lg,
    paddingBottom: Platform.OS === "ios" ? 24 : 12,
    maxHeight: "88%",
    ...Platform.select({
      ios: {
        shadowColor: "#000",
        shadowOpacity: 0.25,
        shadowRadius: 16,
        shadowOffset: { width: 0, height: -4 },
      },
      android: { elevation: 24 },
      default: { boxShadow: "0 -6px 24px rgba(0,0,0,0.35)" as any },
    }),
  },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: spacing.sm,
  },
  modalTitle: { color: colors.text, fontSize: 18, fontWeight: "700" },
  modalClose: {
    padding: 6,
    borderRadius: 999,
  },
  modalHelper: {
    color: colors.textSecondary,
    fontSize: 12,
    lineHeight: 17,
    marginBottom: spacing.md,
  },
  modalGroupTitle: {
    color: colors.text,
    fontSize: 13,
    fontWeight: "700",
    marginTop: spacing.md,
    marginBottom: spacing.xs,
    textTransform: "uppercase",
    letterSpacing: 0.5,
  },
  modalInput: {
    borderWidth: 1,
    borderColor: colors.border,
    // `inputBg` is the palette's dedicated input surface — clearly
    // distinct from `paper` (the sheet) so each field visibly stands
    // out. Fixes the see-through look on both dark and light themes.
    backgroundColor: colors.inputBg,
    borderRadius: radius.sm,
    paddingHorizontal: 12,
    paddingVertical: Platform.OS === "ios" ? 12 : 8,
    color: colors.text,
    fontSize: 14,
    marginBottom: spacing.xs,
  },
  modalPrimaryBtn: {
    marginTop: spacing.lg,
    paddingVertical: 14,
    borderRadius: radius.md,
    backgroundColor: colors.primary,
    alignItems: "center",
    justifyContent: "center",
  },
  modalPrimaryBtnText: {
    color: colors.onPrimary,
    fontWeight: "700",
    fontSize: 15,
  },
  // Referral / share card
  referralCodeRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    marginTop: spacing.md,
    paddingTop: spacing.md,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  referredByRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    marginTop: spacing.md,
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.paper,
  },
  referredByLabel: {
    color: colors.textSecondary,
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 0.8,
  },
  referredByName: {
    color: colors.text,
    fontSize: 14,
    fontWeight: "800",
    marginTop: 2,
  },
  referredByCode: {
    color: colors.textSecondary,
    fontSize: 11,
    marginTop: 2,
    fontFamily: fonts.mono,
    letterSpacing: 1,
  },
});
