import React from "react";
import { TextInput } from "react-native";
import { useAdminUi } from "../admin-shell/ui";

/** The search field of the Accounts page and its sub-pages. */
export function SearchBox({ value, set, hint }: { value: string; set: (v: string) => void; hint: string }) {
  const { c } = useAdminUi();
  return <TextInput accessibilityLabel={hint} placeholder={hint} placeholderTextColor={c.textSecondary}
    autoCapitalize="none" maxLength={120} value={value} onChangeText={set}
    style={{ color: c.text, backgroundColor: c.bg, padding: 11, borderRadius: 8, borderWidth: 1, borderColor: c.border, fontSize: 13 }} />;
}
