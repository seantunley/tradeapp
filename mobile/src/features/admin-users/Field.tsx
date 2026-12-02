/** A labelled cockpit text field for the Users & permissions dialogs. */
import React from "react";
import { Text, TextInput, View, type TextInputProps } from "react-native";
import { useAdminUi } from "@/src/features/admin-shell/ui";

export function Field({ label, hint, ...input }: TextInputProps & { label: string; hint?: string }) {
  const { c } = useAdminUi();
  return (
    <View style={{ gap: 4 }}>
      <Text style={{ color: c.textSecondary, fontSize: 12, fontWeight: "600" }}>{label}</Text>
      <TextInput
        placeholderTextColor={c.textSecondary}
        {...input}
        style={{ borderWidth: 1, borderColor: c.border, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8,
          color: c.text, backgroundColor: c.cardElev, fontSize: 14 }}
      />
      {hint ? <Text style={{ color: c.textSecondary, fontSize: 12 }}>{hint}</Text> : null}
    </View>
  );
}
