/**
 * Share a dealer's referral code with its sign-up link: the OS share sheet on a phone; on web the browser's share,
 * else the clipboard. Used by Profile and Rewards.
 */
import { Platform, Share } from "react-native";
import { toast } from "@/src/components/feedback/toast";

/**
 * The sign-up link for a code. The website, not the API: EXPO_PUBLIC_APP_URL when set (API and site may live on
 * different hosts), else this page's own origin on web, else the API host (same-origin deployments). No hardcoded
 * fallback, so a missing setting shares the code alone rather than a wrong domain. Plain `process.env.X` so Expo
 * inlines it at build time (APP-13).
 */
export function referralUrl(code: string): string {
  const base =
    process.env.EXPO_PUBLIC_APP_URL ||
    (Platform.OS === "web" && typeof window !== "undefined" ? window.location.origin : "") ||
    process.env.EXPO_PUBLIC_BACKEND_URL;
  return base ? `${base.replace(/\/$/, "")}/register?ref=${encodeURIComponent(code)}` : "";
}

export async function shareReferral(code: string): Promise<void> {
  const url = referralUrl(code);
  const message = `Join TradeAPP — the vehicle valuation app for dealers.\n\nUse my referral code when you sign up:  ${code}\n\n${url}`;
  if (Platform.OS !== "web") {
    await Share.share({ message, url, title: "TradeAPP" });
    return;
  }
  try {
    const nav: any = globalThis.navigator;
    if (nav?.share) {
      await nav.share({ title: "TradeAPP", text: message, url });
    } else if (nav?.clipboard?.writeText) {
      await nav.clipboard.writeText(message);
      toast.success("Copied", "Referral message copied to the clipboard.");
    }
  } catch {
    /* cancelled */
  }
}
