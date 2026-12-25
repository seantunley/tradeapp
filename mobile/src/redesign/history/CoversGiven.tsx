/**
 * "Covers I gave" (#461, #464 review): every cover this dealer gave, newest first, with what became of it, on History
 * (both layouts), so the full record stays reachable now that Given lists only standing covers. A page of 50 at a time
 * from /api/cover/mine?all=1, with "Load more". Each row opens the car. Shown only to cover agents.
 *
 * Keyed by user and acting dealership: a change mounts a fresh list, so no row of the old scope survives, and an
 * answer arriving after it is dropped (the list it was for has unmounted).
 */
import { carName } from "@/src/utils/carName";
import { useCoverSignal } from "../useCoverSignal";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";

import { GIVEN_PHOTOS, photosFrom } from "../ListPhoto";
import { readDealerList } from "../submissions/listThumbnails";
import { useAuth } from "@/src/context/AuthContext";
import { useActingDealership } from "@/src/features/groups/DealershipSwitcher";
import { dayMonthYear, rand } from "../format";
import { body, heading } from "../fonts";
import { useTokens } from "../tokens";
import { Btn, Tag } from "../ui";

export const GIVEN_PAGE = 50;

/** What became of a cover, as its dealer reads it. */
export function givenOutcome(status?: string | null) {
  switch (status) {
    case "accepted": return "Accepted";
    case "closed": return "Closed";
    case "expired": return "Expired";
    case "cancelled": return "Cancelled · vehicle changed";
    case "declined": return "Declined by the dealer";
    default: return "Active";
  }
}

const coverKey = (s: any) => s?.my_cover?.id ?? s?.id;

/** Page `p` appended to the rows held, once per cover. ponytail: offset pages can repeat or skip a cover given while
 *  the list is open; this drops repeats; a cursor (created_at + id) is the upgrade if a skip ever matters. */
export function appendPage(held: any[], page: any[]) {
  const seen = new Set(held.map(coverKey));
  return [...held, ...page.filter((s) => !seen.has(coverKey(s)))];
}

const fetchPage = async (p: number, signal: AbortSignal) => {
  const page = await readDealerList(`/api/cover/mine?all=1&page=${p}&limit=${GIVEN_PAGE}&pictures=0`, "thumbnail", signal);
  return { ...page, submissions: photosFrom<any>(GIVEN_PHOTOS, page?.submissions) };
};

/** Shown only to a cover agent; keyed by user and acting dealership, so another scope mounts a fresh list. */
function useGivenScope() {
  const { user } = useAuth();
  const acting = useActingDealership();
  const agent = !!(user?.is_cover_agent ?? (user as any)?.is_pricing_agent);
  return agent ? `${user?.id ?? ""}|${acting ?? ""}` : null;
}

export function CoversGiven() {
  const scope = useGivenScope();
  return scope != null ? <GivenList key={scope} /> : null;
}

/** The Car Feed History's "Covers given" tab (#481): the same paged list, drawn by `render`. */
export function CoversGivenPages({ render }: { render: (g: GivenPages) => React.ReactElement }) {
  const scope = useGivenScope();
  return scope != null ? <Pages key={scope} render={render} /> : null;
}

function Pages({ render }: { render: (g: GivenPages) => React.ReactElement }) {
  return render(useGivenPages());
}

export type GivenPages = ReturnType<typeof useGivenPages>;

/** The pages held, newest cover first: Load more fetches the next, Retry the one that failed. */
function useGivenPages() {
  const [rows, setRows] = useState<any[]>([]);
  const [page, setPage] = useState(-1); // the last page held
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(true); // the first page is on its way from mount
  const [failed, setFailed] = useState<{ page: number; message: string } | null>(null);
  const flight = useRef<AbortController | null>(null);
  const version = useRef<string | null>(null);

  const load = useCallback(async function load(p: number): Promise<"busy" | "done" | "retry"> {
    if (flight.current) return "busy";
    const controller = new AbortController();
    flight.current = controller;
    setBusy(true);
    setFailed(null);
    try {
      const r = await fetchPage(p, controller.signal);
      if (flight.current !== controller) return "done";
      flight.current = null;
      // An offset from before a new cover can skip or duplicate rows. Restart from the new first page.
      if (p && version.current && r?.change_version !== version.current) return load(0);
      if (p === 0) version.current = r?.change_version ?? null;
      setRows((held) => appendPage(p === 0 ? [] : held, r?.submissions ?? []));
      setPage(p);
      setMore(!!r?.has_more);
      setBusy(false);
      return "done";
    } catch (e: any) {
      if (flight.current !== controller) return "done";
      flight.current = null;
      const denied = [401, 403, 404].includes(e?.status);
      if (denied) {
        version.current = null;
        setRows([]);
        setPage(-1);
        setMore(false);
      }
      setFailed({ page: denied ? 0 : p, message: e?.message || "Couldn't load your covers" });
      setBusy(false);
      return denied ? "done" : "retry";
    }
  }, []);
  useCoverSignal("given", "version", async observed =>
    observed && observed === version.current ? "done" : load(0));

  useEffect(() => {
    load(0);
    return () => {
      flight.current?.abort();
      flight.current = null;
    };
  }, [load]);

  return { rows, more, busy, failed, loadMore: () => load(page + 1), retry: () => { if (failed) load(failed.page); } };
}

function GivenList() {
  const t = useTokens();
  const router = useRouter();
  const { rows, more, busy, failed, loadMore, retry } = useGivenPages();

  return (
    <View style={{ gap: 10 }} testID="covers-given">
      <Text style={[heading(600), { fontSize: 22, color: t.text }]}>Covers I gave</Text>
      {rows.map((s) => (
        <Pressable key={coverKey(s)} onPress={() => router.push(`/cover/${s.id}` as never)} testID={`given-${s.id}`}
          style={[st.row, { borderColor: t.divider }]}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text numberOfLines={1} style={[heading(600), { fontSize: 16, color: t.text }]}>
              {carName(s.year_registered ?? s.year_of_production, s.make_name, s.model_name) || s.reference}
            </Text>
            <Text numberOfLines={1} style={[body(400), { fontSize: 12, color: t.muted }]}>
              {[s.reference, dayMonthYear(s.my_cover?.updated_at || s.my_cover?.created_at)].filter(Boolean).join(" · ")}
            </Text>
          </View>
          <Text style={[heading(600), { fontSize: 16, color: t.text }]}>{rand(s.my_cover?.price_zar)}</Text>
          <Tag label={givenOutcome(s.my_cover?.status)} tone={s.my_cover?.status === "accepted" ? "white" : "neutral"} />
        </Pressable>
      ))}
      {!busy && !failed && rows.length === 0 ? (
        <Text style={[body(400), { fontSize: 13, color: t.muted }]}>{"You haven't given a cover yet."}</Text>
      ) : null}
      {failed ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          <Text style={[body(400), { flex: 1, fontSize: 13, color: t.text }]}>{failed.message}</Text>
          <Btn label="Retry" onPress={retry} disabled={busy} testID="covers-given-retry" />
        </View>
      ) : null}
      {more && !failed ? (
        <Btn label={busy ? "Loading…" : "Load more"} onPress={loadMore} disabled={busy} testID="covers-given-more" />
      ) : null}
    </View>
  );
}

const st = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 12, borderWidth: 1, paddingVertical: 12, paddingHorizontal: 14 },
});
