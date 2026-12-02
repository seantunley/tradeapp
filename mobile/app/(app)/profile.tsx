import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, ScrollView, Image, Platform, Modal, TextInput, ActivityIndicator, KeyboardAvoidingView } from "react-native";
import { PopupModal } from "@/src/components/PopupModal";
import { SafeAreaView } from "react-native-safe-area-context";
import { spacing, BRAND } from "@/src/theme";
import BrandLogo from "@/src/components/BrandLogo";
import NotificationPreferencesSection from "@/src/components/profile/NotificationPreferencesSection";
import { Ionicons } from "@expo/vector-icons";
import { webDesktopStyles } from "@/src/features/profile/styles";
import { DeleteAccountModal } from "@/src/features/profile/DeleteAccountModal";
import { useProfile } from "@/src/features/profile/useProfile";
import { InvoiceDetailsSheet } from "@/src/features/profile/sections/InvoiceDetailsSheet";
import { InvoiceDetailsCard } from "@/src/features/profile/sections/InvoiceDetailsCard";
import { ProfilePhone } from "@/src/features/profile/sections/ProfilePhone";
import { ProfileDesktop } from "@/src/features/profile/sections/ProfileDesktop";
import { ProfileLinks } from "@/src/features/profile/sections/ProfileLinks";

export default function Profile() {
  const view = useProfile();
  const {
    user,
    styles,
    tabBarHeight,
    isDesktopDealer,
    colors,
    setInvoiceOpen,
    setDeleteAccountOpen,
    deleteAccountOpen,
    logout,
    router,
    invoiceOpen,
  } = view;
  if (!user) return null;
  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <Text style={styles.headerTitle}>Profile</Text>
          <Text style={styles.brandTag}>{BRAND.name}</Text>
        </View>
        <BrandLogo size="sm" linkToHome />
      </View>
      <ScrollView contentContainerStyle={[styles.scroll, { paddingBottom: tabBarHeight + spacing.md }]}>
        {isDesktopDealer && user.role === "dealer" ? (
          /* ───────────────────────────────────────────────────────
             Desktop dealer refresh (Feb 2026). Mounted ONLY when
             viewport ≥ 1024 px AND the user is a dealer. Native,
             narrow web and admin fall through to the existing
             single-column render below — byte-identical with the
             prior version so no regression surface. All state,
             handlers, data bindings and the shared InvoiceModal /
             DeleteAccountModal below are reused verbatim.
             ─────────────────────────────────────────────────────── */
          <ProfileDesktop view={view} />
        ) : (
          <>
            <ProfilePhone view={view} />
            {user.role === "dealer" ? <ProfileLinks /> : null}
          </>
        )}
      </ScrollView>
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
          {isDesktopDealer ? (
            /* Web-desktop invoice editor — centred ≤640 px card with
               2-column field groups. Shares `invoiceForm` state and
               the `saveInvoiceDetails` handler with the sheet below;
               no new fields, no new validation, no new side-effects. */
            <InvoiceDetailsCard view={view} />
          ) : (
          <InvoiceDetailsSheet view={view} />
          )}
        </KeyboardAvoidingView>
      </PopupModal>
    </SafeAreaView>
  );
}

