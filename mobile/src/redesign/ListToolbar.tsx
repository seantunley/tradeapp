import React from "react";
import { StyleSheet, View } from "react-native";

import { NavIcon } from "./NavIcon";
import { C, radius } from "./tokens";
import { Field } from "./ui";

export function ListToolbar({ filters, beforeSearch, search, children, flexibleSearch }: {
  flexibleSearch?: boolean;
  filters?: React.ReactNode; beforeSearch?: React.ReactNode; search: React.ReactNode; children?: React.ReactNode;
}) {
  return (
    <View style={s.toolbar}>
      {filters ? <View style={[s.filters, flexibleSearch && { flexGrow: 0 }]}>{filters}</View> : null}
      <View style={[s.searchAndActions, flexibleSearch && s.flexibleSearch, !!beforeSearch && s.wrappingActions]}>
        {beforeSearch}
        {search}
        {children}
      </View>
    </View>
  );
}

export function ListSearch({ value, onChangeText, placeholder, accessibilityLabel = placeholder, testID, autoFocus, fluid }: {
  value: string; onChangeText: (value: string) => void; placeholder: string; accessibilityLabel?: string; testID?: string; autoFocus?: boolean; fluid?: boolean;
}) {
  return (
    <View style={[s.search, fluid && s.fluidSearch]}>
      <View pointerEvents="none" aria-hidden style={s.icon}><NavIcon name="search" size={16} color={C.sand} /></View>
      <Field value={value} onChangeText={onChangeText} placeholder={placeholder} accessibilityLabel={accessibilityLabel}
        autoCorrect={false} autoFocus={autoFocus} returnKeyType="search" testID={testID} style={s.input} />
    </View>
  );
}

const s = StyleSheet.create({
  toolbar: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, minWidth: 0 },
  filters: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, flexGrow: 1, flexShrink: 1, minWidth: 0 },
  searchAndActions: { flexDirection: "row", alignItems: "center", gap: 8, marginLeft: "auto", maxWidth: "100%" },
  // Let the input shrink beside the layout switch before moving both controls to a new row.
  flexibleSearch: { flexGrow: 1, flexBasis: 300, justifyContent: "flex-end" },
  wrappingActions: { flexWrap: "wrap", justifyContent: "flex-end" },
  search: { width: 300, minWidth: 0, flexShrink: 1, justifyContent: "center" },
  fluidSearch: { width: "100%" },
  icon: { position: "absolute", left: 10, zIndex: 1 },
  input: { minHeight: 36, paddingLeft: 32, paddingRight: 10, paddingVertical: 4, fontSize: 14, borderRadius: radius.nav },
});
