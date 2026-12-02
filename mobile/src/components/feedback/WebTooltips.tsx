import { useEffect, useState } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";

import { useThemeColors } from "@/src/theme/ThemeContext";

/**
 * Tooltips for the web, app-wide, from one place: hovering or tabbing to a button that shows only an icon displays
 * its accessibility label (the same words a screen reader reads). Any element can also set its own text with
 * `dataSet={{ tooltip: "…" }}` (shown even when it has visible text); `dataSet={{ tooltipOff: "1" }}` turns it off
 * for an element and everything inside it. Native apps have no hover: their labels go to the screen reader.
 */
const DELAY_MS = 350;
const CLICKABLE = '[role="button"],[role="link"],[role="tab"],[role="switch"],[role="checkbox"],a,button,[data-tooltip]';

type Tip = { label: string; x: number; y: number; below: boolean };

function labelFor(el: Element): string | null {
  if (el.closest('[data-tooltip-off="1"]')) return null;
  const own = el.getAttribute("data-tooltip");
  if (own) return own;
  const label = el.getAttribute("aria-label");
  // Icon fonts draw with private-use characters: a button whose text is only those (or nothing) shows only an icon.
  const text = ((el as HTMLElement).innerText || "").replace(/[-\s]/g, "");
  return label && !text ? label : null;
}

export function WebTooltips() {
  const [tip, setTip] = useState<Tip | null>(null);
  useEffect(() => {
    if (Platform.OS !== "web" || typeof document === "undefined") return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let current: Element | null = null;
    const hide = () => {
      clearTimeout(timer);
      current = null;
      setTip(null);
    };
    const show = (target: EventTarget | null) => {
      const el = target instanceof Element ? target.closest(CLICKABLE) : null;
      if (el === current) return;
      hide();
      const label = el && labelFor(el);
      if (!el || !label) return;
      current = el;
      timer = setTimeout(() => {
        const r = el.getBoundingClientRect();
        const below = r.top < 48; // no room above: show it underneath
        setTip({ label, x: r.left + r.width / 2, y: below ? r.bottom + 8 : r.top - 8, below });
      }, DELAY_MS);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") hide(); };
    const over = (e: Event) => show(e.target);
    const focus = (e: Event) => show(e.target);
    document.addEventListener("pointerover", over);
    document.addEventListener("focusin", focus);
    document.addEventListener("pointerdown", hide, true);
    document.addEventListener("focusout", hide);
    document.addEventListener("scroll", hide, true);
    document.addEventListener("keydown", onKey);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("pointerover", over);
      document.removeEventListener("focusin", focus);
      document.removeEventListener("pointerdown", hide, true);
      document.removeEventListener("focusout", hide);
      document.removeEventListener("scroll", hide, true);
      document.removeEventListener("keydown", onKey);
    };
  }, []);
  const colors = useThemeColors();
  if (!tip) return null;
  const place = { left: tip.x, top: tip.y, transform: tip.below ? "translateX(-50%)" : "translate(-50%, -100%)" };
  return (
    <View pointerEvents="none" role="tooltip" style={[styles.tip, { backgroundColor: colors.text }, place as object]}>
      <Text style={[styles.text, { color: colors.bg }]}>{tip.label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  tip: {
    position: "fixed" as "absolute", zIndex: 2147483001, maxWidth: 280, paddingVertical: 6, paddingHorizontal: 10,
    borderRadius: 6, shadowColor: "#000", shadowOpacity: 0.2, shadowRadius: 8, shadowOffset: { width: 0, height: 2 },
  },
  text: { fontSize: 12, fontWeight: "600", lineHeight: 16 },
});
