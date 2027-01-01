/**
 * An ⓘ that shows a short explanation: on hover or focus (desktop), on tap (phone). Read out as the button's hint.
 * The estimate tag's (#704: the owner asked for the estimate's explanation in a tooltip); the same look as My offer's.
 *
 * Placement (#711 review): the tooltip is placed from where the ⓘ is on screen. It is never wider than the window
 * less its margins, it is moved sideways to stay inside them (a phone 320 wide, an ⓘ at the right edge of a long tag),
 * and it opens above the ⓘ unless there is no room there, then below.
 */
import React, { createContext, useContext, useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, useWindowDimensions, View, type ViewStyle } from "react-native";

import { ESTIMATE_TAG, estimateLine } from "@/src/features/vehicle/tuAnswer";
import { body, TYPE } from "./fonts";
import { InfoIcon } from "./InfoIcon";
import { C, isDesk, radius } from "./tokens";

const TIP_W = 280, TIP_H = 130, MARGIN = 12, GAP = 8;

/** The page-wide hover label (components/feedback/WebTooltips) shows an icon-only button's accessibility label, which
 *  here would be "About this estimate" on top of the explanation this button shows itself: so it is switched off for the
 *  ⓘ, whose tooltip is the explanation (owner's screenshots, #715). The label is still read out by a screen reader. */
export const NO_LABEL_BUBBLE = { dataSet: { tooltipOff: "1" } } as object;

/** A hovered button is dimmed (public/index.html), and the explanation is drawn inside its ⓘ: kept solid, or the page behind
 *  shows through the words. */
const SOLID = Platform.OS === "web" ? { opacity: 1 } : null;

/** How much the page around an ⓘ is enlarged (the desktop car pages, #1530): the window is measured in its own pixels, the
 *  tooltip drawn in the page's. */
export const PageScale = createContext(1);

/** Where a tooltip goes, relative to its ⓘ: `at` is the ⓘ's box in the window, `win` the window. Pure. */
export function placeTip(at: { x: number; y: number; w: number; h: number }, win: { width: number; height: number },
  tipW = TIP_W, tipH = TIP_H, start = false) {
  const width = Math.max(120, Math.min(tipW, win.width - 2 * MARGIN));
  // centred on the ⓘ (or, `start`, from the ⓘ rightwards), then pulled inside the margins
  const wanted = start ? at.x : at.x + at.w / 2 - width / 2;
  const left = Math.min(Math.max(wanted, MARGIN), Math.max(MARGIN, win.width - width - MARGIN)) - at.x;
  const room = { above: at.y - GAP - MARGIN, below: win.height - (at.y + at.h) - GAP - MARGIN };
  const below = room.above < tipH && room.below >= room.above; // above unless it doesn't fit and below fits better
  return { width, left, below };
}

type Spot = { width: number; left: number; below: boolean };

/** `below`: always opens under the ⓘ, for one at the top edge of a clipped block such as a table heading (#726).
 *  `start`: opens from the ⓘ rightwards, for one near the left edge of a clipped card (the car page's trade value).
 *  `children`: what to press instead of the ⓘ, in its own `style` (the figures above the phone car page's bar). */
export function InfoTip({ label, text, testID, below = false, start = false, style, children }: {
  label: string; text: string; testID?: string; below?: boolean; start?: boolean; style?: ViewStyle; children?: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const scale = useContext(PageScale);
  const screen = useWindowDimensions();
  const win = { width: screen.width / scale, height: screen.height / scale };
  const size = isDesk(screen.width) ? 28 : 44;
  const ref = useRef<View>(null);
  const [spot, setSpot] = useState<Spot>(() => ({ width: Math.min(TIP_W, win.width - 2 * MARGIN), left: -10, below }));
  // In a browser a tap or click focuses (or hovers) the ⓘ before its press arrives: the focus opens the tooltip and
  // that press must not then close it again, or a phone could never open one (#726). The press after it closes it.
  const fromFocus = useRef(false);
  const reveal = () => { fromFocus.current = true; show(); };
  const hide = () => { fromFocus.current = false; setOpen(false); };
  const press = () => {
    if (open && !fromFocus.current) return hide();
    fromFocus.current = false;
    show();
  };
  const show = () => {
    setOpen(true);
    // measured on opening; where it can't be measured (a test, a view not on screen) the safe default stays
    ref.current?.measureInWindow?.((x, y, w, h) => {
      if ([x, y, w, h].every((n) => Number.isFinite(n))) setSpot({ ...placeTip({ x: x / scale, y: y / scale, w: w / scale, h: h / scale }, win, TIP_W, TIP_H, start), ...(below && { below }) });
    });
  };
  return (
    <Pressable ref={ref} accessibilityRole="button" accessibilityLabel={label} accessibilityHint={text} testID={testID}
      {...NO_LABEL_BUBBLE}
      onHoverIn={reveal} onHoverOut={hide} onFocus={reveal} onBlur={hide}
      onPress={press} style={[s.trigger, { minWidth: size, minHeight: size, ...SOLID }, style]}>
      {children ?? <InfoIcon active={open} />}
      {open ? (
        <Text role="tooltip" testID={testID ? `${testID}-text` : undefined}
          style={[s.tip, { width: spot.width, left: spot.left }, spot.below ? { top: "100%", marginTop: GAP } : { bottom: "100%", marginBottom: GAP }, TYPE.textXs, body(400)]}>
          {text}
        </Text>
      ) : null}
    </Pressable>
  );
}

/** The estimate's amber tag, its explanation in the ⓘ beside it (#704). `answered`: TransUnion was asked and had no
 *  price (the default), else it was never asked and the line says so. */
export function EstimateTag({ answered = true, wrap }: { answered?: boolean; wrap?: boolean }) {
  return (
    <View style={[s.row, wrap && s.constrained]} testID="estimate-tag">
      <EstimateBadge />
      <InfoTip label="About this estimate" text={estimateLine(answered)} testID="estimate-info" />
    </View>
  );
}

export function EstimateBadge({ compact = false }: { compact?: boolean }) {
  return (
    <View style={[s.estimateBadge, compact && s.estimateCompact, estimateFinish]}>
      <Text style={s.estimateText}>{compact ? "Estimate" : ESTIMATE_TAG}</Text>
    </View>
  );
}

const estimateFinish = Platform.OS === "web" ? {
  backgroundImage: `linear-gradient(160deg, rgba(255,184,107,0.25), ${C.amberTint} 50%, rgba(255,184,107,0.05))`,
  boxShadow: "inset 0 1px 0 rgba(255,184,107,0.28), 0 2px 6px rgba(0,0,0,0.35)",
} as ViewStyle : null;

const s = StyleSheet.create({
  trigger: { justifyContent: "center", alignItems: "center" },
  row: { flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", zIndex: 2 },
  constrained: { maxWidth: "100%" },
  estimateBadge: { minHeight: 28, flexShrink: 1, justifyContent: "center", paddingHorizontal: 8, paddingVertical: 4,
    backgroundColor: C.slate, borderRadius: radius.nav, borderWidth: 1, borderColor: C.amber },
  estimateCompact: { width: 94, height: 32, alignItems: "center", borderRadius: radius.pill },
  estimateText: { ...body(700), color: C.amber, fontSize: 12, lineHeight: 15 },
  tip: { position: "absolute", zIndex: 10, paddingVertical: 10, paddingHorizontal: 12, borderRadius: 10,
    backgroundColor: C.slate, borderWidth: 1, borderColor: C.mist, color: C.white },
});
