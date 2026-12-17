/**
 * History: the dealer's submissions from /api/history, the filters and Export CSV. (Covers given has its own paged
 * list, CoversGiven.) Loaded by useScopedLoad (on focus, from the timeframe's first month only, skipped while nothing changed (#556),
 * per user and acting dealership; an error is told apart from an empty list); "now" is taken with each load so the
 * timeframes follow the date. The screen is keyed by scope (useScopeKey), so filters reset on a change.
 */
import { sastDate, sastMonthStart } from "@/src/utils/sast";
import { useEffect, useMemo, useState } from "react";
import { Platform } from "react-native";
import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";

import { apiFetch } from "@/src/api";
import { dialog } from "@/src/components/feedback/dialog";
import { toast } from "@/src/components/feedback/toast";
import { authGeneration } from "@/src/context/authGeneration";
import { useAuth } from "@/src/context/AuthContext";
import { useScopedLoad } from "../useScopedLoad";
import type { TableSort } from "../Table";
import { readDealerList } from "../submissions/listThumbnails";
import { useListPages } from "../submissions/useListPages";
import { filterHistory, historyPeriod, inSpan, OUTCOME, type HistoryFacets, range, toCsv, view, type Chip, type Row, type Timeframe } from "./model";

/** /api/history reads at most this many newest cars (routes/submissions.py); a list this long may be cut. */
export const HISTORY_CAP = 4000;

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

/** Loaded from month `from` on covers month `want` (null: all time). */
const covers = (from: number | null, want: number | null) => from === null || (want !== null && from <= want);

export function useHistory() {
  const { user } = useAuth();
  const agent = !!(user?.is_cover_agent ?? user?.is_pricing_agent); // only a cover agent has the Covers given tab
  const [mounted] = useState(() => new Date());
  const [tf, setTf] = useState<Timeframe>("this");
  const [chip, setChip] = useState<Chip>("All");
  const [q, setQ] = useState("");
  // Only the cars from the timeframe's first month on are read (#556); a wider timeframe reads again, a narrower one
  // doesn't. A load asks from `need`, the month this render's timeframe starts (null: all time); that is also the
  // question the reload gate keys on. (#632: the timeframes are the prototype's chips; there is no Custom.) It is
  // taken from the day the screen opened, not the last load's: never later than the timeframe's start on any later
  // day, so what is read always covers what is shown, and it is known before the load that uses it.
  const need: number | null = range(tf, mounted).span?.[0] ?? null;
  const [sort, setSort] = useState<TableSort>();
  const path = need !== null ? `/api/history?since=${encodeURIComponent(sastMonthStart(need).toISOString())}`
    : q.trim() || sort ? "/api/history" : `/api/history?worklist=1&outcome=${OUTCOME[chip]}`;
  const load = useScopedLoad(async (signal) => {
    const r = await readDealerList(path, "front_photo", signal);
    const rows = (r?.submissions ?? []) as Row[];
    const complete = !r?.facets || (chip === "All" && !r?.next_offset);
    return { path, rows, now: new Date(), from: need, version: r?.change_version, complete,
      facets: r?.facets as HistoryFacets | undefined, next: r?.next_offset ?? null, total: r?.total as number | undefined,
      cut: r?.truncated ?? rows.length >= HISTORY_CAP };
  }, { skipUnchanged: true, clearOnDenied: true, key: () => path, versionOf: result => result.version });
  const now: Date = load.data?.now ?? mounted;
  const span = range(tf, now).span;
  const short = !!load.data && (!covers(load.data.from, need) || (!load.data.complete && load.data.path !== path));
  const { reload } = load;
  useEffect(() => { if (short) reload(); }, [short, path, reload]);
  const data = short ? null : load.data;
  const pages = useListPages(data, reload);
  const rows = data && !pages.denied ? pages.rows : undefined;

  const [tab, setTab] = useState<"mine" | "given">("mine");
  const facets = rows && !data?.complete ? data?.facets : undefined;
  const searching = !!q.trim();
  const period = useMemo(() => historyPeriod(rows ?? [], tf, now, facets, searching), [rows, tf, now, facets, searching]);
  const v = useMemo(() => filterHistory(period, chip, q), [period, chip, q]);

  const partial = !!data?.cut;
  const exportCount = facets ? data?.total ?? v.shown.length : v.shown.length;
  const exportCsv = async () => {
    if (!rows) return;
    const generation = authGeneration();
    if (partial) {
      const approved = await dialog.confirm({ title: "Export filtered results?", confirmLabel: "Export shown results",
        message: `The CSV will contain ${exportCount} matching rows from the newest 4 000 vehicles. Older vehicles may be missing.` });
      if (!approved || generation !== authGeneration()) return;
    }
    try {
      let matches = v.shown;
      if (pages.more) {
        const result = await apiFetch("/api/history?omit_images=1", { generation });
        if (generation !== authGeneration()) return;
        matches = view(result.submissions, tf, chip, q, now).shown;
      }
      await saveCsv(toCsv(matches), `tradeapp-history-${sastDate(now)}.csv`);
    }
    catch (e) { toast.error("Couldn't export the CSV", e); }
  };

  return { loading: !rows && !load.error && !pages.denied, error: pages.denied || (rows ? null : load.error),
    refreshError: rows ? load.error : null, reload, ...v, ...pages, agent, exportCount, sort, setSort,
    tab: agent ? tab : "mine", setTab,
    /** The list may be cut at the server's limit: older cars are then missing, and the screen says so. */
    partial,
    /** Is a date in the chosen timeframe (for Covers given, whose pages load separately)? */
    inTimeframe: (iso: unknown) => inSpan(iso, span), tf, setTf, chip, setChip, q, setQ, exportCsv };
}

export type History = ReturnType<typeof useHistory>;
