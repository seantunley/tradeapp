import { Ionicons } from "@expo/vector-icons";
import { useEffect, useReducer, useState, useSyncExternalStore, type ReactNode } from "react";
import { AccessibilityInfo, Animated, Easing, Platform, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { FullWindowOverlay } from "react-native-screens";

import { ToastPills, useToastSwipe } from "@/src/redesign/ToastPill";
import { useThemeColors } from "@/src/theme/ThemeContext";

import { DURATION_MS, subscribeToasts, toast, type Toast, type ToastKind } from "./toast";

// Status colours stay readable on both themes (the palette itself is monochrome).
const ACCENT: Record<ToastKind, string> = { success: "#16A34A", error: "#DC2626", warning: "#D97706", info: "#2563EB" };
const ICON: Record<ToastKind, keyof typeof Ionicons.glyphMap> = {
  success: "checkmark-circle", error: "alert-circle", warning: "warning", info: "information-circle",
};

// A modal on Android is its own window, above the app's: a pop-up mounts its own ToastHost, and only the most
// recently mounted host shows the toasts, so they are never hidden behind a modal and never shown twice.
let hosts: number[] = [];
let nextHost = 1;
const hostListeners = new Set<() => void>();
const notifyHosts = () => hostListeners.forEach((fn) => fn());
const newHostId = () => nextHost++;
const isTop = (id: number) => hosts[hosts.length - 1] === id;

function mountHost(id: number, rerender: () => void): () => void {
  hosts = [...hosts, id];
  hostListeners.add(rerender);
  notifyHosts();
  return () => {
    hosts = hosts.filter((h) => h !== id);
    hostListeners.delete(rerender);
    notifyHosts();
  };
}

// The dealer redesign's look (#476): while a redesign screen is mounted (the dealer layout, the signed-out pages), the
// toasts are the Car Feed's white pill at the top centre. Still one host, so pop-ups and the iOS overlay keep working;
// a count, because the signed-out pages and the dealer layout can overlap for a moment at sign-in and sign-out.
let pillUsers = 0;
const lookListeners = new Set<() => void>();
const changePillUsers = (d: number) => { pillUsers += d; lookListeners.forEach((fn) => fn()); };
const subscribeLook = (fn: () => void) => { lookListeners.add(fn); return () => { lookListeners.delete(fn); }; };

/** While mounted with `on`, every toast takes the redesign's look. Off (the flag off, or not a dealer): no change. */
export function useToastPill(on: boolean) {
  useEffect(() => {
    if (!on) return;
    changePillUsers(1);
    return () => changePillUsers(-1);
  }, [on]);
}

function useIsTopHost(): boolean {
  const [id] = useState(newHostId);
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  useEffect(() => mountHost(id, rerender), [id]);
  return isTop(id);
}

/** The toasts, stacked at the bottom right of the screen, newest at the bottom. Mounted in app/_layout.tsx and
 * inside each pop-up modal. */
export function ToastHost() {
  const [items, setItems] = useState<Toast[]>([]);
  const top = useIsTopHost();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const pill = useSyncExternalStore(subscribeLook, () => pillUsers > 0, () => false);
  useEffect(() => subscribeToasts(setItems), []);
  if (!top || !items.length) return null;
  const stack = pill ? <ToastPills items={items} top={18 + insets.top} /> : (
    <View
      pointerEvents="box-none"
      style={[styles.host, { right: 16 + insets.right, bottom: 16 + insets.bottom, width: Math.min(380, width - 32) },
        Platform.OS === "web" ? ({ position: "fixed", zIndex: 2147483000 } as object) : null]}
    >
      {items.map((t) => <ToastCard key={t.id} item={t} />)}
    </View>
  );
  return Platform.OS === "ios" ? <Overlay>{stack}</Overlay> : stack;
}

// iOS shows modals in their own window too: the overlay window keeps toasts above them.
function Overlay({ children }: { children: ReactNode }) {
  return <FullWindowOverlay>{children}</FullWindowOverlay>;
}

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);
const NATIVE_DRIVER = Platform.OS !== "web";

function ToastCard({ item }: { item: Toast }) {
  const colors = useThemeColors();
  const [held, setHeld] = useState(false);
  const swipe = useToastSwipe(item.id);
  // Swings in from the right with a slight turn (or simply appears when the device asks for reduced motion).
  const [enter] = useState(() => new Animated.Value(0));
  useEffect(() => {
    AccessibilityInfo.isReduceMotionEnabled().then(
      (reduce) => reduce
        ? enter.setValue(1)
        : Animated.timing(enter, { toValue: 1, duration: 320, easing: Easing.out(Easing.back(1.2)), useNativeDriver: NATIVE_DRIVER }).start(),
      () => enter.setValue(1),
    );
  }, [enter]);
  const swing = {
    opacity: enter.interpolate({ inputRange: [0, 0.6, 1], outputRange: [0, 1, 1] }),
    transform: [
      { perspective: 800 },
      { translateX: enter.interpolate({ inputRange: [0, 1], outputRange: [40, 0] }) },
      { rotateY: enter.interpolate({ inputRange: [0, 1], outputRange: ["-18deg", "0deg"] }) },
    ],
  };
  useEffect(() => {
    if (held || swipe.swiping) return;
    const timer = setTimeout(() => toast.dismiss(item.id), DURATION_MS[item.kind]);
    return () => clearTimeout(timer);
  }, [held, swipe.swiping, item.id, item.kind]);
  const accent = ACCENT[item.kind];
  return (
    <View {...swipe.handlers} style={swipe.style}>
    <AnimatedPressable
      testID={`toast-${item.kind}`}
      onHoverIn={() => setHeld(true)}
      onHoverOut={() => setHeld(false)}
      accessibilityRole={item.kind === "error" ? "alert" : "text"}
      accessibilityLiveRegion={item.kind === "error" ? "assertive" : "polite"}
      style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border, borderLeftColor: accent }, swing]}
    >
      <Ionicons name={ICON[item.kind]} size={20} color={accent} style={styles.icon} />
      <View style={styles.body}>
        <Text style={[styles.title, { color: colors.text }]}>{item.title}</Text>
        {item.detail ? <Text style={[styles.detail, { color: colors.text }]}>{item.detail}</Text> : null}
        {item.hint ? <Text style={[styles.detail, { color: colors.textSecondary }]}>{item.hint}</Text> : null}
      </View>
      <Pressable onPress={() => toast.dismiss(item.id)} accessibilityRole="button" accessibilityLabel="Dismiss message"
                 hitSlop={8} style={styles.close}>
        <Ionicons name="close" size={16} color={colors.textSecondary} />
      </Pressable>
    </AnimatedPressable>
    </View>
  );
}

const styles = StyleSheet.create({
  host: { position: "absolute", gap: 8, alignItems: "stretch" },
  card: {
    flexDirection: "row", alignItems: "flex-start", gap: 10, paddingVertical: 12, paddingHorizontal: 12,
    borderRadius: 10, borderWidth: 1, borderLeftWidth: 4,
    shadowColor: "#000", shadowOpacity: 0.18, shadowRadius: 12, shadowOffset: { width: 0, height: 4 }, elevation: 6,
  },
  icon: { marginTop: 1 },
  body: { flex: 1, gap: 3 },
  title: { fontSize: 14, fontWeight: "700" },
  detail: { fontSize: 13, lineHeight: 18 },
  close: { padding: 2 },
});
