/** Dealer history: the cars finished with. Request one page of those closed in the chosen SAST period. Covers given is paged separately. */
import { sastDate, sastMonthStart } from "@/src/utils/sast";
import { useCallback, useRef, useMemo, useState } from "react";
import { Platform } from "react-native";
import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";

import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { authGeneration } from "@/src/context/authGeneration";
import { useAuth } from "@/src/context/AuthContext";
import { useNow } from "../useNow";
import type { TableSort } from "../Table";
import { needsSubmissionCheck } from "../carStatus";
import { useListPages, VEHICLE_PAGE } from "../submissions/useListPages";
import { historyPeriod, inSpan, OUTCOME, range, statusOf, toCsv, type Chip, type Row, type Timeframe } from "./model";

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
    await FileSystem.deleteAsync(path, { idempotent: true }).catch(() => {});  // silent-ok: a temporary file left behind is cleared with the OS cache
  }
}

export function useHistory() {
  const { user } = useAuth();
  const agent = !!(user?.is_cover_agent ?? user?.is_pricing_agent);
  const [tf, setTf] = useState<Timeframe>("this");
  const [chip, setChip] = useState<Chip>("All");
  const [sort, setSort] = useState<TableSort>();
  // Home's My Covers tile opens Covers given (?tab=given). The link is used once, so a later tab choice stays.
  const router = useRouter();
  const given = useLocalSearchParams<{ tab?: string }>().tab === "given";
  const [tab, setTab] = useState<"mine" | "given">(given ? "given" : "mine");
  useFocusEffect(useCallback(() => {
    if (!given) return;
    setTab("given");
    router.setParams({ tab: undefined });
  }, [given, router]));
  const clock = useNow();
  const now = useMemo(() => new Date(clock), [clock]);
  const span = range(tf, now).span;
  const pages = useListPages({ history: true, finished: true, sort, outcome: OUTCOME[chip],
    start: span ? sastMonthStart(span[0]).toISOString() : undefined,
    end: span ? sastMonthStart(span[1] + 1).toISOString() : undefined });
  const { data, total, query } = pages;
  const { counts, summary } = historyPeriod([], tf, now, data?.facets);
  const shown = useMemo(() => (data?.rows ?? []).map(raw => ({
    raw, status: statusOf(raw), needsCheck: needsSubmissionCheck(raw),
  })), [data]);
  const exporting = useRef(false);
  const [busy, setBusy] = useState(false);
  const exportCsv = async () => {
    if (!data || exporting.current) return;
    exporting.current = true;
    setBusy(true);
    const generation = authGeneration();
    try {
      const parts: string[] = [];
      const seen = new Set<string>();
      let offset = 0;
      do {
        const page = await apiFetch(VEHICLE_PAGE, { method: "POST", generation,
          body: JSON.stringify({ ...query, export: true, offset }) });
        if (generation !== authGeneration()) return;
        const rows: Row[] = page.submissions;
        for (const row of rows) seen.add(row.id);
        const end = offset + rows.length;
        if (page.total !== total || page.change_version !== data.version || seen.size !== end ||
            (page.next_offset == null ? end !== total : page.next_offset !== end || end <= offset)) {
          pages.reload();
          throw new Error("Your history changed. Try exporting again.");
        }
        const csv = toCsv(rows.map(raw => ({ raw, status: statusOf(raw) })));
        parts.push(offset ? csv.slice(csv.indexOf("\n") + 1) : csv);
        offset = end;
      } while (offset < total);
      await saveCsv(parts.join("\n"), `tradeapp-history-${sastDate(now)}.csv`);
    } catch (e) {
      if (generation === authGeneration()) toast.error("Couldn't export the CSV", e);
    } finally {
      exporting.current = false;
      setBusy(false);
    }
  };

  return { ...pages, error: data ? null : pages.error, refreshError: data ? pages.error : null,
    counts, summary, shown, agent, exportCount: total, sort, setSort, busy, tab: agent ? tab : "mine", setTab,
    inTimeframe: (iso: unknown) => inSpan(iso, span), tf, setTf, chip, setChip, exportCsv };
}

export type History = ReturnType<typeof useHistory>;
