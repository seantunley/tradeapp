import { StyleSheet, Platform } from "react-native";
import { spacing, radius, fonts } from "@/src/theme";
import { type Palette } from "@/src/theme/ThemeContext";
import { PAGE_MAX_WIDTH } from "@/src/features/home/content";

export const makeStylesPart1 = (colors: Palette, isWide: boolean, windowWidth: number = 0) => {
  return StyleSheet.create({
    safe: { flex: 1, backgroundColor: colors.bg },
    scroll: {
      paddingHorizontal: isWide ? spacing.xl : spacing.md,
      paddingTop: isWide ? spacing.xl : spacing.sm,
      alignItems: "center", // centres pageMax on wide screens
    },
    // On wide screens everything sits inside a centred column with a max
    // width — otherwise the mobile design stretches full-bleed and looks
    // like a phone dumped in the middle of a desktop.
    pageMax: {
      width: "100%",
      maxWidth: PAGE_MAX_WIDTH,
      gap: isWide ? spacing.xl : spacing.md,
    },
    // Welcome header ------------------------------------------------------
    welcomeRow: {
      flexDirection: "row",
      alignItems: "flex-end",
      gap: spacing.md,
    },
    welcomeEyebrow: {
      color: colors.textSecondary,
      fontSize: 11,
      letterSpacing: 2.2,
      fontWeight: "700",
      marginBottom: 4,
    },
    welcomeTitle: {
      fontFamily: fonts.heading,
      color: colors.text,
      fontSize: isWide ? 32 : 24,
      letterSpacing: -0.5,
    },
    welcomeSub: {
      color: colors.textSecondary,
      fontSize: isWide ? 15 : 13,
      lineHeight: 22,
      marginTop: 4,
      maxWidth: 560,
    },
    // Hero video ----------------------------------------------------------
    // On wide screens the hero panel becomes a two-column row that
    // docks the Advertising flip-tile to the right of the TradeAPP
    // brand banner. The TradeAPP panel shrinks to ~62% width so both
    // banners feel balanced (the ad panel needs a workable minimum
    // width to render its full-bleed brand images legibly).
    heroRow: {
      flexDirection: "row",
      gap: spacing.md,
      alignItems: "stretch",
    },
    heroWrap: {
      width: "100%",
      aspectRatio: 16 / 9,
      maxHeight: isWide ? 360 : undefined,
      borderRadius: radius.lg,
      overflow: "hidden",
      // Solid black so the "contain"-fit logo image on web blends with
      // the artwork's own black background instead of showing a paper
      // stripe on either side.
      backgroundColor: "#000",
      ...Platform.select({
        ios: { shadowColor: "#000", shadowOpacity: 0.18, shadowRadius: 12, shadowOffset: { width: 0, height: 6 } },
        android: { elevation: 3 },
      }),
    },
    heroWrapWithAd: {
      // 62% width leaves enough room for the ad tile (~35% + gap) and
      // preserves the 16:9 aspect ratio so nothing gets stretched.
      flex: 0.62,
      width: undefined as any,
      aspectRatio: undefined as any,
      maxHeight: undefined,
    },
    heroAdCol: {
      // Companion ad column — matches the shrunk hero's height via
      // stretch alignment so the two panels are exactly the same
      // vertical size regardless of content aspect.
      flex: 0.38,
      minHeight: 200,
      // Cap the maximum height so the ad panel never dwarfs the
      // TradeAPP banner on ultra-wide screens.
      maxHeight: 360,
      borderRadius: radius.lg,
      overflow: "hidden",
    },
    // Applied to the promoted ad FlipTile's outer Pressable — strips
    // the default `TILE_HEIGHT` fixed height and lets it fill the
    // parent column, so the banner sits at exactly the same height
    // as the neighbouring TradeAPP panel.
    heroAdOuter: {
      height: "100%",
      width: "100%",
      flex: 1,
    },
    hero: { width: "100%", height: "100%" },
    heroPoster: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, width: "100%", height: "100%" },
    // Base wordmark layer — sits BEHIND the video, always visible so
    // the hero panel is never a blank rectangle (browser autoplay may
    // block the video). Once the intro finishes we hide the video and
    // this crisp text-based wordmark stays. Feb 2027. Rendered as
    // pure text via <TradeAppWordmark> — no PNG artefacts, no glare,
    // no baked-in dark background.
    heroLogoBase: {
      position: "absolute",
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      alignItems: "center",
      justifyContent: "center",
    },
    // Applied to the VideoView once playback hits the freeze mark to
    // reveal the base logo underneath without any glare artefacts.
    heroHidden: {
      opacity: 0,
    },
    // Web override — drop the black boxed backdrop so the TRADE AI
    // wordmark sits directly on the surrounding surface. Also removes
    // the platform shadow (transparent element casting a shadow
    // reads as visual noise) and cuts the max height so the mark
    // doesn't dominate the viewport.
    // Feb 2027 — web hero now plays the same cinematic video that
    // native uses. Kept the max-height slim (was 220/180 → now
    // 260/200) and added a centred maxWidth so the hero doesn't
    // sprawl across ultra-wide browser windows. The 16:9 aspect
    // inherited from `heroWrap` still governs the actual size, so
    // shorter windows collapse the panel proportionally.
    heroWrapWeb: {
      maxHeight: isWide ? 260 : 200,
      maxWidth: 720,
      alignSelf: "center",
      width: "100%",
    },
    webLogoLockup: {
      flex: 1,
      alignItems: "center",
      justifyContent: "center",
      gap: 6,
    },
    webLogoRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
    },
    webLogoTrade: {
      color: colors.text,
      // Sized so the lockup reads as a hero on wide screens but
      // gracefully compacts on phones (which never see this branch
      // anyway — kept responsive as a safety net).
      fontSize: isWide ? 56 : 40,
      fontWeight: "800",
      letterSpacing: isWide ? 6 : 4,
      lineHeight: isWide ? 60 : 44,
      fontFamily: fonts.heading,
    },
    webLogoAiChip: {
      backgroundColor: colors.text,
      paddingHorizontal: isWide ? 14 : 10,
      paddingVertical: isWide ? 4 : 3,
      borderRadius: 6,
    },
    webLogoAiText: {
      color: colors.paper,
      fontSize: isWide ? 44 : 32,
      fontWeight: "900",
      letterSpacing: 1,
      lineHeight: isWide ? 48 : 36,
      fontFamily: fonts.heading,
    },
    webLogoTagline: {
      color: colors.textSecondary,
      fontSize: isWide ? 13 : 11,
      fontWeight: "700",
      letterSpacing: isWide ? 5 : 3,
      marginTop: 4,
    },
    // Clean static hero — TRADE AI wordmark centred on a dark panel
    // with a soft cyan radial-style glow behind it. Consistent look
    // across iOS, Android and Web; a future video / animation can
    // slot in without touching the surrounding grid.
    heroPanel: {
      width: "100%",
      height: "100%",
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: "#0A0F1E",
      paddingHorizontal: spacing.xl,
      paddingVertical: spacing.md,
      position: "relative",
      overflow: "hidden",
    },
    // Soft cyan halo positioned behind the logo — pure View with
    // border-radius so it renders identically everywhere. Acts as a
    // subtle "spotlight" without needing shaders or gradients.
    heroGlow: {
      position: "absolute",
      width: "70%",
      aspectRatio: 1,
      borderRadius: 999,
      backgroundColor: "#22D3EE",
      opacity: 0.12,
      // Web-only extra soft-blur for a nicer halo when supported;
      // native platforms already look great without it.
      ...Platform.select({
        // @ts-ignore — RN-Web only property
        web: { filter: "blur(40px)" } as any,
        default: {},
      }),
    },
    heroLogoImg: {
      width: "62%",
      height: "62%",
      maxWidth: 260,
      maxHeight: 260,
      minHeight: 120,
    },
    heroDivider: {
      width: 48,
      height: 2,
      backgroundColor: "#22D3EE",
      borderRadius: 1,
      marginTop: spacing.sm,
      marginBottom: 8,
      opacity: 0.75,
    },
    heroTagline: {
      color: "rgba(255,255,255,0.72)",
      fontSize: 11,
      fontWeight: "800",
      letterSpacing: 3,
      textAlign: "center",
    },
    // "Value of Cars Covered" banner --------------------------------
    coversBannerWrap: {
      position: "relative",
      borderRadius: radius.lg,
      borderWidth: 1,
      borderColor: colors.primary + "55",
      backgroundColor: colors.paper,
      overflow: "hidden",
      padding: isWide ? spacing.lg : spacing.md,
      marginTop: spacing.md,
      marginBottom: spacing.md,
      // Slight shadow to lift the banner off the page.
      shadowColor: "#000",
      shadowOpacity: 0.25,
      shadowRadius: 12,
      shadowOffset: { width: 0, height: 4 },
      elevation: 3,
    },
    coversBannerRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: spacing.md,
    },
    coversBannerIconChip: {
      width: 56, height: 56, borderRadius: 28,
      backgroundColor: colors.primary + "22",
      borderWidth: 1.5,
      borderColor: colors.primary + "77",
      alignItems: "center", justifyContent: "center",
    },
    coversBannerEyebrow: {
      color: colors.primary,
      fontSize: 10,
      letterSpacing: 2,
      fontWeight: "800",
      textTransform: "uppercase",
      marginBottom: 2,
    },
    coversBannerLabel: {
      color: colors.textSecondary,
      fontSize: isWide ? 14 : 13,
      fontWeight: "600",
      marginBottom: 2,
    },
    coversBannerValue: {
      color: colors.text,
      fontSize: isWide ? 42 : 32,
      fontWeight: "800",
      letterSpacing: -1,
      fontFamily: fonts.number,
      fontVariant: ["tabular-nums"],
      lineHeight: isWide ? 48 : 38,
    },
    // -------- Deal Outcomes reporting tile --------
    dealStatWrap: {
      marginTop: spacing.md,
      padding: isWide ? spacing.lg : spacing.md,
      borderRadius: radius.lg,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.card,
      gap: spacing.sm,
    },
    dealStatHead: {
      flexDirection: "row",
      alignItems: "flex-start",
      gap: spacing.md,
    },
    dealStatEyebrow: {
      color: colors.textSecondary,
      fontSize: 10,
      fontWeight: "800",
      letterSpacing: 1.2,
      marginBottom: 2,
    },
    dealStatTitle: {
      color: colors.text,
      fontSize: isWide ? 20 : 17,
      fontWeight: "800",
      letterSpacing: -0.3,
    },
    dealStatSub: {
      color: colors.textSecondary,
      fontSize: 12,
      marginTop: 2,
      lineHeight: 16,
    },
    dealStatTotalChip: {
      minWidth: 64,
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.paper,
      alignItems: "center",
    },
    dealStatTotalNum: {
      color: colors.text,
      fontSize: isWide ? 26 : 22,
      fontWeight: "800",
      fontFamily: fonts.number,
      fontVariant: ["tabular-nums"],
      letterSpacing: -0.5,
    },
    dealStatTotalLbl: {
      color: colors.textSecondary,
      fontSize: 9,
      fontWeight: "800",
      letterSpacing: 1,
      marginTop: 1,
    },
    dealStatRow: {
      flexDirection: "row",
      gap: spacing.sm,
      marginTop: spacing.xs,
    },
    dealStatCard: {
      flex: 1,
      minWidth: 90,
      paddingVertical: spacing.md,
      paddingHorizontal: spacing.sm,
      borderRadius: radius.md,
      borderWidth: 1,
      alignItems: "flex-start",
      gap: 4,
    },
    // Pending → monochrome / near-black: neutral surface with a hair-
    // line white outline. Reads as "not yet answered" without shouting.
    dealStatCardPending: {
      borderColor: "#FFFFFF" + "22",
      backgroundColor: "#111111",
    },
    // Deal done → green (unchanged).
    dealStatCardDone: {
      borderColor: "#1F7A3A" + "55",
      backgroundColor: "#1F7A3A" + "14",
    },
    // No deal → red tint so it reads as a clear negative outcome.
    dealStatCardNo: {
      borderColor: "#DC2626" + "55",
      backgroundColor: "#DC2626" + "14",
    },
  });
};
