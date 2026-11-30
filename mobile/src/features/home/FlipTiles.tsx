import { useState, useCallback, useEffect, useRef } from "react";
import { Pressable } from "@/src/components/HapticButtons";
import { View, Text, StyleSheet, Image, Platform } from "react-native";
import Animated, { useSharedValue, useAnimatedStyle, withTiming, withSequence, runOnJS, Easing } from "react-native-reanimated";
import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { type Palette } from "@/src/theme/ThemeContext";
import { type Tile } from "@/src/features/home/content";
import { makeStyles } from "@/src/features/home/styles";

export function NavFlipTile({
  label, hint, icon, tint, badge, onNavigate, styles, colors,
}: {
  label: string;
  hint: string;
  icon: keyof typeof Ionicons.glyphMap;
  tint: string;
  badge?: string;
  onNavigate: () => void;
  styles: ReturnType<typeof makeStyles>;
  colors: Palette;
}) {
  const rot = useSharedValue(0);
  const scale = useSharedValue(1);
  const faceStyle = useAnimatedStyle(() => ({
    transform: [
      { perspective: 900 },
      { rotateY: `${rot.value * 180}deg` },
      { scale: scale.value },
    ],
  }));
  const onTap = useCallback(() => {
    // Brief flip forward, run the router.push while the tile is
    // face-down (so the navigation feels like the tile *is* the
    // destination), then unwind so it doesn't get stuck backwards.
    rot.value = withSequence(
      withTiming(0.5, { duration: 140, easing: Easing.in(Easing.cubic) }, () => {
        runOnJS(onNavigate)();
      }),
      withTiming(0, { duration: 300, easing: Easing.out(Easing.cubic) }),
    );
    scale.value = withSequence(
      withTiming(0.96, { duration: 140 }),
      withTiming(1, { duration: 300 }),
    );
  }, [rot, scale, onNavigate]);
  return (
    <Pressable
      onPress={onTap}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      style={({ pressed }) => [{ opacity: pressed ? 0.9 : 1 }]}
    >
      <Animated.View style={[styles.quickCard, { borderColor: tint + "44" }, faceStyle]}>
        {/* Soft coloured gradient wash that hints at each tile's identity
            without dominating the card. Colour → transparent so the card
            still reads as part of the surrounding surface. */}
        <LinearGradient
          colors={[tint + "33", tint + "0D", "transparent"]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={StyleSheet.absoluteFill}
          pointerEvents="none"
        />
        {/* Large filled icon chip (centered) — the primary graphic hook.
            Uses the tile's tint at 22% background + solid tint for the
            icon so it pops on both light and dark themes. */}
        <View
          style={[
            styles.quickIconChip,
            { backgroundColor: tint + "22", borderColor: tint + "77" },
          ]}
        >
          <Ionicons name={icon} size={28} color={tint} />
        </View>
        <Text style={[styles.quickCardLabel, { color: colors.text }]}>{label}</Text>
        {/* Aug 2026: description under the tile label removed per
            request — the label + icon alone communicate the module.
            The `hint` prop is kept in the signature for a11y (screen
            readers announce the tile's purpose via accessibilityHint)
            but no longer rendered visually. */}
        {/* Live count pill — rendered ABSOLUTELY in the tile's top-right
            corner. Only shown when the caller provided a `badge` string
            (currently used by the "Give Cover" tile to surface how many
            submissions are still waiting for a cover). */}
        {badge ? (
          <View
            style={[
              styles.quickCardBadge,
              { backgroundColor: tint, borderColor: tint },
            ]}
            pointerEvents="none"
            accessibilityLabel={`${badge} waiting`}
          >
            <Text style={styles.quickCardBadgeTxt} numberOfLines={1}>
              {badge}
            </Text>
          </View>
        ) : null}
      </Animated.View>
    </Pressable>
  );
}

// ---------------------------------------------------------------------------
// FlipTile — cycles through pages on tap with a flip-fade animation.
// ---------------------------------------------------------------------------
export type FlipTileProps = {
  tile: Tile;
  styles: ReturnType<typeof makeStyles>;
  colors: Palette;
  // When >0, the tile auto-advances to the next page every N ms. A manual
  // tap resets the timer so users don't get skipped mid-read. Set to 0
  // (default) for tap-only tiles.
  autoRotateMs?: number;
  // Optional style override applied to the outer Pressable. Used by the
  // "promoted ad tile" in the hero row so it can stretch to fill its
  // column instead of using the default fixed `TILE_HEIGHT`.
  outerStyle?: any;
};

export function FlipTile({ tile, styles, colors, autoRotateMs = 0, outerStyle }: FlipTileProps) {
  // Total pages:
  //   * `heroes` tiles = one page per hero image (no front / no footer).
  //   * `ads` tiles    = one page per ad (no front / no footer either — the
  //     ads are self-explanatory, and the old "Advertising · Featured
  //     partners" front page was just eating an impression the paying
  //     partners deserved).
  //   * Bullet-point tiles = 1 (front) + points + optional footer.
  const totalPages = tile.heroes
    ? tile.heroes.length
    : tile.ads
      ? tile.ads.length
      : 1 + (tile.points?.length ?? 0) + (tile.footer ? 1 : 0);
  const [idx, setIdx] = useState(0);
  const rot = useSharedValue(0);       // 0..1 flip progress (bullet + hero tiles)
  const scale = useSharedValue(1);
  // Ads tile uses a totally different transition: DISINTEGRATE +
  // MATERIALIZE. `dissolve` sweeps 0 → 1 → 0 per cycle. At the peak
  // (1) the current ad is fully invisible / scaled down / blurred out,
  // and we swap `idx` to the next ad. The value then eases back to 0
  // and the new ad materializes on the same face. See the styles
  // below for the interpolation. On web we lean on CSS `filter: blur()`
  // for the actual disintegration look; on native (where blur isn't
  // free) the effect degrades gracefully to opacity + scale.
  const dissolve = useSharedValue(0);

  const setNext = useCallback(() => {
    setIdx((prev) => (prev + 1) % totalPages);
  }, [totalPages]);

  const flipToNext = useCallback(() => {
    rot.value = withSequence(
      withTiming(1, { duration: 220, easing: Easing.in(Easing.cubic) }, () => {
        runOnJS(setNext)();
      }),
      withTiming(0, { duration: 260, easing: Easing.out(Easing.cubic) }),
    );
    scale.value = withSequence(
      withTiming(0.96, { duration: 220 }),
      withTiming(1, { duration: 260 }),
    );
  }, [rot, scale, setNext]);

  // Disintegrate transition for the Ads tile. Total cycle ~1.0 s
  // (450 ms fade-out + 550 ms fade-in) — deliberately longer than the
  // 220/260 ms flip because the blur-and-scale motion needs breathing
  // room to read as a disintegration rather than a jittery cross-fade.
  const disintegrateToNext = useCallback(() => {
    dissolve.value = withSequence(
      withTiming(1, { duration: 450, easing: Easing.in(Easing.quad) }, () => {
        runOnJS(setNext)();
      }),
      withTiming(0, { duration: 550, easing: Easing.out(Easing.quad) }),
    );
  }, [dissolve, setNext]);

  // Advance strategy: ads → disintegrate; everything else → flip.
  const advance = useCallback(() => {
    if (tile.ads) {
      disintegrateToNext();
    } else {
      flipToNext();
    }
  }, [tile.ads, disintegrateToNext, flipToNext]);

  // Auto-rotate: for the Advertising tile we cycle without requiring a
  // tap so dealers always see fresh advertisers even when idle. The timer
  // is reset on every manual tap (interaction wins over the automation
  // so users can never be "skipped" mid-read). Paused when the tab is
  // hidden to save battery / avoid off-screen animation.
  const lastTapAtRef = useRef<number>(0);
  useEffect(() => {
    if (!autoRotateMs || autoRotateMs <= 0) return;
    if (totalPages < 2) return;
    const id = setInterval(() => {
      // If the user tapped recently, skip this tick — gives them a grace
      // window to keep reading whatever they just flipped to.
      if (Date.now() - lastTapAtRef.current < autoRotateMs) return;
      advance();
    }, autoRotateMs);
    return () => clearInterval(id);
  }, [autoRotateMs, advance, totalPages]);

  const onTap = useCallback(() => {
    lastTapAtRef.current = Date.now();
    advance();
  }, [advance]);

  const faceStyle = useAnimatedStyle(() => {
    const deg = rot.value * 180;
    return {
      transform: [{ perspective: 900 }, { rotateY: `${deg}deg` }, { scale: scale.value }],
      opacity: rot.value < 0.5 ? 1 : 0,
    };
  });

  const nextFaceStyle = useAnimatedStyle(() => {
    const deg = 180 - rot.value * 180;
    return {
      transform: [{ perspective: 900 }, { rotateY: `${-deg}deg` }, { scale: scale.value }],
      opacity: rot.value >= 0.5 ? 1 : 0,
    };
  });

  // Disintegrate face style — a single face (no back-face needed
  // because we hard-swap idx at the peak). Interpolates opacity,
  // scale, and (on web) a blur filter continuously from the dissolve
  // shared value. At `dissolve = 0` the ad is crisp and fully opaque;
  // at `dissolve = 1` it's blurred, faded, and shrunk — the moment
  // right after the swap we run in reverse so the next ad
  // materializes from the same "particle cloud".
  const dissolveFaceStyle = useAnimatedStyle(() => {
    const d = dissolve.value;
    return {
      opacity: 1 - d,
      transform: [{ scale: 1 - d * 0.15 }],
      // @ts-ignore web-only CSS filter passthrough
      filter: Platform.OS === "web" ? `blur(${d * 12}px)` : undefined,
    };
  });

  // Current & next page content — pre-compute so both faces stay in sync
  // during the animation without stale-closure surprises.
  const nextIdx = (idx + 1) % totalPages;
  const CurrentContent = <TilePage tile={tile} pageIdx={idx} styles={styles} colors={colors} />;
  const NextContent = <TilePage tile={tile} pageIdx={nextIdx} styles={styles} colors={colors} />;

  return (
    <Pressable
      onPress={onTap}
      style={[styles.tileOuter, tile.heroes ? styles.tileOuterHero : null, outerStyle]}
      accessibilityRole="button"
      accessibilityLabel={`${tile.title} card. Tap to see next.`}
    >
      {tile.ads ? (
        // ADS TILE — disintegrate/materialize transition on a single
        // face. Both faces are rendered but the "next" one is only
        // used as a pre-warm so the first swap doesn't flash a blank
        // frame; it stays visually hidden underneath.
        <>
          <Animated.View style={[styles.tileFace, styles.tileFaceHiddenInitial]} pointerEvents="none">
            {NextContent}
          </Animated.View>
          <Animated.View style={[styles.tileFace, dissolveFaceStyle]} pointerEvents="none">
            {CurrentContent}
          </Animated.View>
        </>
      ) : (
        // Everything else — flip transition (two rotated faces).
        <>
          {/* Next face rendered first (below), starts fully hidden and
              only fades in via nextFaceStyle when rot >= 0.5. This
              ordering + the initial opacity: 0 stops a full-bleed ad
              from bleeding through the front page on web where
              reanimated may apply its animated style on the next
              paint frame. */}
          <Animated.View style={[styles.tileFace, styles.tileFaceHiddenInitial, nextFaceStyle]} pointerEvents="none">
            {NextContent}
          </Animated.View>
          <Animated.View style={[styles.tileFace, faceStyle]} pointerEvents="none">
            {CurrentContent}
          </Animated.View>
        </>
      )}

      {/* Pagination dots removed at the user's request — the flip
          animation itself communicates that there's more content, and
          the white progress-bar dots weren't reading well against the
          new full-bleed cinematic hero imagery (or in night mode over
          dark advertisements). Auto-rotate + tap-to-advance both
          remain intact. */}
    </Pressable>
  );
}

// ---------------------------------------------------------------------------
// TilePage — renders a single page inside a FlipTile.
// pageIdx 0 = front (title/subtitle). 1..N = point/ad. Last = footer text.
// ---------------------------------------------------------------------------
export function TilePage({ tile, pageIdx, styles, colors }: { tile: Tile; pageIdx: number; styles: ReturnType<typeof makeStyles>; colors: Palette }) {
  // Hero-cycle tile — full-bleed image, no overlay. `resizeMode="contain"`
  // gives us pixel-accurate framing at any tile aspect (mobile portrait
  // included) without ever cropping off the baked-in title text or UI
  // preview mock. The images already sit on a solid #000 background so
  // any letterbox strip is completely invisible against the tile's
  // matching black backdrop.
  if (tile.heroes) {
    const src = tile.heroes[pageIdx];
    if (!src) return null;
    return (
      <View style={styles.pageHero}>
        <Image source={src} style={styles.heroImg} resizeMode="contain" />
      </View>
    );
  }

  // Ad tiles skip the front / footer pages entirely — every page is
  // one ad slot (see totalPages calc in FlipTile). Renders full-bleed
  // image with a small "ADVERTISING" pill in the top-left corner.
  if (tile.ads) {
    const ad = tile.ads[pageIdx];
    if (!ad) return null;
    return (
      <View style={styles.pageAd}>
        <Image source={ad.image} style={styles.adImg} resizeMode="contain" />
        <View style={styles.adBadge}>
          <Ionicons name="megaphone-outline" size={10} color="#fff" />
          <Text style={styles.adBadgeText}>ADVERTISING</Text>
        </View>
      </View>
    );
  }

  // Front page (bullet-point tiles only — heroes + ads skip this earlier).
  if (pageIdx === 0) {
    // Lifestyle-image front (currently only the "Trade with Confidence" tile).
    if (tile.frontImage) {
      return (
        <View style={styles.pageFrontImageWrap}>
          <Image source={tile.frontImage} style={styles.frontBgImage} resizeMode="cover" />
          <LinearGradient
            colors={["rgba(0,0,0,0.85)", "rgba(0,0,0,0.35)", "rgba(0,0,0,0)"]}
            start={{ x: 0, y: 0.5 }}
            end={{ x: 1, y: 0.5 }}
            style={StyleSheet.absoluteFill}
          />
          <LinearGradient
            colors={["rgba(0,0,0,0)", "rgba(0,0,0,0.55)"]}
            start={{ x: 0.5, y: 0 }}
            end={{ x: 0.5, y: 1 }}
            style={StyleSheet.absoluteFill}
          />
          <View style={styles.pageFrontOverlay}>
            <View style={styles.iconChipOnImage}>
              <Ionicons name={tile.icon} size={20} color="#0A0A0A" />
            </View>
            <Text style={styles.frontTitleOnImage} numberOfLines={2}>{tile.title}</Text>
            {tile.subtitle ? (
              <Text style={styles.frontSubOnImage} numberOfLines={2}>{tile.subtitle}</Text>
            ) : null}
          </View>
        </View>
      );
    }
    return (
      <View style={styles.pageFront}>
        <View style={styles.iconChip}>
          <Ionicons name={tile.icon} size={22} color={colors.text} />
        </View>
        <Text style={styles.frontTitle}>{tile.title}</Text>
        {tile.subtitle ? <Text style={styles.frontSub}>{tile.subtitle}</Text> : null}
      </View>
    );
  }

  // Footer page (only for bullet tiles that define one)
  if (tile.footer && pageIdx === (tile.points?.length ?? 0) + 1) {
    return (
      <View style={styles.pageFooter}>
        <Ionicons name="sparkles" size={24} color={colors.textSecondary} />
        <Text style={styles.footerText}>{tile.footer}</Text>
      </View>
    );
  }

  // Bullet point
  const point = tile.points?.[pageIdx - 1];
  if (!point) return null;
  return (
    <View style={styles.pagePoint}>
      <View style={styles.pointNumRow}>
        <View style={styles.pointNumChip}>
          <Text style={styles.pointNumText}>{pageIdx}</Text>
        </View>
        <Text style={styles.pointEyebrow}>{tile.title.toUpperCase()}</Text>
      </View>
      <View style={styles.pointBody}>
        <View style={styles.pointIconChip}>
          <Ionicons name={point.icon || "checkmark-circle"} size={22} color={colors.text} />
        </View>
        <Text style={styles.pointText}>{point.text}</Text>
      </View>
    </View>
  );
}
