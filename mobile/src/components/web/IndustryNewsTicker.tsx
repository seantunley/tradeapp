// Industry News ticker — dealer web-desktop home only.
//
// Static, local, right-to-left scrolling strip anchored at the bottom
// of the dealer home screen. Content is report highlights from
// `/app/mobile/src/data/industryNews.ts` (AutoTrader 2026 Mid-Year
// Car Industry Report, Jan–Jun 2026). The brief is explicit:
//   • Local JSON only — no scraping, no polling, no new backend route.
//   • Dated highlights, NOT live news — no "LIVE" badge, no flashing
//     dot, no current-date timestamp.
//   • Always display `AutoTrader • Jan–Jun 2026` beside the label.
//   • Pause on hover, keyboard focus, `document.visibilityState !==
//     "visible"`, and when `prefers-reduced-motion: reduce` is set.
//   • If no items are enabled, render nothing and reclaim the space.
//
// Scope guard: this module is intentionally imported only from the
// `isWebDealerWide` branch of `app/(app)/index.tsx` (`Platform.OS ===
// "web" && width >= 1024 && !isAdmin`). Native / narrow-web / admin
// desktop never evaluate this code path.
//
// Animation strategy: the scrolling track is driven by a single
// web-only CSS keyframe (`@keyframes ta-industry-ticker-scroll`),
// injected once into `document.head` on mount. We measure the track
// width via `onLayout`, derive duration from the brief's 32 px/s
// constant, and pass `animationPlayState` so hover / focus / hidden-tab
// / user-pause states combine cleanly without stop-and-restart jank.
// The second track is a visual duplicate hidden from assistive
// technology (`aria-hidden`) so screen readers only see the single
// accessible headline list inside the "View all" dialog.

import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { PopupModal } from "@/src/components/PopupModal";
import { Ionicons } from "@expo/vector-icons";
import {
  INDUSTRY_NEWS_META,
  getEnabledHeadlines,
  type TickerHeadline,
} from "@/src/data/industryNews";

const KEYFRAME_STYLE_ID = "ta-industry-ticker-keyframes";
const KEYFRAME_NAME = "ta-industry-ticker-scroll";

function ensureKeyframesInjected() {
  if (Platform.OS !== "web" || typeof document === "undefined") return;
  if (document.getElementById(KEYFRAME_STYLE_ID)) return;
  const el = document.createElement("style");
  el.id = KEYFRAME_STYLE_ID;
  el.textContent =
    `@keyframes ${KEYFRAME_NAME} { from { transform: translateX(0); } ` +
    `to { transform: translateX(var(--ta-ticker-distance, -100%)); } }`;
  document.head.appendChild(el);
}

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

function formatPages(pages: number[]): string {
  if (!pages?.length) return "";
  return pages.length === 1
    ? `Source page ${pages[0]}`
    : `Source pages ${pages.join(", ")}`;
}

export default function IndustryNewsTicker() {
  const headlines = useMemo(() => getEnabledHeadlines(), []);
  const prefersReducedMotion = usePrefersReducedMotion();
  const docVisible = useDocumentVisible();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [userPaused, setUserPaused] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [trackWidth, setTrackWidth] = useState(0);

  useEffect(() => {
    ensureKeyframesInjected();
  }, []);

  // Empty state (no enabled items) — collapse completely so the home
  // screen reclaims the reserved space, per the brief.
  if (headlines.length === 0) return null;

  const durationSec = trackWidth > 0 ? trackWidth / INDUSTRY_NEWS_META.speedPxPerSecond : 0;
  const paused =
    userPaused || hovered || focused || !docVisible || prefersReducedMotion;

  // In reduced-motion mode we show only the first headline statically —
  // no scrolling, no duplicate track.
  const showStaticFallback = prefersReducedMotion;

  const trackStyle: any =
    Platform.OS === "web" && durationSec > 0
      ? {
          animation: `${KEYFRAME_NAME} ${durationSec}s linear infinite`,
          animationPlayState: paused ? "paused" : "running",
          ["--ta-ticker-distance" as any]: `-${trackWidth}px`,
          willChange: "transform",
        }
      : {};

  const containerWebHandlers =
    Platform.OS === "web"
      ? ({
          onMouseEnter: () => setHovered(true),
          onMouseLeave: () => setHovered(false),
          onFocus: () => setFocused(true),
          onBlur: () => setFocused(false),
        } as any)
      : {};

  return (
    <>
      <View
        testID="web-industry-ticker"
        style={styles.strip}
        {...({
          role: "region",
          "aria-label": `Industry news from ${INDUSTRY_NEWS_META.source}, ${INDUSTRY_NEWS_META.period}`,
        } as any)}
        {...containerWebHandlers}
      >
        {/* Left meta column — fixed 184px. */}
        <View style={styles.metaCol}>
          <Text style={styles.metaLabel}>{INDUSTRY_NEWS_META.label}</Text>
          <Text style={styles.metaSource}>{INDUSTRY_NEWS_META.sourceLabel}</Text>
        </View>

        {/* Middle scrolling window — flex, edge-faded. */}
        <View style={styles.windowCol}>
          {showStaticFallback ? (
            <Text style={styles.staticHeadline} numberOfLines={1}>
              {headlines[0].text}
            </Text>
          ) : (
            <View
              style={[styles.windowClip, Platform.OS === "web" ? (webWindowMask as any) : null]}
            >
              <View style={[styles.track, trackStyle]}>
                <TickerGroup headlines={headlines} onLayoutWidth={setTrackWidth} />
                <TickerGroup headlines={headlines} ariaHidden />
              </View>
            </View>
          )}
        </View>

        {/* Right controls — fixed ~140px. Pause/Resume + View all. */}
        <View style={styles.controlsCol}>
          {!showStaticFallback ? (
            <ControlButton
              testID="web-industry-ticker-pause"
              label={userPaused ? "Resume" : "Pause"}
              ariaLabel={
                userPaused
                  ? "Resume industry news ticker"
                  : "Pause industry news ticker"
              }
              icon={userPaused ? "play" : "pause"}
              onPress={() => setUserPaused((p) => !p)}
            />
          ) : null}
          <ControlButton
            testID="web-industry-ticker-viewall"
            label="View all"
            ariaLabel="View all industry news headlines"
            icon="list-outline"
            onPress={() => setModalOpen(true)}
          />
        </View>
      </View>

      <ViewAllModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        headlines={headlines}
      />
    </>
  );
}

// ---- Internal: single scrolling group of headlines --------------------

interface GroupProps {
  headlines: TickerHeadline[];
  onLayoutWidth?: (w: number) => void;
  ariaHidden?: boolean;
}

function TickerGroup({ headlines, onLayoutWidth, ariaHidden }: GroupProps) {
  const groupProps: any =
    Platform.OS === "web" && ariaHidden ? { "aria-hidden": "true" } : {};
  return (
    <View
      style={styles.group}
      onLayout={(e) => {
        const w = e.nativeEvent.layout.width;
        if (w > 0 && onLayoutWidth) onLayoutWidth(w);
      }}
      {...groupProps}
    >
      {headlines.map((h, i) => (
        <View key={`${h.id}-${i}`} style={styles.item}>
          <Text
            testID={!ariaHidden ? `web-industry-ticker-item-${h.id}` : undefined}
            style={styles.itemText}
            numberOfLines={1}
          >
            {h.text}
          </Text>
          <Text style={styles.itemDot} {...({ "aria-hidden": "true" } as any)}>
            •
          </Text>
        </View>
      ))}
    </View>
  );
}

// ---- Internal: small ticker control button ----------------------------

interface ControlProps {
  label: string;
  ariaLabel: string;
  icon: React.ComponentProps<typeof Ionicons>["name"];
  onPress: () => void;
  testID: string;
}

function ControlButton({ label, ariaLabel, icon, onPress, testID }: ControlProps) {
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      accessibilityLabel={ariaLabel}
      accessibilityRole="button"
      style={({ hovered, pressed }: any) => [
        styles.controlBtn,
        hovered && styles.controlBtnHover,
        pressed && styles.controlBtnPressed,
      ]}
    >
      <Ionicons name={icon} size={13} color="#F5F5F5" />
      <Text style={styles.controlLbl}>{label}</Text>
    </Pressable>
  );
}

// ---- Internal: "View all 18 headlines" modal --------------------------

interface ModalProps {
  open: boolean;
  onClose: () => void;
  headlines: TickerHeadline[];
}

function ViewAllModal({ open, onClose, headlines }: ModalProps) {
  return (
    <PopupModal
      visible={open}
      transparent
      onRequestClose={onClose}
      testID="web-industry-ticker-modal"
    >
      <View style={styles.modalBackdrop}>
        <View style={styles.modalCard}>
          <View style={styles.modalHeader}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={styles.modalEyebrow}>{INDUSTRY_NEWS_META.label}</Text>
              <Text style={styles.modalTitle}>
                {INDUSTRY_NEWS_META.sourceLabel}
              </Text>
              <Text style={styles.modalSub}>
                {`Year-on-year comparisons are with ${INDUSTRY_NEWS_META.comparisonPeriod}.`}
              </Text>
            </View>
            <Pressable
              onPress={onClose}
              accessibilityLabel="Close industry news list"
              accessibilityRole="button"
              style={({ hovered, pressed }: any) => [
                styles.modalClose,
                hovered && styles.controlBtnHover,
                pressed && styles.controlBtnPressed,
              ]}
            >
              <Ionicons name="close" size={20} color="#F5F5F5" />
            </Pressable>
          </View>
          <ScrollView
            style={styles.modalScroll}
            contentContainerStyle={{ paddingBottom: 20 }}
            showsVerticalScrollIndicator={false}
          >
            {headlines.map((h, i) => (
              <View key={h.id} style={styles.modalItem}>
                <View style={styles.modalItemHead}>
                  <Text style={styles.modalIndex}>
                    {String(i + 1).padStart(2, "0")}
                  </Text>
                  <Text style={styles.modalCategory}>{h.category}</Text>
                  <Text style={styles.modalPages}>{formatPages(h.pages)}</Text>
                </View>
                <Text style={styles.modalItemText}>{h.text}</Text>
                {h.note ? (
                  <Text style={styles.modalItemNote}>{h.note}</Text>
                ) : null}
              </View>
            ))}
            <Text style={styles.modalScope}>
              Sales reflect AutoTrader&apos;s dealership network and
              platform-listed vehicles. Methodology notes on pages 11 and 50
              of the {INDUSTRY_NEWS_META.source}.
            </Text>
          </ScrollView>
        </View>
      </View>
    </PopupModal>
  );
}

// Web-only mask-image style for the scrolling window's edge fade. RN
// StyleSheet ignores it on native (which never mounts this component)
// but it's extracted out to keep the cast narrow and typed.
const webWindowMask = {
  maskImage:
    "linear-gradient(to right, transparent, #000 18px, #000 calc(100% - 18px), transparent)",
  WebkitMaskImage:
    "linear-gradient(to right, transparent, #000 18px, #000 calc(100% - 18px), transparent)",
};

const styles = StyleSheet.create({
  strip: {
    flexDirection: "row",
    alignItems: "stretch",
    minHeight: 60,
    backgroundColor: "#171717",
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: "#333333",
    borderRadius: 4,
    overflow: "hidden",
    marginTop: 16,
  },
  metaCol: {
    width: 184,
    paddingHorizontal: 16,
    paddingVertical: 10,
    justifyContent: "center",
    gap: 4,
    borderRightWidth: 1,
    borderRightColor: "#333333",
  },
  metaLabel: {
    color: "#F5F5F5",
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 1.1,
  },
  metaSource: {
    color: "#B5B5B5",
    fontSize: 11,
  },
  windowCol: {
    flex: 1,
    minWidth: 0,
    justifyContent: "center",
    overflow: "hidden",
  },
  windowClip: {
    overflow: "hidden",
    width: "100%",
  },
  staticHeadline: {
    color: "#F5F5F5",
    fontSize: 14,
    paddingHorizontal: 16,
  },
  track: {
    flexDirection: "row",
    // Web only — RN layout engine ignores unknown values but we need
    // the track to grow to its natural content width so the keyframe
    // can translate it off-screen without flex-shrink collapsing it.
    width: "max-content" as any,
  },
  group: {
    flexDirection: "row",
    alignItems: "center",
    width: "max-content" as any,
  },
  item: {
    flexDirection: "row",
    alignItems: "center",
    gap: 20,
    paddingHorizontal: 16,
  },
  itemText: {
    color: "#F5F5F5",
    fontSize: 14,
    fontWeight: "500",
    lineHeight: 20,
  },
  itemDot: {
    color: "#888888",
    fontSize: 12,
  },
  controlsCol: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderLeftWidth: 1,
    borderLeftColor: "#333333",
    backgroundColor: "#171717",
  },
  controlBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 9,
    borderRadius: 5,
    borderWidth: 1,
    borderColor: "#444444",
    backgroundColor: "#242424",
  },
  controlBtnHover: {
    backgroundColor: "#333333",
  },
  controlBtnPressed: {
    opacity: 0.85,
  },
  controlLbl: {
    color: "#F5F5F5",
    fontSize: 12,
    fontWeight: "500",
  },
  // ---- Modal ------------------------------------------------------
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.65)",
    justifyContent: "center",
    alignItems: "center",
    padding: 24,
  },
  modalCard: {
    width: "100%",
    maxWidth: 720,
    maxHeight: "88%",
    backgroundColor: "#171717",
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#333333",
    padding: 24,
    gap: 16,
  },
  modalHeader: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
  },
  modalEyebrow: {
    color: "#B5B5B5",
    fontSize: 11,
    letterSpacing: 1.2,
    fontWeight: "700",
  },
  modalTitle: {
    color: "#F5F5F5",
    fontSize: 20,
    fontWeight: "700",
    marginTop: 4,
  },
  modalSub: {
    color: "#B5B5B5",
    fontSize: 12,
    marginTop: 6,
  },
  modalClose: {
    width: 36,
    height: 36,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#333333",
    backgroundColor: "#242424",
    alignItems: "center",
    justifyContent: "center",
  },
  modalScroll: {
    maxHeight: "100%",
  },
  modalItem: {
    paddingVertical: 14,
    borderTopWidth: 1,
    borderTopColor: "#333333",
    gap: 6,
  },
  modalItemHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    flexWrap: "wrap",
  },
  modalIndex: {
    color: "#F5F5F5",
    fontSize: 12,
    fontWeight: "800",
    letterSpacing: 1,
    minWidth: 24,
  },
  modalCategory: {
    color: "#F5F5F5",
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 1,
    textTransform: "uppercase",
    backgroundColor: "#242424",
    borderWidth: 1,
    borderColor: "#333333",
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
  },
  modalPages: {
    color: "#B5B5B5",
    fontSize: 11,
  },
  modalItemText: {
    color: "#F5F5F5",
    fontSize: 14,
    lineHeight: 20,
  },
  modalItemNote: {
    color: "#B5B5B5",
    fontSize: 12,
    lineHeight: 17,
    fontStyle: "italic",
  },
  modalScope: {
    color: "#B5B5B5",
    fontSize: 12,
    lineHeight: 18,
    marginTop: 18,
    paddingTop: 14,
    borderTopWidth: 1,
    borderTopColor: "#333333",
  },
});
