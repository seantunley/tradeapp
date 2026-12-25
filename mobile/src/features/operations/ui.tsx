/** Small building blocks shared by the operations views. Colours come from the app theme, so light mode works. */
import React, { useMemo } from "react";
import { Pressable, StyleSheet, Text, View, type ViewStyle } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { radius, spacing, type as typeScale, useThemeColors, type Palette } from "@/src/theme";
import { useFrame } from "@/src/features/admin-shell/CockpitFrame";
import type { Level } from "./model";

export type IconName = React.ComponentProps<typeof Ionicons>["name"];

export const RevealDetails = React.createContext<(target: View) => void>(() => {});

/** When a panel stacks below a long list, bring it into view after a selection. */
export function useDetailsTarget() {
  const target = React.useRef<View>(null);
  const reveal = React.useContext(RevealDetails);
  const { width } = useFrame();
  const show = () => {
    if (width < 1200) requestAnimationFrame(() => {
      if (target.current) reveal(target.current);
    });
  };
  return [target, show] as const;
}

export function useLayout() {
  const { width, framed } = useFrame(); // the room this page has, beside the cockpit menu
  return { width, framed, wide: width >= 1000, compact: width < 600 };
}

function makeStyles(c: Palette, desktop: boolean) {
  const face = desktop ? { fontFamily: 'OperationsSans' } : {};
  return StyleSheet.create({
    card: { backgroundColor: c.card, borderWidth: 1, borderColor: c.border, borderRadius: desktop ? 14 : radius.md },
    cardHead: { paddingHorizontal: desktop ? 21 : spacing.md, paddingTop: desktop ? 18 : 14, paddingBottom: desktop ? 15 : 10, gap: 2 },
    cardBody: { paddingHorizontal: desktop ? 21 : spacing.md, paddingBottom: desktop ? 20 : spacing.md },
    title: { ...typeScale.h3, ...face, ...(desktop && { fontSize: 16, lineHeight: 21, fontWeight: "700" as const, letterSpacing: -.35 }), color: c.text },
    hint: { ...typeScale.small, ...face, color: c.textSecondary, lineHeight: desktop ? 20 : 18 },
    body: { ...typeScale.body, ...face, fontSize: desktop ? 13 : 14, color: c.text },
    bodyStrong: { ...typeScale.bodyStrong, ...face, fontSize: desktop ? 13 : 14, color: c.text },
    meta: { ...typeScale.small, ...face, fontSize: 12, color: c.textSecondary, lineHeight: 17 },
    number: { ...face, color: c.text, fontVariant: ["tabular-nums"] },
    row: {
      flexDirection: "row",
      alignItems: "center",
      gap: 12,
      paddingVertical: 11,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: c.borderLight,
    },
    rowFirst: { borderTopWidth: 0 },
    segmented: {
      flexDirection: "row",
      backgroundColor: c.paper,
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: radius.md,
      padding: 3,
      gap: 2,
    },
    segment: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 6,
      minHeight: 32,
      paddingHorizontal: 12,
      borderRadius: radius.sm + 1,
    },
    segmentActive: { backgroundColor: desktop ? c.cardElev : c.primary },
    segmentText: { ...typeScale.smallStrong, ...face, color: c.textSecondary },
    segmentTextActive: { color: desktop ? c.text : c.onPrimary },
    badge: {
      minWidth: 18,
      height: 18,
      paddingHorizontal: 5,
      borderRadius: 9,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: c.danger,
    },
    badgeText: { fontSize: 11, fontWeight: "800", color: c.onDanger, fontVariant: ["tabular-nums"] },
    button: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 6,
      minHeight: 36,
      paddingHorizontal: 14,
      borderRadius: radius.sm + 2,
      borderWidth: 1,
      borderColor: c.borderLight,
    },
    buttonPrimary: { backgroundColor: c.primary, borderColor: c.primary },
    buttonText: { ...typeScale.smallStrong, ...face, ...(desktop && { flexShrink: 1 }), color: c.text },
    buttonTextPrimary: { color: c.onPrimary },
    pressed: { opacity: 0.7 },
    disabled: { opacity: 0.4 },
    track: { height: 4, borderRadius: 2, backgroundColor: c.border, overflow: "hidden" },
  });
}

export type Styles = ReturnType<typeof makeStyles>;

/** A palette forced on part of the console (the NOC wall is always dark), whatever the app's theme. */
export const PaletteOverride = React.createContext<Palette | null>(null);
// The three full-screen walls are outside this provider.
export const DesktopConsole = React.createContext(false);

/**
 * The app is monochrome by design (success is white, warning grey), which makes a console unreadable at a glance.
 * The console alone gets real status colours: green working, amber warning, red failing, blue planned or
 * informational; darker shades on a light background so they keep their contrast.
 */
const STATUS = {
  dark: { success: "#22C55E", warning: "#F59E0B", danger: "#F43F5E", info: "#38BDF8",
    bg: "#101113", card: "#191b1e", cardElev: "#22252a", paper: "#111315", border: "#33373e",
    borderLight: "#414751", textSecondary: "#b1b8c1", textDisabled: "#9098a3", inputBg: "#141619" },
  light: { success: "#15803D", warning: "#B45309", danger: "#C62828", info: "#0369A1" },
};
export type OpsPalette = Palette & { info: string };

function isDark(p: Palette): boolean {
  const hex = p.bg.replace("#", "");
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) || 0);
  return 0.299 * r + 0.587 * g + 0.114 * b < 128;
}

export function useOpsColors(): OpsPalette {
  const themed = useThemeColors();
  const base = React.useContext(PaletteOverride) ?? themed;
  const desktop = React.useContext(DesktopConsole);
  return useMemo(() => {
    const dark = isDark(base);
    const palette = { ...base, ...(dark ? STATUS.dark : STATUS.light) };
    if (!desktop) return palette;
    return dark ? { ...palette, bg: "#0D1013", paper: "#12161A", card: "#171B20", cardElev: "#20262D",
      border: "#2B3037", borderLight: "#323A43", primary: "#88E9B0", onPrimary: "#09251A",
      text: "#F4F6F8", textSecondary: "#A9B4C0", success: "#88E9B0", warning: "#FFBF68",
      danger: "#FF838A", info: "#89BAFF" } : { ...palette, primary: "#126644", onPrimary: "#FFFFFF" };
  }, [base, desktop]);
}

/** `hex` (#RRGGBB) at `alpha` opacity: a status colour as a tint behind a card or pill. */
export function tint(hex: string, alpha: number): string {
  const h = hex.replace("#", "");
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) || 0);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** The colour for a level, and a background tint of it (none: no tint). */
export function useTone() {
  const c = useOpsColors();
  return (level: Level) => {
    const color = level === "down" ? c.danger : level === "warn" ? c.warning : level === "ok" ? c.success : c.textSecondary;
    return { color, bg: level === "none" ? "transparent" : tint(color, level === "ok" ? 0.08 : 0.16) };
  };
}

export function useOpsStyles(): { s: Styles; c: OpsPalette } {
  const c = useOpsColors();
  const desktop = React.useContext(DesktopConsole);
  const s = useMemo(() => makeStyles(c, desktop), [c, desktop]);
  return { s, c };
}

/**
 * Status by shape as well as colour, so it reads without colour vision: a solid dot is working, a red ring is
 * outside its limit, a red square is failing, a faint ring is not monitored.
 */
export function StatusMark({ level, size = 10 }: { level: Level; size?: number }) {
  const c = useOpsColors();
  const base: ViewStyle = { width: size, height: size, borderRadius: size / 2 };
  if (level === "ok") return <View style={[base, { backgroundColor: c.success }]} />;
  if (level === "down") return <View style={[base, { borderRadius: 2, backgroundColor: c.danger }]} />;
  if (level === "warn") return <View style={[base, { borderWidth: Math.max(2, size / 4), borderColor: c.warning }]} />;
  return <View style={[base, { borderWidth: 1.5, borderColor: c.textDisabled }]} />;
}

export function StatusLabel({ level, label }: { level: Level; label: string }) {
  const { s, c } = useOpsStyles();
  const { color, bg } = useTone()(level);
  if (React.useContext(DesktopConsole)) return <DesktopBadge label={label} color={color}/>;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 7, alignSelf: "flex-start", backgroundColor: bg,
      paddingHorizontal: level === "none" ? 0 : 8, paddingVertical: 2, borderRadius: radius.pill }}>
      <StatusMark level={level} size={8} />
      <Text style={[s.meta, { color, fontWeight: "700" }]}>{label}</Text>
    </View>
  );
}

export function DesktopBadge({ label, color }: { label: string; color: string }) {
  const { s } = useOpsStyles();
  return <View style={{ flexDirection: "row", alignSelf: "flex-start", alignItems: "center", gap: 6,
    backgroundColor: tint(color, .11), borderRadius: 6, maxWidth: "100%", paddingHorizontal: 8, paddingVertical: 4 }}>
    <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: color }}/>
    <Text style={[s.meta, { flexShrink: 1, fontSize: 11.5, lineHeight: 16, fontWeight: "600", color }]}>{label}</Text>
  </View>;
}

export function Card({
  title,
  hint,
  right,
  children,
  style,
}: {
  title?: string;
  hint?: string;
  right?: React.ReactNode;
  children?: React.ReactNode;
  style?: ViewStyle;
}) {
  const { s } = useOpsStyles();
  return (
    <View style={[s.card, style]}>
      {title ? (
        <View style={[s.cardHead, { flexDirection: "row", alignItems: "flex-start", gap: 12 }]}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text accessibilityRole="header" style={s.title}>
              {title}
            </Text>
            {hint ? <Text style={s.hint}>{hint}</Text> : null}
          </View>
          {right}
        </View>
      ) : null}
      <View style={[s.cardBody, !title && { paddingTop: spacing.md }]}>{children}</View>
    </View>
  );
}

export function Row({ first, children }: { first?: boolean; children: React.ReactNode }) {
  const { s } = useOpsStyles();
  return <View style={[s.row, first && s.rowFirst]}>{children}</View>;
}

export function Segmented<T extends string | number>({
  options,
  value,
  onChange,
  label,
  stretch,
}: {
  options: { value: T; label: string; badge?: number }[];
  value: T;
  onChange: (value: T) => void;
  label: string;
  stretch?: boolean;
}) {
  const { s } = useOpsStyles();
  return (
    <View
      accessibilityRole="tablist"
      accessibilityLabel={label}
      style={[s.segmented, !stretch && { alignSelf: "flex-start" }]}
    >
      {options.map((o) => {
        const active = o.value === value;
        return (
          <Pressable
            key={String(o.value)}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            onPress={() => onChange(o.value)}
            style={({ pressed }) => [
              s.segment,
              stretch && { flexGrow: 1, paddingHorizontal: 8 },
              active && s.segmentActive,
              pressed && !active && s.pressed,
            ]}
          >
            <Text numberOfLines={1} style={[s.segmentText, active && s.segmentTextActive]}>
              {o.label}
            </Text>
            {o.badge ? (
              <View style={s.badge}>
                <Text style={s.badgeText}>{o.badge}</Text>
              </View>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}

export function Button({
  label,
  onPress,
  icon,
  primary,
  disabled,
  testID,
}: {
  label: string;
  onPress: () => void;
  icon?: IconName;
  primary?: boolean;
  disabled?: boolean;
  testID?: string;
}) {
  const { s, c } = useOpsStyles();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [s.button, primary && s.buttonPrimary, pressed && s.pressed, disabled && s.disabled]}
    >
      {icon ? <Ionicons name={icon} size={15} color={primary ? c.onPrimary : c.text} /> : null}
      <Text style={[s.buttonText, primary && s.buttonTextPrimary]}>{label}</Text>
    </Pressable>
  );
}

export function Meter({ percent, alert }: { percent: number | null; alert?: boolean }) {
  const { s, c } = useOpsStyles();
  if (percent == null) return null;
  const width = (Math.min(100, Math.max(0, percent)) + "%") as `${number}%`;
  return (
    <View style={s.track}>
      <View style={{ height: 4, width, backgroundColor: alert ? c.danger : c.text }} />
    </View>
  );
}

/** A quiet explanation where a list or chart has nothing to show. */
export function Empty({ icon, title, detail }: { icon: IconName; title: string; detail?: string }) {
  const { s, c } = useOpsStyles();
  return (
    <View style={{ flexDirection: "row", gap: 12, alignItems: "flex-start", paddingVertical: 6 }}>
      <Ionicons name={icon} size={18} color={c.textSecondary} style={{ marginTop: 1 }} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={s.body}>{title}</Text>
        {detail ? <Text style={s.hint}>{detail}</Text> : null}
      </View>
    </View>
  );
}
