// Hero-slot ad rotator — dealer web-desktop home only.
//
// Replaces the former "Value of Cars Covered" card in the right column
// of the home hero row. Cycles through all currently-active ads from
// `/api/ads/active`, one at a time, every 8 seconds with a 400 ms
// opacity crossfade. If the backend reports zero active ads, falls
// back to the original "Your brand here · Featured partner banner"
// empty state so the card is never visually missing.
//
// Scope guard: this module is intentionally imported only from the
// `isWebDealerWide` branch of `app/(app)/index.tsx` (`Platform.OS ===
// "web" && width >= 1024 && !isAdmin`). Native / narrow-web / admin
// desktop never evaluate this code path.
//
// Non-interactive by design (per Dave): no click URL, no onPress. The
// `/api/ads/active` payload has no URL field today; add a `click_url`
// column later if that changes.
//
// Accessibility:
//   • Rotation pauses on pointer hover, keyboard focus, and when the
//     browser tab is hidden (`document.visibilityState !== "visible"`).
//   • `prefers-reduced-motion: reduce` disables rotation entirely —
//     the first active slot is shown statically.
//   • Single `aria-roledescription="advertisement"` region.

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Animated,
  Image,
  Platform,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";

export interface ActiveAd {
  slot_number: number;
  image_base64: string;
  dealership_name?: string | null;
  ends_at?: string | null;
}

interface Props {
  activeAds: ActiveAd[];
}

const ROTATION_MS = 8000;
const CROSSFADE_MS = 400;

function usePrefersReducedMotion(): boolean {
  const [reduce, setReduce] = useState<boolean>(false);
  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") return;
    const mql = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!mql) return;
    setReduce(mql.matches);
    const onChange = (e: MediaQueryListEvent) => setReduce(e.matches);
    mql.addEventListener?.("change", onChange);
    return () => mql.removeEventListener?.("change", onChange);
  }, []);
  return reduce;
}

function useDocumentVisible(): boolean {
  const [visible, setVisible] = useState<boolean>(true);
  useEffect(() => {
    if (Platform.OS !== "web" || typeof document === "undefined") return;
    const onChange = () => setVisible(document.visibilityState === "visible");
    onChange();
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);
  return visible;
}

export default function HeroAdRotator({ activeAds }: Props) {
  const prefersReducedMotion = usePrefersReducedMotion();
  const docVisible = useDocumentVisible();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);

  // The currently-visible slot index into `activeAds`. We advance by
  // swapping `currentIndex` → `nextIndex` and running an opacity
  // crossfade between two stacked <Image> layers. After the fade
  // settles, `currentIndex` becomes `nextIndex` and the next layer is
  // reset to opacity 0 ready for the next cycle.
  const [currentIndex, setCurrentIndex] = useState(0);
  const nextIndexRef = useRef<number | null>(null);
  const nextOpacity = useRef(new Animated.Value(0)).current;
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const animRef = useRef<Animated.CompositeAnimation | null>(null);

  const hasAds = activeAds.length > 0;
  const canRotate =
    hasAds &&
    activeAds.length > 1 &&
    !prefersReducedMotion &&
    !hovered &&
    !focused &&
    docVisible;

  // Clamp currentIndex if the ad list shrinks while we're rotating.
  useEffect(() => {
    if (currentIndex >= activeAds.length && activeAds.length > 0) {
      setCurrentIndex(0);
    }
  }, [activeAds.length, currentIndex]);

  const scheduleNext = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    if (!canRotate) return;
    timerRef.current = setTimeout(() => {
      const nextIdx = (currentIndex + 1) % activeAds.length;
      nextIndexRef.current = nextIdx;
      nextOpacity.setValue(0);
      animRef.current = Animated.timing(nextOpacity, {
        toValue: 1,
        duration: CROSSFADE_MS,
        useNativeDriver: Platform.OS !== "web",
      });
      animRef.current.start(({ finished }) => {
        if (!finished) return;
        setCurrentIndex(nextIdx);
        nextIndexRef.current = null;
        nextOpacity.setValue(0);
      });
    }, ROTATION_MS);
  }, [activeAds.length, canRotate, currentIndex, nextOpacity]);

  useEffect(() => {
    scheduleNext();
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      animRef.current?.stop();
    };
  }, [scheduleNext]);

  const currentSlot = useMemo(
    () => (hasAds ? activeAds[currentIndex % activeAds.length] : null),
    [activeAds, currentIndex, hasAds],
  );
  const nextSlot = useMemo(() => {
    const idx = nextIndexRef.current;
    if (idx == null || !hasAds) return null;
    return activeAds[idx % activeAds.length];
  }, [activeAds, hasAds]);

  // Web-only hover + focus wiring. React Native Web passes through
  // these mouse/focus event props as element attributes. On native
  // builds these are no-ops because this component is never mounted.
  const webHandlers = Platform.OS === "web"
    ? ({
        onMouseEnter: () => setHovered(true),
        onMouseLeave: () => setHovered(false),
        onFocus: () => setFocused(true),
        onBlur: () => setFocused(false),
        tabIndex: 0,
        role: "region",
        "aria-roledescription": "advertisement",
        "aria-label": "Featured partner advertising",
      } as any)
    : {};

  // Empty state — matches the previous web-desktop "Your brand here"
  // card exactly, re-skinned to fill the hero column at full height.
  if (!hasAds) {
    return (
      <View
        testID="web-hero-ad-rotator"
        style={[styles.card, styles.emptyCard]}
        {...webHandlers}
      >
        <View style={styles.emptyIconBadge}>
          <Ionicons name="megaphone-outline" size={22} color="#F2F2F7" />
        </View>
        {/* Empty-state eyebrow "FEATURED PARTNER" removed Feb 2026
            per Dave — the module no longer carries that label in
            either filled or empty state. */}
        <Text style={styles.emptyHeadline}>Your brand here.</Text>
        <Text style={styles.emptySubtle}>Featured partner banner</Text>
      </View>
    );
  }

  return (
    <View
      testID="web-hero-ad-rotator"
      style={[styles.card, styles.filledCard]}
      {...webHandlers}
    >
      {/* Current slot — fully opaque underneath. */}
      {currentSlot ? (
        <View
          testID={`web-hero-ad-slot-${currentSlot.slot_number}`}
          style={StyleSheet.absoluteFill}
        >
          <Image
            source={{ uri: currentSlot.image_base64 }}
            style={styles.image}
            resizeMode="contain"
            accessibilityLabel={
              currentSlot.dealership_name || "Featured partner advertisement"
            }
          />
        </View>
      ) : null}
      {/* Incoming slot — crossfades on top via opacity. */}
      {nextSlot ? (
        <Animated.View
          style={[StyleSheet.absoluteFill, { opacity: nextOpacity }]}
          pointerEvents="none"
          {...({ "aria-hidden": "true" } as any)}
        >
          <Image
            source={{ uri: nextSlot.image_base64 }}
            style={styles.image}
            resizeMode="contain"
          />
        </Animated.View>
      ) : null}
      {/* Bottom scrim + caption removed Feb 2026 per Dave's spec —
          the full-bleed advert reads cleaner edge-to-edge inside the
          module without a "FEATURED PARTNER / dealership name" footer
          overlay on top. `resizeMode="contain"` + the card's charcoal
          backdrop still letterboxes any artwork that doesn't match
          the module's aspect ratio. Orphan styles (`scrim`, `caption`,
          `captionEyebrow`, `captionName`, `emptyEyebrow`) kept in the
          StyleSheet for a one-line revert if the overlay is ever
          wanted back. */}
    </View>
  );
}

const styles = StyleSheet.create({
  // Mirrors the dimensions the old "coversCard" occupied in the hero
  // row (`flexGrow: 1`, `flexBasis: 440`) so the two hero cards still
  // share the row equally at 1440px and wrap identically below.
  // Background is the charcoal page tone (`#101112`) so that when the
  // ad image renders with `resizeMode="contain"` and the advertiser's
  // artwork doesn't match the tile's 16:10 proportions, the resulting
  // letterbox/pillarbox reads as an intentional neutral frame rather
  // than a mismatched grey panel. Switched from `cover` to `contain`
  // on 24 Oct 2026 after an ad with a logo in the top-left corner was
  // being cropped out of frame — dealers must see the full artwork.
  card: {
    flexGrow: 1,
    flexBasis: 440,
    backgroundColor: "#101112",
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#303236",
    overflow: "hidden",
    position: "relative",
    minHeight: 240,
  },
  // Empty-state card keeps the padded centred text layout.
  emptyCard: {
    padding: 28,
    alignItems: "flex-start",
    justifyContent: "center",
    gap: 10,
  },
  emptyIconBadge: {
    width: 44,
    height: 44,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    backgroundColor: "#2A2A2A",
    borderColor: "#3E3E3E",
  },
  emptyEyebrow: {
    color: "#B9B9B9",
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 1.2,
    marginTop: 4,
  },
  emptyHeadline: {
    color: "#F6F6F4",
    fontSize: 20,
    fontWeight: "700",
  },
  emptySubtle: {
    color: "#B9B9B9",
    fontSize: 13,
    fontWeight: "500",
  },
  filledCard: {
    padding: 0,
  },
  image: {
    width: "100%",
    height: "100%",
  },
  // Bottom-anchored dark gradient so the dealership caption stays
  // legible over any uploaded artwork. Pure RN views can't declare a
  // CSS gradient directly, but a stacked semi-transparent block gives
  // us the same read with zero deps on web.
  scrim: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    height: 110,
    backgroundColor: "rgba(0,0,0,0.55)",
  },
  caption: {
    position: "absolute",
    left: 20,
    right: 20,
    bottom: 18,
    gap: 2,
  },
  captionEyebrow: {
    color: "#B9B9B9",
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 1.4,
  },
  captionName: {
    color: "#FFFFFF",
    fontSize: 18,
    fontWeight: "800",
    letterSpacing: -0.1,
  },
});
