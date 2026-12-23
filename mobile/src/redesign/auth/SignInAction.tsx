/** The sign-in panel's two buttons: mint (primary action) and dark (alternative). The passkey offer after
 * sign-in uses them too, so it looks like the sign-in screen (#1308). */
import React from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import ArrowRight from "lucide-react-native/icons/arrow-right";
import ScanFace from "lucide-react-native/icons/scan-face";
import { body, TYPE } from "../fonts";
import { C } from "../tokens";

export const MINT = "#7bf1c6";

export function SignInAction({ label, disabled, onPress, passkey = false, secondary = passkey, icon = true, testID }: {
  label: string; disabled: boolean; onPress: () => void; passkey?: boolean; secondary?: boolean; icon?: boolean; testID?: string;
}) {
  const ink = secondary ? C.white : disabled ? "#bac8c3" : "#062019";
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }}
      {...(Platform.OS === "web" && !secondary && !disabled ? { dataSet: { signinPrimary: "true" } } : {})}
      testID={testID ?? (passkey ? "login-passkey-button" : "login-submit-button")}
      disabled={disabled} onPress={disabled ? undefined : onPress}
      style={({ pressed }) => [s.button, secondary ? s.secondary : { borderColor: disabled ? "#41554f" : "#9afbd6" },
        (pressed || (secondary && disabled)) && { opacity: 0.68 }]}>
      <LinearGradient style={[s.action, secondary && { minHeight: 42, paddingVertical: 7 }]} start={{ x: 0, y: 0 }} end={{ x: 0.5, y: 1 }}
        colors={secondary ? ["#303538", "#1a1e20"] : disabled ? ["#30463f", "#243831"] : ["#99f8d7", "#60e9b2"]}>
        {passkey && icon && <ScanFace size={27} color={secondary ? MINT : ink} />}
        <Text style={[s.actionText, { color: ink }]}>{label}</Text>
        {!passkey && icon && <View style={s.arrow}><ArrowRight size={22} color={ink} /></View>}
      </LinearGradient>
    </Pressable>
  );
}

const s = StyleSheet.create({
  button: { borderWidth: 1, borderRadius: 10, overflow: "hidden" },
  secondary: { borderColor: "#9ba3a7", borderTopColor: "#dce2e5" },
  action: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 10, minHeight: 46, paddingHorizontal: 36, paddingVertical: 9 },
  actionText: { ...TYPE.textMd, ...body(700), flexShrink: 1, textAlign: "center" },
  arrow: { position: "absolute", right: 14 },
});
