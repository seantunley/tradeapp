/** A labelled text field for the cockpit's pop-ups. */
import React from "react";
import { Text, TextInput, View, type TextInputProps } from "react-native";
import { useAdminUi } from "@/src/features/admin-shell/ui";

export function Field({ label, hint, ...input }: TextInputProps & { label: string; hint?: string }) {
  const { c } = useAdminUi();
  return (
    <View style={{ gap: 4 }}>
      <Text style={{ color: c.textSecondary, fontSize: 12, fontWeight: "600" }}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        placeholderTextColor={c.textDisabled}
        {...input}
        style={{ borderWidth: 1, borderColor: c.border, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8,
          minHeight: input.multiline ? 72 : 38, textAlignVertical: input.multiline ? "top" : undefined,
          color: c.text, backgroundColor: c.inputBg, fontSize: 14 }}
      />
      {hint ? <Text style={{ color: c.textSecondary, fontSize: 12 }}>{hint}</Text> : null}
    </View>
  );
}
