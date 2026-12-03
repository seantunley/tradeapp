/**
 * Get cover / Give cover navigation that respects a suspended account: a suspended dealer can't submit or place covers,
 * so the tap explains why and offers to WhatsApp the admin. Shared by the current home and the redesigned one (#193).
 */
import { useCallback } from "react";
import { Alert, Linking, Platform } from "react-native";
import { useRouter } from "expo-router";
import { toast } from "@/src/components/feedback/toast";
import { useAuth } from "@/src/context/AuthContext";

export function useGuardedNavigate() {
  const router = useRouter();
  const { user } = useAuth();
  const isSuspended = user?.active === false;
  return useCallback(
    (target: string, tileLabel: string) => {
      if (!isSuspended) {
        router.push(target as never);
        return;
      }
      const dealership = user?.dealership?.name || user?.company_info?.company_name || "—";
      const userName = user?.name || [user?.dealer_info?.first_name, user?.dealer_info?.last_name].filter(Boolean).join(" ") || user?.email || "—";
      const adminPhone = "27848819073";
      // Plain text first, URL-encoded exactly once (mixing pre-encoded line breaks with encodeURIComponent once
      // double-encoded names, so WhatsApp showed "%20").
      const waMessage =
        "Hi TradeAPP Admin,\n\n" +
        "I'm enquiring about an account suspension.\n" +
        `Dealership: ${dealership}\n` +
        `User: ${userName}\n\n` +
        "Please assist us to reactivate the account.";
      const waUrl = `https://wa.me/${adminPhone}?text=${encodeURIComponent(waMessage)}`;
      const message =
        `Your account is currently suspended, so you can't ${tileLabel === "Get Cover" ? "submit new valuations" : "place covers"} right now.\n\n` +
        `Please contact the TradeAPP administrator to resolve this.`;
      if (Platform.OS === "web") {
        const ok = globalThis.confirm?.(`${message}\n\nOpen WhatsApp to message admin now?`);
        if (ok) globalThis.open?.(waUrl, "_blank");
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
    },
    [isSuspended, router, user],
  );
}
