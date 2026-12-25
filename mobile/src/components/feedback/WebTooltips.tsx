import { useEffect, useState } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";

import { useThemeColors } from "@/src/theme/ThemeContext";

/**
 * Tooltips for the web, app-wide, from one place: hovering or tabbing to a button that shows only an icon displays
 * its accessibility label (the same words a screen reader reads). Any element can also set its own text with
 * `dataSet={{ tooltip: "…" }}` (shown even when it has visible text); `dataSet={{ tooltipOff: "1" }}` turns it off
 * for an element and everything inside it; `dataSet={{ tooltipSide: "right" }}` puts the tips of everything inside it
 * to the right (the collapsed menu at the window's left edge, #1551). Native apps have no hover: their labels go to the screen reader.
 *
 * Only a mouse hover or keyboard focus shows one. On a phone a tap focuses the button too, and a tap that changes the
 * screen removed the button before anything hid the tip, which then floated over the next screen ("Close" on Home).
 * So touch and pen never show one, a tap or click hides it, and a button that has left the page never shows one.
 */
const DELAY_MS = 350;
const CLICKABLE = '[role="button"],[role="link"],[role="tab"],[role="switch"],[role="checkbox"],a,button,[data-tooltip]';

const SHIFT = { above: "translate(-50%, -100%)", below: "translateX(-50%)", right: "translateY(-50%)" };

type Tip = { label: string; x: number; y: number; side: keyof typeof SHIFT };

function labelFor(el: Element): string | null {
  if (el.closest('[data-tooltip-off="1"]')) return null;
  const own = el.getAttribute("data-tooltip");
  if (own) return own;
  const label = el.getAttribute("aria-label");
  // Icon fonts draw with private-use characters: a button whose text is only those (or nothing) shows only an icon.
  const text = ((el as HTMLElement).innerText || "").replace(/[-\s]/g, "");
  return label && !text ? label : null;
}

/** Tab to a half-hidden chip or tab and its sideways strip moves until all of it shows: the browser leaves it cut (#1003). */
function reveal(target: EventTarget | null) {
  if (!(target instanceof Element)) return;
  for (let p = target.parentElement; p; p = p.parentElement) {
    if (p.scrollWidth <= p.clientWidth || !/auto|scroll/.test(getComputedStyle(p).overflowX)) continue;
    const el = target.getBoundingClientRect(), strip = p.getBoundingClientRect();
    p.scrollLeft += Math.min(0, el.left - strip.left) || Math.max(0, el.right - strip.right);
    return;
  }
}

export function WebTooltips() {
  const [tip, setTip] = useState<Tip | null>(null);
  useEffect(() => {
    if (Platform.OS !== "web" || typeof document === "undefined") return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let current: Element | null = null;
    let viaKeyboard = false; // the last input was a key (Tab), not a tap or click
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
        if (!el.isConnected) return hide(); // the screen changed meanwhile
        const r = el.getBoundingClientRect();
        if (el.closest('[data-tooltip-side="right"]')) return setTip({ label, x: r.right + 8, y: r.top + r.height / 2, side: "right" });
        const below = r.top < 48; // no room above: show it underneath
        setTip({ label, x: r.left + r.width / 2, y: below ? r.bottom + 8 : r.top - 8, side: below ? "below" : "above" });
      }, DELAY_MS);
    };
    const onKey = (e: KeyboardEvent) => { viaKeyboard = true; if (e.key === "Escape") hide(); };
    const onPointer = () => { viaKeyboard = false; hide(); };
    // Hover with a real mouse only; focus only when it came from the keyboard (a tap focuses the button too).
    const over = (e: Event) => { if ((e as PointerEvent).pointerType === "mouse") show(e.target); };
    const focus = (e: Event) => { if (viaKeyboard) { reveal(e.target); show(e.target); } };
    document.addEventListener("pointerover", over);
    document.addEventListener("focusin", focus);
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("click", hide, true);
    document.addEventListener("focusout", hide);
    document.addEventListener("scroll", hide, true);
    document.addEventListener("keydown", onKey);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("pointerover", over);
      document.removeEventListener("focusin", focus);
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("click", hide, true);
      document.removeEventListener("focusout", hide);
      document.removeEventListener("scroll", hide, true);
      document.removeEventListener("keydown", onKey);
    };
  }, []);
  const colors = useThemeColors();
  if (!tip) return null;
  const place = { left: tip.x, top: tip.y, transform: SHIFT[tip.side] };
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
