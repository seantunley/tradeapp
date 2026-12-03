import { KeyboardAvoidingView, Platform } from "react-native";
import { PopupModal } from "@/src/components/PopupModal";
import { webDesktopStyles } from "@/src/features/profile/styles";
import { DeleteAccountModal } from "@/src/features/profile/DeleteAccountModal";
import { InvoiceDetailsSheet } from "@/src/features/profile/sections/InvoiceDetailsSheet";
import { InvoiceDetailsCard } from "@/src/features/profile/sections/InvoiceDetailsCard";
import type { ProfileVM } from "@/src/features/profile/useProfile";

/** The Profile screen's two editors: delete my account (password and a reason) and the company invoice details. */
export function ProfileModals({ view }: { view: ProfileVM }) {
  const { styles, isDesktopDealer, colors, setInvoiceOpen, setDeleteAccountOpen, deleteAccountOpen, logout, router, invoiceOpen } = view;
  return (
    <>
      <DeleteAccountModal
        visible={deleteAccountOpen}
        onClose={() => setDeleteAccountOpen(false)}
        onDeleted={async () => {
          setDeleteAccountOpen(false);
          await logout();
          router.replace("/(auth)/login" as any);
        }}
        colors={colors}
      />
      {/* Company Invoice Details editor — modal so we don't blow up
          the profile scroll surface for the many dealers who won't
          need this every session. */}
      <PopupModal
        visible={invoiceOpen}
        transparent
        animationType={isDesktopDealer ? "fade" : "slide"}
        onRequestClose={() => setInvoiceOpen(false)}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === "ios" ? "padding" : undefined}
          style={isDesktopDealer ? webDesktopStyles.invoiceModalBackdrop : styles.modalBackdrop}
        >
          {/* Web desktop: a centred card with 2-column field groups; otherwise a sheet. Same state and handler. */}
          {isDesktopDealer ? <InvoiceDetailsCard view={view} /> : <InvoiceDetailsSheet view={view} />}
        </KeyboardAvoidingView>
      </PopupModal>
    </>
  );
}
