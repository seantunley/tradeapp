/**
 * History: the dealer's submissions from /api/history (and, for a cover agent, the covers given from /api/cover/mine),
 * the filters and Export CSV. Loaded by useScopedLoad (on focus,
 * per user and acting dealership; an error is told apart from an empty list); "now" is taken with each load so the
 * timeframes follow the date. The screen is keyed by scope (useScopeKey), so filters reset on a change.
 */
import { useMemo, useState } from "react";
import { Platform } from "react-native";
import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";

import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { useAuth } from "@/src/context/AuthContext";
import { useScopedLoad } from "../useScopedLoad";
import { monthLabel, monthOf, toCsv, view, type Chip, type Row, type Timeframe } from "./model";

/** Web: a download. Phone: a file only for the share sheet, uniquely named and deleted afterwards (it holds VINs). */
async function saveCsv(csv: string, name: string) {
  if (Platform.OS === "web") {
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: name });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return;
  }
  const path = `${FileSystem.cacheDirectory}${Date.now()}-${Math.random().toString(36).slice(2)}-${name}`;
  try {
    await FileSystem.writeAsStringAsync(path, csv);
    await Sharing.shareAsync(path, { mimeType: "text/csv", dialogTitle: "History" });
  } finally {
    await FileSystem.deleteAsync(path, { idempotent: true }).catch(() => {});
  }
}

export function useHistory() {
  const { user } = useAuth();
  const agent = !!(user?.is_cover_agent ?? user?.is_pricing_agent); // only a cover agent has covers given
  const load = useScopedLoad(async (signal) => {
    const [r, g]: any[] = await Promise.all([
      apiFetch("/api/history", { signal }),
      agent ? apiFetch("/api/cover/mine", { signal }) : null,
    ]);
    return { rows: (r?.submissions ?? []) as Row[], given: agent ? ((g?.submissions ?? []) as Row[]) : null, now: new Date() };
  });
  const rows = load.data?.rows;
  const given = load.data?.given ?? null;
  const [mounted] = useState(() => new Date());
  const now = load.data?.now ?? mounted;
  const [tf, setTf] = useState<Timeframe>("this");
  const [chip, setChip] = useState<Chip>("All");
  const [q, setQ] = useState("");
  const [custom, setCustom] = useState<[number, number]>([monthOf(mounted) - 3, monthOf(mounted)]);

  const [tab, setTab] = useState<"mine" | "given">("mine");
  const v = useMemo(() => view(rows ?? [], tf, chip, q, now, custom, given), [rows, tf, chip, q, now, custom, given]);

  /** Custom from / to: every month from the oldest car (at least a year back) to this month, newest last. */
  const months = useMemo(() => {
    const first = Math.min(monthOf(now) - 12, ...(rows ?? []).map((s) => monthOf(new Date(s.created_at))).filter(Number.isFinite));
    return Array.from({ length: monthOf(now) - first + 1 }, (_, i) => first + i).map((m) => ({ m, label: monthLabel(m) }));
  }, [rows, now]);

  const exportCsv = () => {
    if (!rows) return;
    saveCsv(toCsv(v.shown), `tradeapp-history-${now.toISOString().slice(0, 10)}.csv`).catch((e) => toast.error("Couldn't export the CSV", e));
  };

  return { loading: !rows && !load.error, error: rows ? null : load.error, refreshError: rows ? load.error : null, reload: load.reload, ...v, agent,
    tab: agent ? tab : "mine", setTab, tf, setTf, chip, setChip, q, setQ, custom, setCustom, months, exportCsv };
}

export type History = ReturnType<typeof useHistory>;
