/** A finished VIN report's PDF: opened in a tab or downloaded on the web; opened in the browser or shared on the phone. */
import { Platform } from "react-native";
import * as WebBrowser from "expo-web-browser";
import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";

import { grantedUrl, TOKEN_KEY } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { storage } from "@/src/utils/storage";

type Order = { id: string; vin?: string; report_type?: string };

export async function openVinReportPdf(order: Order, mode: "view" | "download", browser?: { controlsColor?: string; toolbarColor?: string }) {
  const backend = process.env.EXPO_PUBLIC_BACKEND_URL || "";
  const path = `/api/vin-reports/${order.id}/pdf`;
  const token = await storage.secureGet<string>(TOKEN_KEY, "");
  const headers = token ? { Authorization: `Bearer ${token}` } : undefined;
  const filename = `vin-report_${(order.report_type || "report").replace("_", "-")}_${order.vin || order.id.slice(0, 8)}.pdf`;

  if (Platform.OS === "web") {
    const res = await fetch(`${backend}${path}`, { headers });
    if (!res.ok) throw new Error(`Server returned HTTP ${res.status}`);
    const objectUrl = URL.createObjectURL(await res.blob());
    if (mode === "download") {
      const a = document.createElement("a");
      a.href = objectUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } else {
      window.open(objectUrl, "_blank");
    }
    setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
    return;
  }
  if (mode === "view") {
    await WebBrowser.openBrowserAsync(await grantedUrl(path), { dismissButtonStyle: "close", enableBarCollapsing: true, ...browser });
    return;
  }
  const cacheDir = FileSystem.cacheDirectory || FileSystem.documentDirectory;
  if (!cacheDir) throw new Error("No cache directory available.");
  const dl = await FileSystem.downloadAsync(`${backend}${path}`, `${cacheDir}${filename}`, { headers });
  if (dl.status < 200 || dl.status >= 300) throw new Error(`Download failed (HTTP ${dl.status})`);
  if (await Sharing.isAvailableAsync()) {
    await Sharing.shareAsync(dl.uri, { mimeType: "application/pdf", dialogTitle: "VIN Report", UTI: "com.adobe.pdf" });
  } else {
    toast.success("Saved", `PDF saved to ${dl.uri}`);
  }
}
