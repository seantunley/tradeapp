/**
 * Get cover and Give cover for a suspended account (billing hold, admin action): instead of opening the screen, say
 * why and offer to WhatsApp the administrator with a pre-filled enquiry. Everyone else goes straight there. Shared by
 * Home, the desktop header and the phone tab bar.
 */
import { useCallback } from "react";
import { Alert, Linking, Platform } from "react-native";
import { useRouter } from "expo-router";
import { toast } from "@/src/components/feedback/toast";
import { useAuth } from "@/src/context/AuthContext";

const ADMIN_PHONE = "27848819073";

export function useGuardedNavigate() {
  const router = useRouter();
  const { user } = useAuth();
  const isSuspended = user?.active === false;

  return useCallback((target: string, tileLabel: string) => {
    if (!isSuspended) {
      router.push(target as never);
      return;
    }
    const dealership = user?.dealership?.name || user?.company_info?.company_name || "—";
    const userName = user?.name
      || [user?.dealer_info?.first_name, user?.dealer_info?.last_name].filter(Boolean).join(" ")
      || user?.email || "—";
    // The message is built in plain text, then encoded exactly once (double encoding showed "%20" in WhatsApp).
    const waMessage = "Hi TradeAPP Admin,\n\nI'm enquiring about an account suspension.\n"
      + `Dealership: ${dealership}\nUser: ${userName}\n\nPlease assist us to reactivate the account.`;
    const waUrl = `https://wa.me/${ADMIN_PHONE}?text=${encodeURIComponent(waMessage)}`;
    const message = `Your account is currently suspended, so you can't ${tileLabel === "Get Cover" ? "submit new valuations" : "place covers"} right now.\n\n`
      + "Please contact the TradeAPP administrator to resolve this.";
    if (Platform.OS === "web") {
      if (globalThis.confirm?.(`${message}\n\nOpen WhatsApp to message admin now?`)) globalThis.open?.(waUrl, "_blank");
      return;
    }
    Alert.alert("Account suspended", message, [
      { text: "Ignore", style: "cancel" },
      {
        text: "WhatsApp Admin",
        style: "default",
        onPress: async () => {
          try {
            await Linking.openURL(waUrl);
          } catch {
            toast.error("Couldn't open WhatsApp", "Please install WhatsApp or contact +27 84 881 9073 directly.");
          }
        },
      },
    ], { cancelable: true });
  }, [isSuspended, router, user]);
}
