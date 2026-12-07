/** Skip to content (styles.css `.skip`, #486 acceptance): the dealer layout's first Tab stop on the web. */
import React, { useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";

import { body } from "./fonts";
import { C } from "./tokens";

/** The dealer layout's content area: `main`, and focusable from a script (the skip link) without being a Tab stop. */
export function MainArea({ children, style }: { children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View nativeID={MAIN_ID} role="main" testID="main-content" style={style} {...({ tabIndex: -1 } as object)}>{children}</View>;
}

/** The id of the dealer layout's content area, the Skip to content link's target. */
export const MAIN_ID = "main";

/** Moves the keyboard focus to the content area (it takes focus without being a Tab stop). */
export function focusMain(doc: { getElementById: (id: string) => { focus?: () => void } | null } | undefined = typeof document === "undefined" ? undefined : document) {
  doc?.getElementById(MAIN_ID)?.focus?.();
}

/**
 * `.skip`: the first Tab stop on every dealer page on the web, "Skip to content", out of sight until it has the focus,
 * then a white pill at the top left. It jumps past the top bar to the page.
 */
export function SkipLink() {
  const [shown, setShown] = useState(false);
  if (Platform.OS !== "web") return null;
  return (
    <Pressable role="link" accessibilityLabel="Skip to content" onPress={() => focusMain()} onFocus={() => setShown(true)} onBlur={() => setShown(false)}
      testID="skip-to-content" style={[s.skip, { left: shown ? 16 : -9999 }]}>
      <Text style={[body(600), { fontSize: 16, lineHeight: 24, color: C.void }]}>Skip to content</Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  skip: { position: "absolute", top: 8, zIndex: 200, backgroundColor: C.white, borderRadius: 999, paddingVertical: 10, paddingHorizontal: 16 },
});
