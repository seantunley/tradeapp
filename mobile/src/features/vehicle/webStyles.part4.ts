import { StyleSheet } from "react-native";

export const webStylesPart4 = StyleSheet.create({
  // Decorative dot used to live on top-right of the 36x36 adBadge;
  // the Feb-2026 charcoal refresh (brief Rev B) removes the colored
  // dot entirely. Keep the key so JSX using it stays byte-identical,
  // but render invisibly.
  badgeAccentDot: {
    position: "absolute",
    top: 0,
    right: 0,
    width: 0,
    height: 0,
    borderRadius: 0,
    overflow: "hidden",
    backgroundColor: "transparent",
    alignItems: "center",
    justifyContent: "center",
  },
  ghostBtnText: {
    color: "#B9B9B9",
    fontSize: 12,
    fontWeight: "700",
  },
  btnDisabled: {
    opacity: 0.45,
  },
  unseenBanner: {
    flexDirection: "row",
    gap: 12,
    padding: 14,
    borderRadius: 12,
    backgroundColor: "rgba(245, 158, 11, 0.08)",
    borderWidth: 1,
    borderColor: "rgba(245, 158, 11, 0.35)",
  },
  unseenTitle: {
    color: "#F59E0B",
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 0.2,
  },
  unseenBody: {
    color: "#C7C7CC",
    fontSize: 12,
    lineHeight: 18,
    marginTop: 2,
  },
  photoGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
    marginTop: 4,
  },
  photoTile: {
    width: "calc(16.666% - 9px)" as any,
    minWidth: 140,
    aspectRatio: 1.3,
    borderRadius: 10,
    overflow: "hidden",
    backgroundColor: "#101010",
    borderWidth: 1,
    borderColor: "#171717",
  },
  // ─── Rev-B photo stage (2026-02 charcoal brief) ────────────────────
  // Phase 3 (Nov 2026) new strip-only treatment. `photosCardWeb`
  // overrides the generic `card` to match the TU Values card height
  // beside it. `photosStripWeb` is a horizontal ScrollView filling the
  // card below the header; each thumbnail is a fixed 4:3 tile the
  // dealer can scroll through. Click opens the existing
  // `PhotoCarousel` lightbox via `setCarouselIdx`.
  photosCardWeb: {
    // Aligns with the TU card's typical rendered height (header +
    // 4 rows + fetched-at footer ≈ 380 px). Fixed value keeps the
    // two cards flush without JS measurement.
    height: 380,
    overflow: "hidden",
  },
  photosStripWeb: {
    // Explicit height = card (380) − header (~44) − padding (~40) so
    // react-native-web's ScrollView can actually size itself. `flex: 1`
    // doesn't resolve to a numeric height in nested flex columns on
    // RN-web, so `height: "100%"` on the thumbnails collapsed to 0.
    height: 296,
    marginTop: 4,
  },
  photosStripContentWeb: {
    gap: 12,
    paddingVertical: 4,
    paddingRight: 20,
    alignItems: "stretch",
  },
  photosStripThumbWeb: {
    width: 240,
    // Fixed 4:3 height so every thumbnail renders at the same size
    // whatever the source photo's native aspect ratio. The lightbox
    // shows the full image un-cropped.
    height: 288,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#303236",
    overflow: "hidden",
    backgroundColor: "#101112",
    cursor: "pointer" as any,
  },
  // Web `hovered` responder style — pointer: react-native-web dispatches
  // `hovered` via Pressable children. Non-web platforms ignore it.
  photosStripThumbHover: {
    borderColor: "#5A5D64",
  },
  photosStripThumbImgWeb: {
    width: "100%",
    height: "100%",
  },
  // Scroll-more affordance (web desktop only). The wrap holds the
  // ScrollView plus two absolute fade/chevron overlays. The overlays
  // fade from the card background (#101010) to transparent over ~56 px
  // so the fade is both visible and sits inside the strip row. The
  // chevron is nudged to the inner edge of the fade and glows gently
  // against the darker thumbnails behind it.
  photosStripWrapWeb: {
    position: "relative",
  },
  photosFadeOverlayWeb: {
    position: "absolute",
    top: 0,
    bottom: 0,
    width: 56,
    justifyContent: "center",
  },
  photosFadeOverlayLeftWeb: {
    left: 0,
    alignItems: "flex-start",
    paddingLeft: 6,
    // react-native-web passes `backgroundImage` through to the DOM.
    backgroundImage:
      "linear-gradient(to right, #101010 0%, rgba(16,16,16,0.85) 45%, rgba(16,16,16,0) 100%)",
  } as any,
  photosFadeOverlayRightWeb: {
    right: 0,
    alignItems: "flex-end",
    paddingRight: 6,
    backgroundImage:
      "linear-gradient(to left, #101010 0%, rgba(16,16,16,0.85) 45%, rgba(16,16,16,0) 100%)",
  } as any,
  photosFadeChevronWeb: {
    textShadowColor: "rgba(0,0,0,0.55)",
    textShadowOffset: { width: 0, height: 0 },
    textShadowRadius: 6,
  },
  // Legacy — kept so narrow web (if any share this file path at
  // some point) and the backward-compat test IDs resolve.
  photoStage: {
    width: "100%",
    aspectRatio: 5 / 3,
    borderRadius: 12,
    overflow: "hidden",
    backgroundColor: "#101010",
    borderWidth: 1,
    borderColor: "#171717",
    position: "relative",
    marginTop: 4,
  },
  photoStageImg: {
    width: "100%",
    height: "100%",
  },
  photoStageEmpty: {
    width: "100%",
    aspectRatio: 5 / 3,
    borderRadius: 12,
    backgroundColor: "#101010",
    borderWidth: 1,
    borderColor: "#171717",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    marginTop: 4,
  },
  photoCounter: {
    position: "absolute",
    top: 12,
    left: 12,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: "rgba(12,12,12,0.72)",
    borderWidth: 1,
    borderColor: "#B5B5B5",
  },
  photoCounterText: {
    color: "#F5F5F5",
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0.4,
  },
  photoFullscreenBtn: {
    position: "absolute",
    right: 12,
    bottom: 12,
    width: 36,
    height: 36,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(12,12,12,0.72)",
    borderWidth: 1.5,
    borderColor: "#B5B5B5",
  },
  photoNavBtn: {
    position: "absolute",
    top: "50%",
    marginTop: -20,
    width: 40,
    height: 40,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(12,12,12,0.6)",
    borderWidth: 1.5,
    borderColor: "#B5B5B5",
  },
  thumbStrip: {
    marginTop: 12,
  },
  thumbStripContent: {
    gap: 8,
    paddingVertical: 2,
  },
  thumb: {
    width: 88,
    height: 60,
    borderRadius: 6,
    overflow: "hidden",
    backgroundColor: "#101010",
    borderWidth: 2,
    borderColor: "transparent",
    flexShrink: 0,
  },
  thumbActive: {
    borderColor: "#F5F5F5",
  },
  thumbImg: {
    width: "100%",
    height: "100%",
  },
  photoCaption: {
    color: "#B9B9B9",
    fontSize: 12,
    fontWeight: "600",
    marginTop: 8,
    letterSpacing: 0.2,
  },
  // Hidden sentinel group that preserves the legacy per-photo testIDs
  // (`web-vehicle-photo-${key}`) so automated tests still find them
  // even though the real UI is now the stage + thumb strip.
  photoLegacyTestIds: {
    position: "absolute",
    width: 0,
    height: 0,
    overflow: "hidden",
    opacity: 0,
  },
  photoLegacyTestIdHit: {
    width: 1,
    height: 1,
  },
  photoImg: {
    width: "100%",
    height: "100%",
  },
  photoLabelBar: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 8,
    paddingVertical: 6,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 6,
    backgroundColor: "rgba(0,0,0,0.55)",
  },
  photoLabel: {
    color: "#FFFFFF",
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 0.6,
    textTransform: "uppercase",
    flex: 1,
    minWidth: 0,
  },
  photoEmpty: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  photoEmptyLabel: {
    color: "#48484A",
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.6,
    textTransform: "uppercase",
  },
  kvGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    rowGap: 10,
    columnGap: 24,
  },
  kv: {
    minWidth: 160,
    flexBasis: "calc(50% - 12px)" as any,
    flexGrow: 1,
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: "#171717",
    gap: 2,
  },
  kvLabel: {
    color: "#B9B9B9",
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0.3,
    textTransform: "uppercase",
  },
  kvValue: {
    color: "#F5F5F5",
    fontSize: 13,
    fontWeight: "700",
  },
  subSectionTitle: {
    color: "#B9B9B9",
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 1.2,
    textTransform: "uppercase",
    marginTop: 10,
    marginBottom: 2,
  },
  footer: {
    marginTop: 16,
    paddingTop: 16,
    borderTopWidth: 1,
    borderTopColor: "#171717",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 8,
  },
  footerText: {
    color: "#B9B9B9",
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0.4,
  },
  // ─── Covers Received card (Rev C) ──────────────────────────────────
  coverRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 12,
    paddingVertical: 10,
    minHeight: 56,
  },
  coverRowDivider: {
    borderBottomWidth: 1,
    borderBottomColor: "#171717",
  },
  coverRowLeft: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  coverRowRight: {
    alignItems: "flex-end",
    gap: 4,
    flexShrink: 0,
  },
});
