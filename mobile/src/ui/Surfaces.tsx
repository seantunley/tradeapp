/** The refresh's building blocks (look.ts): page, card, pill buttons, eyebrow label, orb and text link. */
import React from "react";
import { ScrollView, Text, View, useWindowDimensions, type StyleProp, type TextStyle, type ViewStyle } from "react-native";
import { Pressable } from "@/src/components/HapticButtons";
import { CARD, GHOST_BUTTON, LIME_BUTTON, LOOK, SPOTLIGHT, orb } from "./look";

/** A page on the spotlight background. It fills the width (never a centred column); wide screens get wider gutters. */
export function Screen({ children, scroll = true, header, testID }: {
  children: React.ReactNode; scroll?: boolean; header?: React.ReactNode; testID?: string;
}) {
  const wide = useWindowDimensions().width >= 768;
  const body = (
    <View style={{ flexGrow: 1, width: "100%", paddingHorizontal: wide ? 32 : 16, paddingTop: 28, paddingBottom: 40, gap: 20 }}>
      {children}
    </View>
  );
  return (
    <View testID={testID} style={[{ flex: 1 }, SPOTLIGHT]}>
      {header}
      {scroll ? <ScrollView contentContainerStyle={{ flexGrow: 1 }}>{body}</ScrollView> : body}
    </View>
  );
}

export function Card({ children, style, testID }: { children: React.ReactNode; style?: StyleProp<ViewStyle>; testID?: string }) {
  return <View testID={testID} style={[CARD, { padding: 24, gap: 16 }, style]}>{children}</View>;
}

export function PillButton({ label, onPress, variant = "primary", testID, accessibilityLabel, style }: {
  label: string; onPress: () => void; variant?: "primary" | "ghost"; testID?: string; accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const primary = variant === "primary";
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label} onPress={onPress}
      style={[{ height: 54, paddingHorizontal: 28, borderRadius: 999, alignItems: "center", justifyContent: "center" },
              primary ? LIME_BUTTON : GHOST_BUTTON, style]}>
      <Text style={{ fontSize: 16, fontWeight: "800", letterSpacing: 0.3, color: primary ? "#000000" : LOOK.ink }}>{label}</Text>
    </Pressable>
  );
}

export function Eyebrow({ children, style }: { children: React.ReactNode; style?: StyleProp<TextStyle> }) {
  return (
    <Text style={[{ fontSize: 11, fontWeight: "700", letterSpacing: 1.2, textTransform: "uppercase", color: LOOK.muted }, style]}>
      {children}
    </Text>
  );
}

export function Orb({ children, size = 48, lime = false, style }: {
  children?: React.ReactNode; size?: number; lime?: boolean; style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[{ width: size, height: size, borderRadius: size / 2, alignItems: "center", justifyContent: "center" },
                  orb(lime), style]}>
      {children}
    </View>
  );
}

/** "My submissions →": a bold text link with a 44 px touch target. */
export function TextLink({ label, onPress, testID }: { label: string; onPress: () => void; testID?: string }) {
  return (
    <Pressable testID={testID} accessibilityRole="link" onPress={onPress} style={{ paddingVertical: 12 }}>
      <Text style={{ color: LOOK.ink, fontSize: 14, fontWeight: "700" }}>{label} →</Text>
    </Pressable>
  );
}

export function H1({ children, size = 44 }: { children: React.ReactNode; size?: number }) {
  return (
    <Text accessibilityRole="header" style={{ color: LOOK.ink, fontSize: size, lineHeight: size * 1.08, fontWeight: "800",
                                              letterSpacing: 0.3 }}>
      {children}
    </Text>
  );
}

export function Sub({ children, size = 15 }: { children: React.ReactNode; size?: number }) {
  return <Text style={{ color: LOOK.muted, fontSize: size, lineHeight: size * 1.55 }}>{children}</Text>;
}
