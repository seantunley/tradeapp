import React, { useMemo, useRef, useState } from "react";
import { View } from "react-native";
import { router } from "expo-router";
import { apiFetch } from "@/src/api";
import { manualMonitoring } from "../economy";
import { useInsight } from "../noc/useInsight";
import { type Dataset, ackId, labels, publicView } from "./model";
import SecuritySurface from "./SecuritySurface";

type HostProps = { onExit: (target?: "security") => void };
export function SecurityHost({ onExit }: HostProps) {
  const [mode, switchMode] = useState<{ replay: boolean; focus?: string }>({ replay: false });
  return <Reader key={mode.replay ? "replay" : "live"} {...mode} onExit={onExit} switchMode={switchMode} />;
}

function Reader({
  replay,
  focus,
  switchMode,
  onExit,
}: HostProps & {
  replay: boolean;
  focus?: string;
  switchMode: (mode: { replay: boolean; focus?: string }) => void;
}) {
  const manual = manualMonitoring();
  const [paused, hold] = useState(false);
  const { data, receivedAt, reload, failing } = useInsight<Dataset>(
    "/api/operations/security/wall" + (replay ? "?replay=true" : ""),
    replay ? null : 60000,
    undefined,
    paused,
  );
  const sending = useRef(false);
  const [confirmed, setConfirmed] = useState<number | null>(null);
  const pending = confirmed != null && receivedAt === confirmed;
  const display = useMemo(() => (data && data.replay === replay ? publicView(data) : null), [data, replay]);
  return (
    <View testID="security-noc" style={{ flex: 1, backgroundColor: "#0b0e11" }}>
      <SecuritySurface
        dom={{
          useExpoDOMWebView: false,
          style: { flex: 1, backgroundColor: "#0b0e11" },
          bounces: false,
          allowFileAccessFromFileURLs: false,
          allowUniversalAccessFromFileURLs: false,
          javaScriptCanOpenWindowsAutomatically: false,
          sharedCookiesEnabled: false,
          onShouldStartLoadWithRequest: ({ url }) =>
            url === "about:blank" || url.startsWith("file://") || (__DEV__ && url.includes("/_expo/@dom/")),
        }}
        input={{ data: display, receivedAt, manual, paused, pending, replay, failing, focus }}
        onExit={async () => onExit()}
        onInspect={async (target, scan) => {
          if (sending.current || replay) return;
          if (target === "security") onExit("security");
          else if (target === "audit" || target === "findings" || target === "health") {
            // Validate the two fields crossing the WebView boundary. Never forward an identifier.
            const params = target === "findings" && scan && typeof scan.rule === "string" &&
              /^[a-z_]{1,48}$/.test(scan.rule) && Object.prototype.hasOwnProperty.call(labels, scan.rule) &&
              Number.isInteger(scan.at) && /^[0-9]{10}$/.test(String(scan.at))
              ? { tab: target, rule: scan.rule, seen: String(scan.at) } : { tab: target };
            router.push({ pathname: "/(app)/governance", params });
          }
        }}
        onSwitch={async (target?: string) => {
          if (!sending.current)
            switchMode({
              replay: !replay,
              focus: typeof target === "string" ? target.slice(0, 128) : undefined,
            });
        }}
        onToggle={async () => {
          if (!manual && !replay && !sending.current) hold(!paused);
        }}
        onRefresh={async () => {
          if (!paused && !sending.current && (!replay || !display)) reload();
        }}
        onAck={async (key: string, note: string) => {
          if (!receivedAt || !display || sending.current || replay) return false;
          const id = ackId(data, key, note, Date.now() - receivedAt, failing || paused || pending, manual);
          if (!id) return false;
          sending.current = true;
          try {
            await apiFetch("/api/admin/findings/" + id + "/acknowledge", {
              method: "POST",
              body: JSON.stringify({ note: note.trim() }),
            });
            setConfirmed(receivedAt);
            return true;
          } catch {
            return false;
          } finally {
            sending.current = false;
            reload();
          }
        }}
      />
    </View>
  );
}
