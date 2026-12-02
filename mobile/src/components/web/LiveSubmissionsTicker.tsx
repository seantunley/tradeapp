// Live Submissions Ticker — dealer web-desktop home only.
//
// Right-to-left scrolling strip anchored above the Industry News
// ticker on the dealer home screen. Content is a cross-dealer feed
// of recent submissions from /api/dealer/recent-submissions-ticker,
// polled every 60s (skipped while the tab is hidden).
//
// Visual scaffold cloned from IndustryNewsTicker.tsx so both strips
// share the same scroll rhythm, pause-on behaviours, and dark meta
// column. The "View all" modal from IndustryNewsTicker is INTENTIONALLY
// omitted here — v1 is strip-only per spec.
//
// Scope guard: imported only from the `isWebDealerWide` branch of
// `app/(app)/index.tsx` (Platform.OS === "web" && width >= 1024 &&
// !isAdmin). Native / narrow-web / admin desktop never evaluate this
// code path.
//
// Privacy: the backend endpoint only emits first name + dealership
// name + year/make/model + action + id + created_at. Public
// submissions are already anonymised to "Someone" / "" server-side.

import React, {
  useCallback,
  useEffect,
  useState,
} from "react";
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { apiFetch } from "@/src/api";

const KEYFRAME_STYLE_ID = "ta-live-submissions-ticker-keyframes";
const KEYFRAME_NAME = "ta-live-submissions-ticker-scroll";
const SPEED_PX_PER_SECOND = 32; // matches IndustryNewsTicker
const POLL_INTERVAL_MS = 60_000;

type TickerAction = "cover" | "trade" | "evaluation";

export interface TickerEntry {
  id: string;
  first_name: string;
  dealership_name: string;
  year: number;
  make: string;
  model: string;
  derivative: string;
  action: TickerAction;
  created_at: string;
}

function ensureKeyframesInjected() {
  if (Platform.OS !== "web" || typeof document === "undefined") return;
  if (document.getElementById(KEYFRAME_STYLE_ID)) return;
  const el = document.createElement("style");
  el.id = KEYFRAME_STYLE_ID;
  el.textContent =
    `@keyframes ${KEYFRAME_NAME} { from { transform: translateX(0); } ` +
    `to { transform: translateX(var(--ta-live-ticker-distance, -100%)); } }`;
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

function formatEntry(e: TickerEntry): string {
  // Trailing underscore guard: older submissions may lack `derivative`.
  // In that case we render just the make without a dangling "_".
  const makeWithDerivative = e.derivative
    ? `${e.make}_${e.derivative}`
    : e.make;
  const vehicle = `${e.year} ${makeWithDerivative}`.trim();
  if (e.action === "evaluation") {
    return `Someone just requested an Evaluation on a ${vehicle}`;
  }
  const who = e.dealership_name
    ? `${e.first_name} from ${e.dealership_name}`
    : e.first_name;
  // Unified descriptor across cover + trade per spec (Feb 2026).
  return `${who} just loaded a ${vehicle} for Trade Cover`;
}

export default function LiveSubmissionsTicker() {
  const [entries, setEntries] = useState<TickerEntry[] | null>(null);
  const prefersReducedMotion = usePrefersReducedMotion();
  const docVisible = useDocumentVisible();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [userPaused, setUserPaused] = useState(false);
  const [trackWidth, setTrackWidth] = useState(0);

  useEffect(() => {
    ensureKeyframesInjected();
  }, []);

  // Fetch loop — initial fetch on mount, then every 60s while tab visible.
  const fetchEntries = useCallback(async () => {
    try {
      const r = await apiFetch("/api/dealer/recent-submissions-ticker?limit=20");
      const next: TickerEntry[] = Array.isArray(r?.entries) ? r.entries : [];
      setEntries(next);
    } catch {
      // Soft-fail: keep whatever we have. Empty state collapses the strip.
      if (entries === null) setEntries([]);
    }
    // Intentionally omit `entries` from deps — we only consult it on failure
    // to decide between "first load error → render empty" vs "later error →
    // keep previous data".
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    fetchEntries();
  }, [fetchEntries]);

  useEffect(() => {
    if (Platform.OS !== "web" || process.env.EXPO_PUBLIC_APP_ECONOMY_MODE === "true") return;
    const id = setInterval(() => {
      if (typeof document === "undefined") return;
      if (document.visibilityState !== "visible") return;
      fetchEntries();
    }, POLL_INTERVAL_MS);
    return () => clearInterval(id);
  }, [fetchEntries]);

  // Hide entirely before first fetch resolves (no skeleton flash) and
  // when the feed is empty.
  if (entries === null) return null;
  if (entries.length === 0) return null;

  const durationSec = trackWidth > 0 ? trackWidth / SPEED_PX_PER_SECOND : 0;
  const paused =
    userPaused || hovered || focused || !docVisible || prefersReducedMotion;

  // In reduced-motion mode show only the first entry statically.
  const showStaticFallback = prefersReducedMotion;

  const trackStyle: any =
    Platform.OS === "web" && durationSec > 0
      ? {
          animation: `${KEYFRAME_NAME} ${durationSec}s linear infinite`,
          animationPlayState: paused ? "paused" : "running",
          ["--ta-live-ticker-distance" as any]: `-${trackWidth}px`,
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
    <View
      testID="dealer-home-live-ticker"
      style={styles.strip}
      {...({
        role: "region",
        "aria-label": "Live submissions ticker",
      } as any)}
      {...containerWebHandlers}
    >
      {/* Left meta column — fixed 184px to mirror IndustryNewsTicker. */}
      <View style={styles.metaCol}>
        <View style={styles.liveBadgeRow}>
          <View style={styles.liveDot} />
          <Text style={styles.metaLabel}>{process.env.EXPO_PUBLIC_APP_ECONOMY_MODE === "true" ? "SNAPSHOT" : "LIVE"}</Text>
        </View>
        <Text style={styles.metaSource}>{process.env.EXPO_PUBLIC_APP_ECONOMY_MODE === "true" ? "Refresh page for updates" : "Dealer activity"}</Text>
      </View>

      {/* Middle scrolling window — flex, edge-faded. */}
      <View style={styles.windowCol}>
        {showStaticFallback ? (
          <Text style={styles.staticEntry} numberOfLines={1}>
            {formatEntry(entries[0])}
          </Text>
        ) : (
          <View
            style={[
              styles.windowClip,
              Platform.OS === "web" ? (webWindowMask as any) : null,
            ]}
          >
            <View style={[styles.track, trackStyle]}>
              <TickerGroup entries={entries} onLayoutWidth={setTrackWidth} />
              <TickerGroup entries={entries} ariaHidden />
            </View>
          </View>
        )}
      </View>

      {/* Right controls — pause/resume only (no modal in v1). */}
      <View style={styles.controlsCol}>
        {!showStaticFallback ? (
          <Pressable
            testID="dealer-home-live-ticker-pause"
            onPress={() => setUserPaused((p) => !p)}
            accessibilityLabel={
              userPaused
                ? "Resume live submissions ticker"
                : "Pause live submissions ticker"
            }
            accessibilityRole="button"
            style={({ hovered: h, pressed }: any) => [
              styles.controlBtn,
              h && styles.controlBtnHover,
              pressed && styles.controlBtnPressed,
            ]}
          >
            <Ionicons
              name={userPaused ? "play" : "pause"}
              size={13}
              color="#F5F5F5"
            />
            <Text style={styles.controlLbl}>
              {userPaused ? "Resume" : "Pause"}
            </Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

// ---- Internal: single scrolling group of entries ----------------------

interface GroupProps {
  entries: TickerEntry[];
  onLayoutWidth?: (w: number) => void;
  ariaHidden?: boolean;
}

function TickerGroup({ entries, onLayoutWidth, ariaHidden }: GroupProps) {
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
      {entries.map((entry, i) => (
        <View key={`${entry.id}-${i}`} style={styles.item}>
          <Text
            testID={!ariaHidden ? `dealer-home-live-ticker-entry-${i}` : undefined}
            style={styles.itemText}
            numberOfLines={1}
          >
            {formatEntry(entry)}
          </Text>
          <Text style={styles.itemDot} {...({ "aria-hidden": "true" } as any)}>
            •
          </Text>
        </View>
      ))}
    </View>
  );
}

// Only applied on web — RN style whitelist rejects maskImage silently.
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
  liveBadgeRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  liveDot: {
    width: 7,
    height: 7,
    borderRadius: 999,
    backgroundColor: "#E24C4C",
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
  staticEntry: {
    color: "#F5F5F5",
    fontSize: 14,
    paddingHorizontal: 16,
  },
  track: {
    flexDirection: "row",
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
});
