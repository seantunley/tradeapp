/**
 * The design system's pieces (prototype _ds/styles.css with the handoff's overrides), measured from the prototype:
 * tag 23.05 high, button 32.39, card radius 12, inputs square. Hover: primary → accent-pressed, secondary → 7% tint.
 */
import React, { useState } from "react";
import { Eye, EyeOff } from "lucide-react-native";
import { Pressable, StyleSheet, Text, TextInput, View, type StyleProp, type TextInputProps, type TextStyle, type ViewStyle } from "react-native";

import { body, heading } from "./fonts";
import { radius, useTokens } from "./tokens";

export function Tag({ label, tone = "accent", style }: { label: string; tone?: "accent" | "neutral"; style?: StyleProp<ViewStyle> }) {
  const t = useTokens();
  const accent = tone === "accent";
  return (
    <View style={[s.tag, { backgroundColor: accent ? t.accentTint : t.neutralTint }, style]}>
      <Text style={[s.tagText, { color: accent ? t.accentTagText : t.neutralText }]}>{label}</Text>
    </View>
  );
}

/** Small uppercase label above a section ("3 COVERS FROM DEALERS, HIGHEST FIRST"). */
export function Label({ children, accent, size = 11, style }: { children: React.ReactNode; accent?: boolean; size?: number; style?: StyleProp<TextStyle> }) {
  const t = useTokens();
  return <Text style={[body(600), { fontSize: size, letterSpacing: size * 0.1, textTransform: "uppercase", color: accent ? t.accentLink : t.muted }, style]}>{children}</Text>;
}

/** A hairline-bordered card (the prototype's "blueprint"). */
export function Card({ children, style, selected }: { children: React.ReactNode; style?: StyleProp<ViewStyle>; selected?: boolean }) {
  const t = useTokens();
  return (
    <View style={[{ borderWidth: 1, borderRadius: 12, borderColor: selected ? t.text : t.divider, backgroundColor: selected ? t.selected : "transparent" }, style]}>
      {children}
    </View>
  );
}

type BtnProps = {
  /** Text, or several pieces drawn 6px apart as the prototype's buttons draw "Accept cover ·" and the price. */
  label: React.ReactNode | string[];
  onPress?: () => void;
  kind?: "primary" | "secondary" | "ghost";
  disabled?: boolean;
  /** Font size: 14 by default (`.btn`). */
  size?: number;
  style?: StyleProp<ViewStyle>;
  textStyle?: StyleProp<TextStyle>;
  /** Selected secondary button: accent fill. */
  on?: boolean;
  testID?: string;
  accessibilityLabel?: string;
};

export function Btn({ label, onPress, kind = "secondary", disabled, size = 14, style, textStyle, on, testID, accessibilityLabel }: BtnProps) {
  const t = useTokens();
  const filled = kind === "primary" || on;
  return (
    <Pressable
      onPress={disabled ? undefined : onPress}
      disabled={disabled}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: !!disabled }}
      style={({ hovered }: any) => [
        s.btn,
        kind === "ghost" ? s.ghost : null,
        {
          borderColor: kind === "primary" ? t.accent : kind === "ghost" ? "transparent" : t.divider,
          backgroundColor: filled
            ? hovered && !disabled ? t.accentPressed : t.accent
            : hovered && !disabled && kind === "secondary" ? (t.mode === "dark" ? "rgba(244,244,242,0.07)" : "rgba(12,12,12,0.07)") : "transparent",
          opacity: disabled ? 0.45 : 1,
        },
        style,
      ]}
    >
      {typeof label === "string" || Array.isArray(label)
        ? (Array.isArray(label) ? label : [label]).map((piece, i) => (
          <Text
            key={i}
            style={[
              heading(600),
              { fontSize: size, lineHeight: size * 1.2, color: filled ? t.onAccent : t.text },
              kind === "ghost" ? { textDecorationLine: "underline", textDecorationColor: t.accent } : null,
              textStyle,
            ]}
          >
            {piece}
          </Text>
        ))
        : label}
    </Pressable>
  );
}

type FieldProps = TextInputProps & { style?: StyleProp<TextStyle>; ref?: React.Ref<TextInput> };

/** A text field (`.input`): surface fill, hairline border, square corners as in the prototype. `ref` reaches the input. */
export function Field(props: FieldProps) {
  const t = useTokens();
  return (
    <TextInput
      placeholderTextColor={t.muted}
      {...props}
      style={[body(400), s.input, { backgroundColor: t.surface, borderColor: t.divider, color: t.text }, props.style]}
    />
  );
}

/** A password Field with an eye button: hidden until the person chooses to see what they typed. The crossed-out eye
 *  hides it again. */
export function PasswordField({ testID, style, ...props }: FieldProps) {
  const t = useTokens();
  const [shown, setShown] = useState(false);
  const Icon = shown ? EyeOff : Eye;
  return (
    <View style={{ justifyContent: "center" }}>
      <Field autoCapitalize="none" autoCorrect={false} {...props} secureTextEntry={!shown} testID={testID}
        style={[style, { paddingRight: 48 }]} />
      <Pressable onPress={() => setShown((v) => !v)} hitSlop={10} accessibilityRole="button"
        accessibilityLabel={shown ? "Hide password" : "Show password"} testID={testID ? `${testID}-toggle` : undefined}
        style={{ position: "absolute", right: 10, padding: 6 }}>
        <Icon size={20} color={t.muted} />
      </Pressable>
    </View>
  );
}

/** Two or more joined options (`.seg`), the chosen one filled with the accent. */
export function Seg({ options, value, onChange, size = 15, testID }: {
  options: { key: string; label: string }[]; value: string | null; onChange: (k: string) => void; size?: number; testID?: string;
}) {
  const t = useTokens();
  return (
    <View style={[s.seg, { borderColor: t.divider }]} testID={testID}>
      {options.map((o, i) => {
        const on = o.key === value;
        return (
          <Pressable
            key={o.key}
            onPress={() => onChange(o.key)}
            testID={testID ? `${testID}-${o.key}` : undefined}
            accessibilityRole="button"
            accessibilityState={{ selected: on }}
            style={[s.segOpt, i > 0 && { borderLeftWidth: 1, borderLeftColor: t.divider }, { backgroundColor: on ? t.accent : "transparent" }]}
          >
            <Text style={[heading(600), { fontSize: size, color: on ? t.onAccent : t.text }]}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const s = StyleSheet.create({
  tag: { alignSelf: "flex-start", borderRadius: radius.pill, paddingVertical: 3, paddingHorizontal: 10 },
  tagText: { ...body(400), fontSize: 11, lineHeight: 17.05, letterSpacing: 0.22 },
  btn: { borderWidth: 1, borderRadius: radius.button, paddingVertical: 6.8, paddingHorizontal: 12.24, alignItems: "center", justifyContent: "center", flexDirection: "row", gap: 6 },
  ghost: { paddingHorizontal: 3.4 },
  input: { minHeight: 36, paddingVertical: 6, paddingHorizontal: 10, fontSize: 14, borderWidth: 1, borderRadius: 0 },
  seg: { flexDirection: "row", borderWidth: 1, borderRadius: radius.button, overflow: "hidden" },
  segOpt: { flex: 1, padding: 10, alignItems: "center", justifyContent: "center" },
});
