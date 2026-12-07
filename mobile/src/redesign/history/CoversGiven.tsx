/**
 * "Covers I gave" (#461, #464 review): every cover this dealer gave, newest first, with what became of it, on History
 * (both layouts), so the full record stays reachable now that Given lists only standing covers. A page of 50 at a time
 * from /api/cover/mine?all=1, with "Load more". Each row opens the car. Shown only to cover agents; it starts afresh
 * when the user or acting dealership changes.
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";

import { apiFetch } from "@/src/api";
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
    case "declined": return "Declined by the dealer";
    default: return "Open";
  }
}

export function CoversGiven() {
  const t = useTokens();
  const router = useRouter();
  const { user } = useAuth();
  const acting = useActingDealership();
  const agent = !!(user?.is_cover_agent ?? (user as any)?.is_pricing_agent);
  const [rows, setRows] = useState<any[]>([]);
  const [page, setPage] = useState(0);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useRef(0); // bumped on a scope change: an older page's answer is dropped

  const load = useCallback(async (p: number) => {
    const mine = run.current;
    setBusy(true);
    setError(null);
    try {
      const r: any = await apiFetch(`/api/cover/mine?all=1&page=${p}&limit=${GIVEN_PAGE}`);
      if (mine !== run.current) return;
      setRows((prev) => (p === 0 ? r?.submissions ?? [] : [...prev, ...(r?.submissions ?? [])]));
      setPage(p);
      setMore(!!r?.has_more);
    } catch (e: any) {
      if (mine === run.current) setError(e?.message || "Couldn't load your covers");
    } finally {
      if (mine === run.current) setBusy(false);
    }
  }, []);

  useEffect(() => {
    run.current += 1;
    setRows([]);
    setMore(false);
    if (agent) void load(0);
  }, [agent, user?.id, acting, load]);

  if (!agent) return null;
  return (
    <View style={{ gap: 10 }} testID="covers-given">
      <Text style={[heading(600), { fontSize: 22, color: t.text }]}>Covers I gave</Text>
      {rows.map((s) => (
        <Pressable key={s.id} onPress={() => router.push(`/cover/${s.id}` as never)} testID={`given-${s.id}`}
          style={[st.row, { borderColor: t.divider }]}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text numberOfLines={1} style={[heading(600), { fontSize: 16, color: t.text }]}>
              {[s.year_registered ?? s.year_of_production, s.make_name, s.model_name].filter(Boolean).join(" ") || s.reference}
            </Text>
            <Text numberOfLines={1} style={[body(400), { fontSize: 12, color: t.muted }]}>
              {[s.reference, dayMonthYear(s.my_cover?.updated_at || s.my_cover?.created_at)].filter(Boolean).join(" · ")}
            </Text>
          </View>
          <Text style={[heading(600), { fontSize: 16, color: t.text }]}>{rand(s.my_cover?.price_zar ?? 0)}</Text>
          <Tag label={givenOutcome(s.my_cover?.status)} tone={s.my_cover?.status === "accepted" ? "white" : "neutral"} />
        </Pressable>
      ))}
      {!busy && !error && rows.length === 0 ? (
        <Text style={[body(400), { fontSize: 13, color: t.muted }]}>You haven't given a cover yet.</Text>
      ) : null}
      {error ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          <Text style={[body(400), { flex: 1, fontSize: 13, color: t.text }]}>{error}</Text>
          <Btn label="Retry" onPress={() => void load(rows.length ? page + 1 : 0)} testID="covers-given-retry" />
        </View>
      ) : null}
      {more && !error ? (
        <Btn label={busy ? "Loading…" : "Load more"} onPress={() => void load(page + 1)} disabled={busy} testID="covers-given-more" />
      ) : null}
    </View>
  );
}

const st = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 12, borderWidth: 1, paddingVertical: 12, paddingHorizontal: 14 },
});
