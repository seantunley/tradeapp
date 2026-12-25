import React, { useEffect, useMemo, useRef, useState } from "react";
import { Platform, View } from "react-native";
import { apiFetch } from "@/src/api";
import { manualMonitoring } from "../operations/economy";
import { useFrame, useWallDisplay } from "@/src/features/admin-shell/CockpitFrame";
import { useInsight } from "../operations/noc/useInsight";
import { filterQuery, withChecks, type Checks, type Summary, type Command, type Filters } from "./model";
import type { Probe } from "./response";
import BackupSurface from "./BackupSurface";

type Pulse = { enabled: boolean; at?: number; revision?: string; checks?: Checks };
const send = async (path: string, body: Command | Filters) =>
  apiFetch("/api/backups/" + path, { method: "POST", body: JSON.stringify(body) });

export default function BackupHost({ exit }: { exit: () => void }) {
  const pulse = useInsight<Pulse>("/api/backups/pulse", 30000);
  const overview = useInsight<Summary | { enabled: false }>(pulse.data?.enabled ? "/api/backups/overview" : null, null);
  const { framed } = useFrame();
  const [wall, setWall] = useState(false);
  useWallDisplay(wall);
  const last = useRef<string | undefined>(undefined);
  const { reload } = overview;
  useEffect(() => {
    if (last.current && last.current !== pulse.data?.revision) reload();
    last.current = pulse.data?.revision;
  }, [pulse.data?.revision, reload]);
  const checks = pulse.data?.checks;
  const data = useMemo(() => (overview.data?.enabled ? withChecks(overview.data, checks) : null), [overview.data, checks]);
  return (
    <View testID="backup-noc" style={{ flex: 1, backgroundColor: "#0d1013" }}>
      <BackupSurface
        dom={{
          useExpoDOMWebView: false,
          style: { flex: 1, backgroundColor: "#0d1013" },
          bounces: false,
          allowFileAccessFromFileURLs: false,
          allowUniversalAccessFromFileURLs: false,
          javaScriptCanOpenWindowsAutomatically: false,
          sharedCookiesEnabled: false,
          onShouldStartLoadWithRequest: ({ url }) =>
            url === "about:blank" || url.startsWith("file://") || (__DEV__ && url.includes("/_expo/@dom/")),
        }}
        input={{
          data,
          disabled: pulse.data?.enabled === false || overview.data?.enabled === false,
          failing: pulse.failing || overview.failing,
          manual: manualMonitoring(),
          web: Platform.OS === "web",
          framed,
          beat: pulse.data?.at,
        }}
        onExit={async () => exit()}
        onWall={async (on) => setWall(on)}
        onRefresh={async () => {
          pulse.reload();
          reload();
        }}
        onCheck={async (source?: Probe) => {
          await apiFetch("/api/backups/check" + (source ? "?source=" + source : ""), { method: "POST" });
          pulse.reload();
          reload();
        }}
        onLogs={async (filters) => apiFetch("/api/backups/logs?" + filterQuery(filters))}
        onExport={async (filters) => send("export", filters)}
        onControl={async (body) => {
          const result = await send("controls", body);
          pulse.reload();
          reload();
          return result;
        }}
      />
    </View>
  );
}
