/**
 * Small pieces in the redesign's style (docs/design/README.md): hairline cards with radius.md, lime only as fills
 * and markers (text on lime is onLime), uppercase eyebrows, tabular money. Shared by the desktop and phone layouts.
 */
import React, { useMemo } from "react";
import { ActivityIndicator, StyleSheet, Text, TextInput, View, type StyleProp, type TextInputProps, type ViewStyle } from "react-native";
import { Pressable } from "@/src/components/HapticButtons";
import { numberStyle, radius, type as T, useThemeColors, type Palette } from "@/src/theme";

export function useTradeStyles() {
  const c = useThemeColors();
  return useMemo(() => makeStyles(c), [c]);
}

const makeStyles = (c: Palette) => StyleSheet.create({
  muted: { color: c.textSecondary },
  eyebrow: { ...T.eyebrow, color: c.textSecondary },
  h2: { fontSize: 26, fontWeight: "800", letterSpacing: 0.2, color: c.text },
  money: { ...numberStyle, fontWeight: "800", color: c.text },
  card: { borderWidth: StyleSheet.hairlineWidth, borderColor: c.border, borderRadius: radius.md, backgroundColor: c.card },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: c.border },
  tag: { flexDirection: "row", alignItems: "center", paddingHorizontal: 8, paddingVertical: 3, borderRadius: radius.pill },
  tagText: { fontSize: 11, fontWeight: "700", letterSpacing: 0.6, textTransform: "uppercase" },
  btn: { minHeight: 44, paddingHorizontal: 16, borderRadius: radius.md, alignItems: "center", justifyContent: "center", flexDirection: "row", gap: 8 },
  btnText: { fontSize: 15, fontWeight: "700" },
});

export function Tag({ label, accent }: { label: string; accent?: boolean }) {
  const s = useTradeStyles();
  const c = useThemeColors();
  return (
    <View style={[s.tag, accent ? { backgroundColor: c.lime } : { borderWidth: StyleSheet.hairlineWidth, borderColor: c.border }]}>
      <Text style={[s.tagText, { color: accent ? c.onLime : c.textSecondary }]}>{label}</Text>
    </View>
  );
}

type BtnProps = {
  label: string; onPress: () => void; disabled?: boolean; loading?: boolean; testID?: string;
  style?: StyleProp<ViewStyle>; accessibilityLabel?: string;
};

/** Lime fill; one step darker while pressed. */
export function PrimaryButton({ label, onPress, disabled, loading, testID, style, accessibilityLabel }: BtnProps) {
  const s = useTradeStyles();
  const c = useThemeColors();
  return (
    <Pressable testID={testID} onPress={onPress} disabled={disabled || loading} accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label} accessibilityState={{ disabled: !!(disabled || loading) }}
      style={({ pressed }) => [s.btn, { minHeight: 48, backgroundColor: pressed ? c.limePressed : c.lime, opacity: disabled ? 0.45 : 1 }, style]}>
      {loading ? <ActivityIndicator color={c.onLime} /> : <Text style={[s.btnText, { color: c.onLime }]}>{label}</Text>}
    </Pressable>
  );
}

/** Hairline outline; a light text tint while pressed. */
export function SecondaryButton({ label, onPress, disabled, testID, style, accessibilityLabel }: BtnProps) {
  const s = useTradeStyles();
  const c = useThemeColors();
  return (
    <Pressable testID={testID} onPress={onPress} disabled={disabled} accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      style={({ pressed }) => [s.btn, { borderWidth: 1, borderColor: c.border, backgroundColor: pressed ? c.cardElev : "transparent", opacity: disabled ? 0.45 : 1 }, style]}>
      <Text style={[s.btnText, { color: c.text }]}>{label}</Text>
    </Pressable>
  );
}

/** A labelled text box (44px; 48 on phone forms via `tall`). */
export function TradeInput({ label, mono, tall, style, ...input }: TextInputProps & { label: string; mono?: boolean; tall?: boolean }) {
  const s = useTradeStyles();
  const c = useThemeColors();
  return (
    <View style={[{ gap: 6 }, style as StyleProp<ViewStyle>]}>
      <Text style={s.eyebrow}>{label}</Text>
      <TextInput placeholderTextColor={c.textDisabled} {...input}
        style={{ minHeight: tall ? 48 : 44, borderWidth: 1, borderColor: c.border, borderRadius: radius.sm, paddingHorizontal: 12, color: c.text, fontSize: 15, fontFamily: mono ? "monospace" : undefined }} />
    </View>
  );
}

/** Text with a lime underline. */
export function GhostButton({ label, onPress, testID, accessibilityLabel }: BtnProps) {
  const c = useThemeColors();
  return (
    <Pressable testID={testID} onPress={onPress} accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label}
      hitSlop={8} style={{ minHeight: 32, justifyContent: "center" }}>
      <Text style={{ fontSize: 13, fontWeight: "600", color: c.text, textDecorationLine: "underline", textDecorationColor: c.lime }}>{label}</Text>
    </Pressable>
  );
}
