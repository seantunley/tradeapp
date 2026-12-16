import { Platform, useWindowDimensions } from "react-native";

// A UI rule only. The server still checks the administrator's permissions on every request.
// Use the screen's short edge for landscape and phones requesting a desktop site.
// Browser tabs and standalone PWAs use the same check, regardless of motion settings.
export function supportsNocLayout(width: number, height: number, agent = "", mobile = false) {
  if (mobile || /iPhone|iPod|Windows Phone|Android.*Mobile/i.test(agent)) return false;
  return Math.min(width, height) >= 600;
}

export function useNocLayout() {
  const { width, height } = useWindowDimensions();
  if (Platform.OS !== "web") return supportsNocLayout(width, height);
  if (typeof window === "undefined") return false;
  const browser = window.navigator as Navigator & { userAgentData?: { mobile?: boolean } };
  return supportsNocLayout(
    window.screen?.width || width,
    window.screen?.height || height,
    browser?.userAgent,
    browser?.userAgentData?.mobile,
  );
}
