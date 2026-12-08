/**
 * A dialog's layer on the web: a fixed full-window layer drawn into the page's body (a portal), above the app. It is
 * not react-native-web's Modal on purpose: that Modal runs its own focus trap and focus restore, which fought the
 * Sheet's (a nested dialog gave the focus to the wrong place). The Sheet owns focus, Tab and Esc (Sheet.tsx).
 */
import React from "react";
import { StyleSheet, View } from "react-native";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { createPortal } = require("react-dom") as { createPortal: (node: React.ReactNode, into: Element) => React.ReactElement };

export function Layer({ children }: { children: React.ReactNode; onRequestClose?: () => void }) {
  if (typeof document === "undefined") return null;
  return createPortal(<View style={s.layer}>{children}</View>, document.body);
}

const s = StyleSheet.create({
  layer: { position: "fixed" as never, top: 0, right: 0, bottom: 0, left: 0, zIndex: 1000 },
});
