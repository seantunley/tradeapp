import { diagnose } from "../diagnose";
import React, { useMemo, useRef, useState, useSyncExternalStore } from "react";
import { View } from "react-native";
import { router } from "expo-router";
import { apiFetch } from "@/src/api";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";
import { manualMonitoring } from "../economy";
import { useInsight } from "../noc/useInsight";
import { type Dataset, ackId, labels, publicView } from "./model";
import SecuritySurface from "./SecuritySurface";

type HostProps = { onExit: (target?: "security") => void };
const wall = "/api/operations/security/wall";

function cloudRead(local: Dataset) {
  if (local.replay || local.edge?.status !== "loading") return null; // older servers send the complete reading
  return {
    path: wall + "?part=analytics",
    // Keep the provider's own sample window while replacing every local record and finding handle.
    pending: (previous: Dataset): Dataset => ({ ...local, edge: previous.edge, worker: previous.worker }),
    merge: (result: unknown): Dataset => {
      const remote = result as Partial<Dataset> | null;
      const edge = remote?.edge ?? { status: "unavailable" };
      return { ...local, edge, worker: edge.status === "not_configured" ? remote?.worker : undefined };
    },
  };
}

export function SecurityHost({ onExit }: HostProps) {
  const [mode, switchMode] = useState<{ replay: boolean; focus?: string }>({ replay: false });
  const generation = useSyncExternalStore(subscribeAuthGeneration, authGeneration, authGeneration);
  return <Reader key={generation + (mode.replay ? "-replay" : "-live")} {...mode} onExit={onExit} switchMode={switchMode} />;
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
    wall + (replay ? "?replay=true" : "?part=local"),
    replay ? null : 60000,
    undefined,
    paused,
    replay ? undefined : cloudRead,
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
        onCheck={async () => diagnose("security")}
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
