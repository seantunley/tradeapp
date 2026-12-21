/**
 * Dealer portal design tokens: the Car Feed design system (#474, #476), taken from the prototype's own CSS
 * (docs/design/prototype-car-feed/styles.css `:root`, desktop.css) and DESIGN.md. The prototype has one mode, dark,
 * so the redesign is dark whatever the app's theme setting says.
 */
import { Platform, useWindowDimensions } from "react-native";
import { TRADEAPP_GREEN } from "@/src/theme/brand";

/** Use for native platform behaviour only. Dealer layouts use useDesk(), including the phone PWA. */
export const nativeApp = () => Platform.OS === "ios" || Platform.OS === "android";

/** Dealer portal palette, including accents for dialog actions. */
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
  sky: "#90CAFF",
  reportGold: "#E9C17B",
  whatsapp: "#25D366",
  brandGreen: TRADEAPP_GREEN,
  brandGreenMuted: "#4AAB8A",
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

export const preferenceColors = {
  highlight: "#91FFDA",
  likedShadow: "#008558",
  silver: "#C4D2D0",
  shadow: "#718785",
  inset: "#1D292B",
  rim: "#57EAB7",
  badge: "#12212d",
} as const;

/** Dealer interaction surfaces. Status badges and NOC tokens deliberately remain separate. */
export const CONTROL = {
  surface: "#242B2D", hover: "#30393B", edge: "#465052",
  selected: C.green, selectedHover: "#96E6B8", selectedText: "#10251B",
  text: "#E4E8E6", inactiveThumb: "#A0ACAD", radius: 10,
} as const;

/** Shared surfaces and status colours for dealer vehicle tables and phone cards. */
export const vehicleColors = {
  highestCover: { surface: ["#21282b", "#19211f"], edge: "#42544d" },
  trustAction: { surface: ["#28271f", "#1c1d1b"], edge: "#736142", text: "#ffe6b1" },
  border: "#464d50",
  divider: "#3b4143",
  rowLine: "#42484b",
  base: "#141718",
  surface: "#191c1d",
  header: "#292d2f",
  headGradient: "linear-gradient(155deg,#33373a,#222527)",
  rowGradient: "linear-gradient(150deg,#1d2021,#141718 75%,#191c1d)",
  cardGradient: "linear-gradient(135deg,#1f2223,#141718)",
  cardBorder: "#40474a",
  button: "#303437",
  buttonBorder: "#606669",
  buttonGradient: "linear-gradient(170deg,#454a4d,#24282a 85%)",
  buttonShadow: "0 4px 8px #0006",
  badge: { green: "#88efbd", dim: "#374b4c", line: "#393d40", white: C.fog, amber: "#513b23" },
  badgeAmberText: "#ffd084",
  feed: C.amber,
  feedUrgent: "#ffb52f",
} as const;

/** Gunmetal surfaces and metallic artwork shared by the dealer dashboard. */
export const HOME = {
  surfaces: {
    normal: ["#202327", "#181a1e", "#121416"],
    dark: ["#36393e", "#25282c", "#202225"],
    mint: ["#96f4c5", "#5bde9c"],
  },
  canvas: "#0b0c0e", panel: "#181a1e", edge: "#3a3e42", light: "#505459", base: "#292c30",
  button: "#4a4d53", buttonLight: "#73777c", buttonBase: "#303339", highlight: "#ceffe3",
  hover: "#688378", hoverLight: "#81a092", muted: "#cdd1d4", hint: "#a7acb1",
  track: "#3c4147", divider: "#383c42", swatch: "#ffffff77",
  panelShadow: "0 3px 7px #0005", dialShadow: "0 4px 12px #000b",
  barBlue: "#74a2dc",
  tiles: {
    get: { face: ["#234d40", "#17352d", "#11221e"], secondary: ["#202e2a", "#151c1b", "#131717"],
      arrow: ["#94ffce", "#45ce95"], inset: "#203e35", light: "#79ecbc" },
    give: { face: ["#2b4662", "#1e3044", "#131e29"], secondary: ["#242d39", "#191f28", "#14181e"],
      arrow: ["#aedfff", "#62b5ff"], inset: "#223344", light: "#91ceff" },
  },
  artShadow: (depth: string) => `drop-shadow(0 2px 0 ${depth}) drop-shadow(0 4px 5px #0009)`,
  actions: {
    get: {
      surface: ["#253b34", "#1b2624", "#131718"], edge: "#45665b", rim: "#6a9f88",
      icon: ["#daffeb", "#94ffcc", "#5de7a6", "#8afbc4"], depth: "#295940",
    },
    give: {
      surface: ["#253547", "#1c242e", "#14171c"], edge: "#465f78", rim: "#7095b6",
      icon: ["#e1f3ff", "#a6d9ff", "#74baff", "#a3d8ff"], depth: "#294967",
    },
    tu: {
      surface: ["#3a3328", "#27241f", "#191715"], edge: "#6d5d45", rim: "#a99269",
      icon: ["#fff3d9", "#ffe0a2", "#f5bf6b", "#ffdb99"], depth: "#624926",
    },
  },
  rim: ["#505459", "#a5a8ad", "#33383c", "#777c80", "#292e32", "#a7aaae", "#45494d"],
  face: "#141619", bezel: "#0b0e10", groove: "#25292d", outline: "#393c40",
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
 * No centred column at any width (owner's standing rule): every page fills the window from its left gutter, and narrow
 * content stops short on the right.
 */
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

/** Easing and durations (DESIGN.md Motion). `reveal`, `revealEase`: an opening section grows slowly on an even curve, so a press is plainly seen (owner, 18 Dec 2026, #1342; was 300 ms on `ease`). */
export const MOTION = { ease: [0.16, 1, 0.3, 1] as const, revealEase: [0.45, 0, 0.2, 1] as const, state: 200, veil: 250, reveal: 600, sheet: 350, zoom: 600 } as const;
