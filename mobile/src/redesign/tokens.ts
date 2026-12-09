/**
 * Dealer portal design tokens: the Car Feed design system (#474, #476), taken from the prototype's own CSS
 * (docs/design/prototype-car-feed/styles.css `:root`, desktop.css) and DESIGN.md. The prototype has one mode, dark,
 * so the redesign is dark whatever the app's theme setting says.
 */
import { Platform, useWindowDimensions } from "react-native";

/** The palette (`:root`). White is the only control colour; amber, green and red are status only. */
export const C = {
  void: "#0A0A0A",
  ink: "#121316",
  slate: "#1E2026",
  mist: "#2A2F39",
  fog: "#5A6472",
  dusk: "#8B857E",
  sand: "#C7B9A6",
  paper: "#E9E4DC",
  white: "#FFFFFF",
  amber: "#FFB86B",
  green: "#7FD8A4",
  red: "#FF6B6B",
  /** Brand lime: inside the logo only. */
  lime: "#B6FF00",
  /** Desktop table heads and the darker strip under a block (desktop.css #0F1013). */
  head: "#0F1013",
  /** Tinted callouts: 12% amber (default), 12% green (ok). */
  amberTint: "rgba(255,184,107,0.12)",
  greenTint: "rgba(127,216,164,0.12)",
  /** Translucent void behind controls over a photo, the sheet's veil, and the white hover washes. */
  overPhoto: "rgba(10,10,10,0.55)",
  veil: "rgba(10,10,10,0.6)",
  wash: "rgba(255,255,255,0.08)",
  washGlyph: "rgba(255,255,255,0.14)",
} as const;

/**
 * The names the redesign screens already use, pointed at the Car Feed palette so every screen keeps working until it
 * is rebuilt (#477–#485). New code reads `C` directly.
 */
const LEGACY = {
  bg: C.void,
  surface: C.ink,
  text: C.white,
  text70: C.sand,
  text65: C.sand,
  muted: C.sand,
  divider: C.mist,
  accent: C.white,
  accentPressed: C.sand,
  onAccent: C.void,
  accentTint: C.white,
  accentTagText: C.void,
  accentLink: C.white,
  selected: C.slate,
  accentWash: C.greenTint,
  neutralTint: C.mist,
  neutralText: C.white,
  rowLine: C.mist,
  warning: C.amber,
  danger: C.red,
  /** Mileage bands: very low, low, average, high, very high (status hues only). */
  mileage: [C.green, C.green, C.sand, C.amber, C.red] as const,
};

type Widen<T> = { [K in keyof T]: T[K] extends string ? string : T[K] };
export type Tokens = Widen<typeof LEGACY & typeof C> & { mode: "dark" };

const TOKENS: Tokens = { ...C, ...LEGACY, mode: "dark" };

/** The prototype is dark only: the mode is accepted for old callers and ignored. */
export const tokens = (_mode?: unknown): Tokens => TOKENS;

export function useTokens(): Tokens {
  return TOKENS;
}

/** Radii (DESIGN.md `rounded`). Phone fields and callouts are 14; desktop compacts them to 10 (desktop.css). */
export const radius = {
  bar: 2, barThick: 3, plate: 5, focus: 6, nav: 8, thumb: 10, thumbLg: 12, field: 14, tile: 20, panel: 24, pill: 999,
  /** Desktop blocks, tables, dialogs and media (desktop.css). */
  block: 14,
  /** Old names, still read by screens not yet rebuilt. */
  button: 999, input: 14, card: 14,
} as const;

/** Strokes: 1.5 on controls, 1 on hairlines. */
export const stroke = { control: 1.5, hair: 1 } as const;

/**
 * Layout (styles.css, desktop.css). Desktop starts at 960. The top bar is 56 high (desktop.css sets --bar:56px; DESIGN.md
 * still says 64) and the phone tab bar 72 plus the safe area. Gutters are 18 on the phone and 40 on desktop.
 * The desktop page is a 1600 px column, centred (owner's exception of 7 Dec 2026, issue #476, as in the prototype; see gutterFor):
 * every page fills it from its left gutter, and narrow
 * content stops short on the right.
 */
/** The desktop column: the prototype's `--col`. Wider windows grow the side gutters instead of the content. */
export const COLUMN_MAX = 1600;
export const LAYOUT = { deskFrom: 960, bar: 56, tab: 72, gutter: 18, gutterDesk: 40, pageTop: 28, pageBottom: 20 } as const;

/** Old name: the bar's side padding and the desktop breakpoint. */
export const COLUMN = { barPadX: LAYOUT.gutterDesk, wideFrom: LAYOUT.deskFrom } as const;

/** Where the dealer web chrome switches to desktop: 960 for the redesign, 1024 for the classic screens (unchanged). */
export const dealerWideFrom = (redesign: boolean) => (redesign ? LAYOUT.deskFrom : 1024);

/** The desktop layout: the web, 960 wide and up. */
export const isDesk = (width: number, os: string = Platform.OS) => os === "web" && width >= LAYOUT.deskFrom;

/** The desktop rail narrows with the window so the main column never gets squeezed (desktop.css Home: 380, 300 under
 * 1360, 260 under 1100). */
export const railWidth = (windowWidth: number) => (windowWidth >= 1360 ? 380 : windowWidth >= 1100 ? 300 : 260);

/** True on the desktop layout (web, 960 wide and up). */
export function useDesk(): boolean {
  return isDesk(useWindowDimensions().width);
}

/**
 * The desktop side gutter (prototype desktop.css: `--gut: max(0, (100vw - var(--col)) / 2) + 40px`, `--col: 1600px`): 40 up to
 * a 1600 window, then it grows by half of what is beyond 1600 on each side, so the content stays in a 1600 column, centred
 * (owner's exception to the full-width rule, 7 Dec 2026, issue #476; restored in #756). The top bar and every page use it, so
 * they line up, and the scroll bar stays at the window's edge. Phones and non-desktop widths keep the 18 px gutter.
 */
/** The desktop gutter for a window this wide (the one calculation; the hook and gutterFor both use it). */
export const deskGutter = (width: number): number => Math.max(0, (width - COLUMN_MAX) / 2) + LAYOUT.gutterDesk;
export function gutterFor(width: number, os: string = Platform.OS): number {
  return isDesk(width, os) ? deskGutter(width) : LAYOUT.gutter;
}
/** The desktop gutter for a desktop-only layout (a screen that only builds its desktop layout when `desk`). It is the OUTER
 *  frame's offset only: a card inside the frame keeps its own fixed inner offset (LAYOUT.gutterDesk), since the card is
 *  already inside the column. */
export function useDeskGutter(): number {
  return deskGutter(useWindowDimensions().width);
}

/** Easing and durations (DESIGN.md Motion). */
export const MOTION = { ease: [0.16, 1, 0.3, 1] as const, state: 200, veil: 250, sheet: 350, zoom: 600 } as const;
