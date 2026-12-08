/** A dialog's layer on iOS and Android: a transparent Modal (its own window; the back button asks to close). The web
 * has its own layer (Layer.web.tsx). */
import React from "react";
import { Modal } from "react-native";

export function Layer({ children, onRequestClose }: { children: React.ReactNode; onRequestClose: () => void }) {
  return (
    <Modal transparent visible onRequestClose={onRequestClose} animationType="none" statusBarTranslucent>
      {children}
    </Modal>
  );
}
