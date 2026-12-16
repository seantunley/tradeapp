import React from "react";
import { Platform, Text, type TextProps } from "react-native";

// A default on the text itself keeps explicit StyleSheet and inline font choices
// in control, including numeric and monospaced values inside admin panels.
const desktopFont = Platform.OS === "web" ? { fontFamily: "AdminSans, system-ui, sans-serif" } : undefined;

export function AdminText({ style, ...props }: TextProps) {
  return <Text {...props} style={[desktopFont, style]} />;
}
