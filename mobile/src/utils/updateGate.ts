import Constants from "expo-constants";
import { Alert, Linking, Platform } from "react-native";
import { readAppConfig } from "./appConfig";
import { reportCaught, reportCaughtWithoutDetail } from "@/src/utils/reportError";

// "1.10.0" > "1.9.3": compare numerically, part by part.
export function isOlder(current: string, minimum: string): boolean {
  const a = current.split(".").map((n) => parseInt(n, 10) || 0);
  const b = minimum.split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0);
  }
  return false;
}

/**
 * Native apps only: ask the API which versions are still supported and, if this build is older than
 * MIN_APP_VERSION, block with an "Update required" prompt that opens the store. Fails open: no network
 * or an old API means no prompt, so a backend hiccup can never lock users out.
 */
export async function checkForRequiredUpdate(): Promise<void> {
  if (Platform.OS === "web") return;
  const base = process.env.EXPO_PUBLIC_BACKEND_URL;
  const current = Constants.expoConfig?.version;
  if (!base || !current) return;
  try {
    const cfg = await readAppConfig();
    if (!cfg?.min_app_version || !isOlder(current, cfg.min_app_version)) return;
    const url = Platform.OS === "ios" ? cfg.ios_store_url : cfg.android_store_url;
    const prompt = () =>
      Alert.alert(
        "Update required",
        `This version of TradeApp (${current}) is no longer supported. Please update to continue.`,
        [{ text: "Update", onPress: () => { if (url) Linking.openURL(url).catch(reportCaughtWithoutDetail("open the app store")); setTimeout(prompt, 500); } }],
        { cancelable: false },
      );
    prompt();
  } catch (caught) { reportCaught("check for a required update")(caught); }
}
