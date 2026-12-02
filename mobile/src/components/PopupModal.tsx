import { Modal, type ModalProps } from "react-native";

import { ToastHost } from "@/src/components/feedback/ToastHost";

/**
 * Every modal in the app: a pop-up that fades in, never a sheet sliding up from the bottom (owner decision,
 * 2 December 2026). Lay it out with `popupBackdrop` and `popupCard` (src/theme/popup.ts). It carries its own toast
 * host, so messages show above it: an Android modal is a window of its own, above the app's.
 */
export function PopupModal({ children, ...props }: ModalProps) {
  return (
    <Modal {...props} animationType="fade">
      {children}
      <ToastHost />
    </Modal>
  );
}
