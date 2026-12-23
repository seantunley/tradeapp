import React, { useEffect } from "react";
import { Platform, Text, type TextProps } from "react-native";
import { Asset } from "expo-asset";

// A default on the text itself keeps explicit StyleSheet and inline font choices
// in control, including numeric and monospaced values inside admin panels.
const desktopFont = Platform.OS === "web" ? { fontFamily: "AdminSans, system-ui, sans-serif" } : undefined;

/** The admin typeface, focus ring and scrollbars, for a page whose root is `nativeID="trade-admin"`. */
export function useAdminFace(focus: string, scrollbar: string) {
  useEffect(() => {
    if (typeof document === "undefined") return;
    const face = document.createElement("style");
    const url = Asset.fromModule(require("../../../assets/fonts/schibsted-grotesk-latin.woff2")).uri;
    face.textContent = `@font-face{font-family:AdminSans;src:url("${url}") format("woff2");font-weight:400 900;font-display:swap}
      #trade-admin :focus-visible { outline:2px solid ${focus};outline-offset:-2px }
      #trade-admin * { scrollbar-width:thin; scrollbar-color:${scrollbar} transparent }`;
    document.head.appendChild(face);
    return () => face.remove();
  }, [focus, scrollbar]);
}

export function AdminText({ style, ...props }: TextProps) {
  return <Text {...props} style={[desktopFont, style]} />;
}
