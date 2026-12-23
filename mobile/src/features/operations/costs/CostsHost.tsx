import React, { useState } from "react";
import { Platform, View } from "react-native";
import { useAuth } from "@/src/context/AuthContext";
import { apiFetch } from "@/src/api";
import { manualMonitoring } from "../economy";
import { useInsight } from "../noc/useInsight";
import type { CostBook, Preferences } from "./model";
import CostSurface from "./CostSurface";

const path = "/api/operations/running-costs";

export default function CostsHost({ onExit }: { onExit: () => void }) {
  const { user } = useAuth();
  return <Reader key={user?.id} onExit={onExit} />;
}

function Reader({ onExit }: { onExit: () => void }) {
  const { data, failing, receivedAt, reload } = useInsight<CostBook>(path, 300000);
  const [saved, setSaved] = useState<CostBook | null>(null);
  const latest = saved && data && saved.revision > data.revision ? saved : data;
  return (
    <View testID="running-costs" style={{ flex: 1, backgroundColor: "#0d1012" }}>
      <CostSurface
        dom={{
          useExpoDOMWebView: false,
          style: { flex: 1, backgroundColor: "#0d1012" },
          bounces: false,
          allowFileAccessFromFileURLs: false,
          allowUniversalAccessFromFileURLs: false,
          sharedCookiesEnabled: false,
          javaScriptCanOpenWindowsAutomatically: false,
          onShouldStartLoadWithRequest: ({ url }) =>
            url === "about:blank" || url.startsWith("file://") || (__DEV__ && url.includes("/_expo/@dom/")),
        }}
        data={latest}
        failed={failing}
        readAt={receivedAt}
        manual={manualMonitoring()}
        web={Platform.OS === "web"}
        onExit={async () => onExit()}
        onRefresh={async () => reload()}
        onSave={async (revision: number, preferences: Preferences) => {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 15000);
          try {
            const updated = await apiFetch(path, {
              method: "PUT",
              body: JSON.stringify({ revision, preferences }),
              signal: controller.signal,
            });
            setSaved(updated as CostBook);
            reload();
            return "";
          } catch (error) {
            const status = (error as { status?: number })?.status;
            if (status === 409) {
              reload();
              return "Settings changed. Close and reopen this panel to use the latest version.";
            }
            if (status === 403)
              return "Check owner access and sign in with a passkey or authenticator within ten minutes of saving.";
            return "Save could not be confirmed. Refresh the dashboard before trying again.";
          } finally {
            clearTimeout(timer);
          }
        }}
      />
    </View>
  );
}
