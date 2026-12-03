/** History: the dealer's submissions from /api/history (reloaded on focus), the filters and Export CSV. */
import { useCallback, useMemo, useState } from "react";
import { Platform } from "react-native";
import { useFocusEffect } from "expo-router";
import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";

import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { monthLabel, monthOf, toCsv, view, type Chip, type Row, type Timeframe } from "./model";

async function saveCsv(csv: string, name: string) {
  if (Platform.OS === "web") {
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: name });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return;
  }
  const path = `${FileSystem.cacheDirectory}${name}`;
  await FileSystem.writeAsStringAsync(path, csv);
  await Sharing.shareAsync(path, { mimeType: "text/csv", dialogTitle: "History" });
}

export function useHistory() {
  const now = useMemo(() => new Date(), []);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [tf, setTf] = useState<Timeframe>("this");
  const [chip, setChip] = useState<Chip>("All");
  const [q, setQ] = useState("");
  const [custom, setCustom] = useState<[number, number]>([monthOf(now) - 3, monthOf(now)]);

  useFocusEffect(useCallback(() => {
    let live = true;
    apiFetch("/api/history")
      .then((r: any) => live && setRows(r?.submissions ?? []))
      .catch((e: any) => { if (live) { setRows((x) => x ?? []); toast.error("Couldn't load your history", e); } });
    return () => { live = false; };
  }, []));

  const v = useMemo(() => view(rows ?? [], tf, chip, q, now, custom), [rows, tf, chip, q, now, custom]);

  /** Custom from / to: every month from the oldest car (at least a year back) to this month, newest last. */
  const months = useMemo(() => {
    const first = Math.min(monthOf(now) - 12, ...(rows ?? []).map((s) => monthOf(new Date(s.created_at))).filter(Number.isFinite));
    return Array.from({ length: monthOf(now) - first + 1 }, (_, i) => first + i).map((m) => ({ m, label: monthLabel(m) }));
  }, [rows, now]);

  const exportCsv = () =>
    saveCsv(toCsv(v.shown), `tradeapp-history-${now.toISOString().slice(0, 10)}.csv`).catch((e) => toast.error("Couldn't export the CSV", e));

  return { loading: rows === null, ...v, tf, setTf, chip, setChip, q, setQ, custom, setCustom, months, exportCsv };
}

export type History = ReturnType<typeof useHistory>;
