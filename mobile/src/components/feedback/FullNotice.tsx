/** A whole screen that says why there is nothing to show, with what to do about it. Works before anyone is signed in. */
import React from "react";
import { Pressable, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { useThemeColors } from "@/src/theme/ThemeContext";

type Action = { label: string; onPress: () => void; testID: string; disabled?: boolean };

export function FullNotice({ title, text, action, other, testID }: {
  title: string; text: string; action: Action; other?: Action; testID: string;
}) {
  const c = useThemeColors();
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }}>
      <View style={{ padding: 24, paddingTop: 48, gap: 12, alignItems: "flex-start" }} testID={testID}>
        <Text accessibilityRole="header" style={{ color: c.text, fontSize: 20, fontWeight: "600" }}>{title}</Text>
        <Text accessibilityRole="alert" style={{ color: c.textSecondary, fontSize: 15, lineHeight: 22 }}>{text}</Text>
        <Pressable onPress={action.onPress} disabled={action.disabled} accessibilityRole="button" testID={action.testID}
          accessibilityState={{ disabled: !!action.disabled }}
          style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 20, borderRadius: 10, backgroundColor: c.primary, opacity: action.disabled ? 0.6 : 1 }}>
          <Text style={{ color: c.onPrimary, fontSize: 16, fontWeight: "600" }}>{action.label}</Text>
        </Pressable>
        {other ? (
          <Pressable onPress={other.onPress} accessibilityRole="button" testID={other.testID} style={{ minHeight: 44, justifyContent: "center" }}>
            <Text style={{ color: c.text, fontSize: 15, textDecorationLine: "underline" }}>{other.label}</Text>
          </Pressable>
        ) : null}
      </View>
    </SafeAreaView>
  );
}
