/** Small pieces the notification screens share: an on/off switch, a key-value cell, notes and a chip. */
import React from "react";
import { Platform, Pressable, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { useAdminUi } from "@/src/features/admin-shell/ui";

export const MONO = Platform.select({ web: "ui-monospace, SFMono-Regular, Menlo, monospace", ios: "Menlo", default: "monospace" });

/** The design's switch: 36 by 20, green when on. */
export function Toggle({ value, onChange, disabled, label, testID }: {
  value: boolean; onChange: (next: boolean) => void; disabled?: boolean; label: string; testID?: string;
}) {
  const { c } = useAdminUi();
  return (
    <Pressable testID={testID} accessibilityRole="switch" accessibilityLabel={label}
      accessibilityState={{ checked: value, disabled: !!disabled }} disabled={disabled} onPress={() => onChange(!value)}
      style={{ width: 36, height: 20, borderRadius: 999, backgroundColor: value ? c.ok : c.border, opacity: disabled ? 0.45 : 1,
        justifyContent: "center", flexShrink: 0 }}>
      <View style={{ position: "absolute", top: 3, left: value ? 19 : 3, width: 14, height: 14, borderRadius: 7,
        backgroundColor: value ? "#111111" : c.textSecondary }} />
    </Pressable>
  );
}

/** One label and value in a provider's details. */
export function KV({ label, children, mono, testID }: { label: string; children: React.ReactNode; mono?: boolean; testID?: string }) {
  const { c } = useAdminUi();
  return (
    <View testID={testID} style={{ flexBasis: "45%", flexGrow: 1, minWidth: 150, gap: 3 }}>
      <Text style={{ color: c.textDisabled, fontSize: 12 }}>{label}</Text>
      {typeof children === "string" ? (
        <Text style={{ color: c.text, fontSize: mono ? 12.5 : 14, fontFamily: mono ? MONO : undefined }}>{children}</Text>
      ) : children}
    </View>
  );
}

/** A quiet note: blue for information, amber for a warning, dashed for a standing rule. */
export function Note({ tone = "info", children, action, testID, style }: {
  tone?: "info" | "warn" | "dashed"; children: React.ReactNode; action?: React.ReactNode; testID?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const { c } = useAdminUi();
  const look: ViewStyle = tone === "dashed"
    ? { borderWidth: 1, borderStyle: "dashed", borderColor: c.border, paddingHorizontal: 14, paddingVertical: 12, borderRadius: 10 }
    : { backgroundColor: tone === "warn" ? "rgba(251,191,36,0.08)" : "rgba(96,165,250,0.08)", paddingHorizontal: 12,
      paddingVertical: 10, borderRadius: 8 };
  return (
    <View testID={testID} style={[{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 12 }, look, style]}>
      <Text style={{ color: c.textSecondary, fontSize: tone === "dashed" ? 14 : 13, lineHeight: tone === "dashed" ? 20 : 19, flex: 1, minWidth: 200 }}>
        {children}
      </Text>
      {action}
    </View>
  );
}

/** A filter chip. */
export function Chip({ label, on, onPress, testID }: { label: string; on: boolean; onPress: () => void; testID?: string }) {
  const { c } = useAdminUi();
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityState={{ selected: on }} onPress={onPress}
      style={{ paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999, borderWidth: 1,
        borderColor: on ? c.text : c.border }}>
      <Text style={{ color: on ? c.text : c.textSecondary, fontSize: 12.5 }}>{label}</Text>
    </Pressable>
  );
}
