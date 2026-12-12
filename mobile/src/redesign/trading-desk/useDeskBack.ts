import { useCallback } from "react";
import { BackHandler, Platform } from "react-native";
import { useFocusEffect, useRouter } from "expo-router";

/** Native history tabs normally return to Home. Desk links return to the worklist instead. */
export function useDeskBack(fromDesk: boolean) {
  const router = useRouter();
  const backToDesk = useCallback(() => {
    if (Platform.OS === "web" && router.canGoBack()) router.back();
    else router.navigate("/trading-desk" as never);
  }, [router]);
  useFocusEffect(useCallback(() => {
    if (!fromDesk || Platform.OS === "web") return;
    const handler = BackHandler.addEventListener("hardwareBackPress", () => { backToDesk(); return true; });
    return () => handler.remove();
  }, [fromDesk, backToDesk]));
  return backToDesk;
}
