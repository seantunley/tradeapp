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
import { inSpan, range, toCsv, view, type Chip, type Row, type Timeframe } from "./model";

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
    await Sharing.shareAsync(path, { mimeType: "text/csv", dialogTitle: "Valuation History" });
  } finally {
    await FileSystem.deleteAsync(path, { idempotent: true }).catch(() => {});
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
  const load = useScopedLoad(async (signal) => {
    const from: number | null = need;
    const since = from === null ? "" : `?since=${encodeURIComponent(sastMonthStart(from).toISOString())}`;
    const r: any = await apiFetch(`/api/history${since}`, { signal });
    return { rows: (r?.submissions ?? []) as Row[], now: new Date(), from, version: r?.change_version };
  }, { skipUnchanged: true, key: (): string => String(need), versionOf: result => result.version });
  const now: Date = load.data?.now ?? mounted;
  const short = !!load.data && !covers(load.data.from, need); // loaded for a narrower timeframe: read again
  const { reload } = load;
  useEffect(() => { if (short) reload(); }, [short, need, reload]);
  const rows = short ? undefined : load.data?.rows;

  const [tab, setTab] = useState<"mine" | "given">("mine");
  const v = useMemo(() => view(rows ?? [], tf, chip, q, now), [rows, tf, chip, q, now]);

  const partial = (rows?.length ?? 0) >= HISTORY_CAP;
  const exportCsv = async () => {
    if (!rows) return;
    const generation = authGeneration();
    if (partial) {
      const approved = await dialog.confirm({ title: "Export filtered results?", confirmLabel: "Export shown results",
        message: `The CSV will contain ${v.shown.length} matching rows from the newest 4 000 vehicles. Older vehicles may be missing.` });
      if (!approved || generation !== authGeneration()) return;
    }
    try { await saveCsv(toCsv(v.shown), `tradeapp-history-${sastDate(now)}.csv`); }
    catch (e) { toast.error("Couldn't export the CSV", e); }
  };

  return { loading: !rows && !load.error, error: rows ? null : load.error, refreshError: rows ? load.error : null, reload: load.reload, ...v, agent,
    tab: agent ? tab : "mine", setTab,
    /** The list may be cut at the server's limit: older cars are then missing, and the screen says so. */
    partial,
    /** Is a date in the chosen timeframe (for Covers given, whose pages load separately)? */
    inTimeframe: (iso: unknown) => inSpan(iso, range(tf, now).span), tf, setTf, chip, setChip, q, setQ, exportCsv };
}

export type History = ReturnType<typeof useHistory>;
