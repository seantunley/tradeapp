import { useEffect, useRef, useState, useMemo } from "react";
import { Pressable, TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, StyleSheet, Modal, Image, ScrollView, useWindowDimensions, Platform, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";
import { PopupModal } from "@/src/components/PopupModal";
import { Ionicons } from "@expo/vector-icons";
import { spacing, radius, fonts } from "@/src/theme";
import { useThemeColors, type Palette } from "@/src/theme/ThemeContext";

export type CarouselPhoto = { uri: string; label: string };

type Props = {
  photos: CarouselPhoto[];
  initialIndex: number;
  visible: boolean;
  onClose: () => void;
};

// Fullscreen swipeable photo carousel with monochrome chrome — used on both
// the mobile admin detail view and the desktop cockpit.
//
// Phase 3 (Nov 2026) behavioural changes requested by Dave for the new
// Vehicle Photos strip:
//   • Prev/Next loop (next from last → first, prev from first → last)
//     instead of hiding the arrow at either end.
//   • Image click no longer closes the modal — users want to click the
//     image to inspect it, not accidentally dismiss. Close via the
//     explicit close button, backdrop click, or Esc.
//   • Esc keydown closes on web.
//
// WebAdminDashboard inherits all three improvements — none are regressions.
export default function PhotoCarousel({ photos, initialIndex, visible, onClose }: Props) {
  const colors = useThemeColors();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const { width, height } = useWindowDimensions();
  const scrollRef = useRef<ScrollView | null>(null);
  const [index, setIndex] = useState(initialIndex);

  // When the modal opens, jump instantly to the requested photo without an
  // animation — the user tapped a thumbnail so they expect the same photo.
  const [seen, setSeen] = useState<{ visible: boolean; initialIndex: number; width: number } | null>(null);
  if (!seen || seen.visible !== visible || seen.initialIndex !== initialIndex || seen.width !== width) {
    setSeen({ visible, initialIndex, width });
    if (visible) setIndex(initialIndex);
  }
  useEffect(() => {
    if (!visible) return;
    // Defer to next tick so the ScrollView has laid out at the correct width.
    const t = setTimeout(() => {
      scrollRef.current?.scrollTo({ x: initialIndex * width, y: 0, animated: false });
    }, 0);
    return () => clearTimeout(t);
  }, [visible, initialIndex, width]);

  // Esc-to-close on web. No-op on native since there's no keyboard. The
  // listener is only installed while the modal is visible to avoid
  // leaking globals across route changes.
  useEffect(() => {
    if (!visible || Platform.OS !== "web") return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    globalThis.window?.addEventListener("keydown", handler);
    return () => {
      globalThis.window?.removeEventListener("keydown", handler);
    };
  }, [visible, onClose]);

  // A browser never sends onMomentumScrollEnd, so there the photo is read once the slides stop moving (as WheelPicker
  // does). Not while they move: an arrow's own scroll passes the photos in between (#1499).
  const settle = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (settle.current) clearTimeout(settle.current); }, [visible]);
  const landed = (x: number) => {
    const i = Math.max(0, Math.min(photos.length - 1, Math.round(x / width)));
    if (i !== index) setIndex(i);
  };
  const onWebScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const x = e.nativeEvent.contentOffset.x;
    if (settle.current) clearTimeout(settle.current);
    settle.current = setTimeout(() => landed(x), 100);
  };

  const goTo = (i: number) => {
    // Modulo wrap so prev at 0 → last, next at last → 0.
    const len = photos.length;
    if (len <= 0) return;
    const clamped = ((i % len) + len) % len;
    setIndex(clamped);
    scrollRef.current?.scrollTo({ x: clamped * width, y: 0, animated: true });
  };

  return (
    <PopupModal
      visible={visible}
      transparent
      onRequestClose={onClose}
      supportedOrientations={["portrait", "landscape"]}
    >
      {/* Backdrop — clicking anywhere outside the image closes. The
          image pane below stops propagation so clicks on the photo
          itself don't dismiss. */}
      <Pressable
        style={styles.root}
        onPress={onClose}
        testID="photo-carousel-backdrop"
      >
        <View style={styles.rootInner} pointerEvents="box-none" testID="photo-carousel">
        {/* Top bar */}
        <View style={styles.topBar}>
          <View style={styles.topBarLeft}>
            <Text style={styles.counter}>
              {photos.length > 0 ? `${index + 1} / ${photos.length}` : "0 / 0"}
            </Text>
            <Text style={styles.label} numberOfLines={1}>
              {photos[index]?.label?.toUpperCase() ?? ""}
            </Text>
          </View>
          <TouchableOpacity
            style={styles.closeBtn}
            onPress={onClose}
            testID="photo-carousel-close"
            accessibilityLabel="Close photo carousel"
          >
            <Ionicons name="close" size={26} color="#fff" />
          </TouchableOpacity>
        </View>

        {/* Slides. Each image is wrapped in a Pressable whose onPress
            is a no-op — this stops the backdrop's onPress from firing
            when the user clicks the photo itself. */}
        <ScrollView
          ref={scrollRef}
          horizontal
          pagingEnabled
          showsHorizontalScrollIndicator={false}
          onMomentumScrollEnd={(e) => landed(e.nativeEvent.contentOffset.x)}
          onScroll={Platform.OS === "web" ? onWebScroll : undefined}
          scrollEventThrottle={16}
          style={{ flex: 1 }}
        >
          {photos.map((p, i) => (
            <Pressable
              key={i}
              onPress={() => {
                /* no-op — clicks on the image intentionally do NOT
                   close the lightbox; use close button, backdrop, or
                   Esc. */
              }}
              style={{ width, height: height - 120, alignItems: "center", justifyContent: "center" }}
            >
              <Image
                source={{ uri: p.uri }}
                style={{ width: width - spacing.md * 2, height: height - 160 }}
                resizeMode="contain"
              />
            </Pressable>
          ))}
        </ScrollView>

        {/* Prev / Next arrows — always shown when there's more than one
            photo so the user can loop at the ends. */}
        {Platform.OS === "web" && width > 720 && photos.length > 1 ? (
          <>
            <TouchableOpacity
              style={[styles.arrow, styles.arrowLeft]}
              onPress={() => goTo(index - 1)}
              testID="photo-carousel-prev"
             accessibilityRole="button" accessibilityLabel="Back">
              <Ionicons name="chevron-back" size={32} color="#fff" />
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.arrow, styles.arrowRight]}
              onPress={() => goTo(index + 1)}
              testID="photo-carousel-next"
             accessibilityRole="button" accessibilityLabel="Next">
              <Ionicons name="chevron-forward" size={32} color="#fff" />
            </TouchableOpacity>
          </>
        ) : null}

        {/* Dots + thumbnail strip */}
        <View style={styles.bottomBar}>
          <View style={styles.dotsRow}>
            {photos.map((_, i) => (
              <View
                key={i}
                style={[styles.dot, i === index && styles.dotActive]}
              />
            ))}
          </View>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.thumbStrip}
          >
            {photos.map((p, i) => (
              <TouchableOpacity
                key={i}
                onPress={() => goTo(i)}
                style={[styles.thumb, i === index && styles.thumbActive]}
                testID={`photo-carousel-thumb-${i}`}
              >
                <Image source={{ uri: p.uri }} style={styles.thumbImg} />
              </TouchableOpacity>
            ))}
          </ScrollView>
        </View>
        </View>
      </Pressable>
    </PopupModal>
  );
}

const makeStyles = (colors: Palette) => StyleSheet.create({
  root: { flex: 1, backgroundColor: "rgba(0,0,0,0.85)" },
  // Inner column pinned on top of the full-bleed backdrop. `pointerEvents:
  // "box-none"` on the View means the backdrop's onPress still fires for
  // clicks that miss the top bar / image / arrows / thumbs, but presses
  // on those children consume the event normally.
  rootInner: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    flex: 1,
  },
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    paddingTop: Platform.OS === "ios" ? 54 : spacing.lg,
    backgroundColor: "rgba(0,0,0,0.85)",
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  topBarLeft: { flexDirection: "row", alignItems: "center", gap: spacing.md, flex: 1 },
  counter: {
    color: "#fff",
    fontFamily: fonts.mono,
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 1.5,
  },
  label: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: "800",
    letterSpacing: 2,
    flex: 1,
  },
  closeBtn: { padding: 8 },
  arrow: {
    position: "absolute",
    top: "50%",
    marginTop: -24,
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(0,0,0,0.6)",
    borderWidth: 1,
    borderColor: colors.border,
  },
  arrowLeft: { left: 16 },
  arrowRight: { right: 16 },
  bottomBar: {
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.md,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    backgroundColor: "rgba(0,0,0,0.85)",
    gap: spacing.sm,
  },
  dotsRow: { flexDirection: "row", justifyContent: "center", gap: 6 },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.border,
  },
  dotActive: { backgroundColor: "#fff", width: 20 },
  thumbStrip: { gap: spacing.sm, alignItems: "center", paddingHorizontal: 4 },
  thumb: {
    width: 52,
    height: 40,
    borderRadius: radius.sm,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: colors.border,
    opacity: 0.5,
  },
  thumbActive: { borderColor: "#fff", opacity: 1 },
  thumbImg: { width: "100%", height: "100%" },
});
