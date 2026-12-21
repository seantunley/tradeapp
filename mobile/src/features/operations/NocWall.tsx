import { router } from "expo-router";
import { diagnose } from "./diagnose";
import React, { useMemo, useRef, useState } from "react";
import { View } from "react-native";
import { manualMonitoring } from "./economy";
import { useInsight } from "./noc/useInsight";
import { useThresholds } from "./noc/shared";
import type { OperationsData } from "./useOperationsData";
import type { Edge } from "./views/TopologyView";
import { canAcknowledge, snapshotView, targets, type Summary, type Target } from "./wall/readings";
import WallSurface from "./wall/WallSurface";

type Props = {
  ops: OperationsData;
  held: boolean;
  setHeld: (next: boolean) => void;
  onExit: (target?: Target) => void;
  onOwnership?: () => void;
};

/** Keep all API access, permission checks and mutations on the authenticated side of the DOM surface. */
export function NocWall({ ops, held, setHeld, onExit, onOwnership }: Props) {
  const manual = manualMonitoring();
  const [inspectDB, request] = useState(false);
  const [holdingFor, waitFor] = useState<number | null>(null);
  const frame = useMemo(() => snapshotView(ops.data, ops.phase), [ops.data, ops.phase]);
  const pause = held && !manual;
  const detailed = inspectDB || (!manual && !ops.data?.economy?.enabled);
  const db = useInsight<Summary>(
    detailed ? "/api/operations/database?summary=true" : null,
    60000,
    undefined,
    pause,
  );
  const edge = useInsight<Edge>("/api/operations/edge", 60000, undefined, pause);
  const levels = useThresholds(true, pause);
  const sending = useRef(false);
  const stats = db.data;
  const waiting = holdingFor != null && holdingFor === ops.receivedAt;
  const input = useMemo(
    () => ({
      frame,
      at: ops.receivedAt,
      manual,
      held: pause,
      requestDB: !detailed,
      busy: ops.busy || waiting,
      dbTrend: ops.wallDatabaseTrend ?? [],
      db: {
        receivedAt: db.receivedAt,
        failing: db.failing,
        data: stats
          ? {
              connections: stats.connections,
              cache_hit_ratio: stats.cache_hit_ratio,
              waiting_locks: stats.waiting_locks,
              deadlocks: stats.deadlocks,
              size: stats.size,
              complete: stats.complete,
              age_seconds: stats.age_seconds,
            }
          : null,
      },
      edge: { receivedAt: edge.receivedAt, failing: edge.failing, data: edge.data },
      th: levels.th,
      thresholdsFallback: levels.failing || !levels.meta,
    }),
    [
      frame, ops.receivedAt, manual, pause, detailed, ops.busy, waiting, ops.wallDatabaseTrend,
      db.receivedAt, db.failing, stats, edge.receivedAt, edge.failing, edge.data,
      levels.th, levels.failing, levels.meta,
    ],
  );
  return (
    <View testID="noc-wall" style={{ flex: 1, backgroundColor: "#0b0e11" }}>
      <WallSurface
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
        input={input}
        notice={ops.notice}
        onExit={async (target?: Target) => {
          if (target === undefined || targets.includes(target)) onExit(target);
        }}
        onToggle={async () => {
          if (manual) return;
          if (pause) waitFor(ops.receivedAt);
          setHeld(!pause);
        }}
        onBackups={async () => router.push("/backups")}
        onOwnership={onOwnership ? async () => onOwnership() : undefined}
        onCheck={async () => diagnose("operations")}
        onRefresh={async () => {
          if (!pause) ops.refresh();
        }}
        onInspectDB={async () => {
          if (!pause) request(true);
        }}
        onAcknowledge={async (id: string, note: string) => {
          if (
            typeof id !== "string" ||
            typeof note !== "string" ||
            sending.current ||
            ops.busy ||
            waiting ||
            !canAcknowledge(ops.data, ops.phase, pause, id) ||
            !ops.receivedAt ||
            Date.now() - ops.receivedAt > (manual ? 300000 : 30000) ||
            note.trim().length < 3 ||
            note.trim().length > 500
          )
            return false;
          sending.current = true;
          try {
            const ok = await ops.act("acknowledge", id, note.trim());
            if (ok) waitFor(ops.receivedAt);
            return ok === true;
          } finally {
            sending.current = false;
          }
        }}
      />
    </View>
  );
}
