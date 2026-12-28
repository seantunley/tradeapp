import React, { useCallback, useEffect, useState } from "react";
import { ScrollView, useWindowDimensions, View } from "react-native";
import { AdminText as Text } from "@/src/features/admin-shell/AdminText";
import CircleCheck from "lucide-react-native/icons/circle-check";
import Download from "lucide-react-native/icons/download";
import Gift from "lucide-react-native/icons/gift";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import { apiFetch } from "@/src/api";
import { useFeatures } from "@/src/utils/features";
import type { WebAdminDashboardVM } from "@/src/features/admin-dashboard/useWebAdminDashboard";
import type { QueueState } from "@/src/features/admin-dashboard/types";
import { QUEUE_WINDOW, attentionTasks, type AttentionTask } from "@/src/features/admin-dashboard/queue";
import { Button, PageHeader, toneColors, useAdminUi } from "@/src/features/admin-shell/ui";
import { guideMonth } from "@/src/features/vehicle/tuAnswer";
import { sastLocaleDateString } from "@/src/utils/sast";
import { buildTasks } from "./tasks";
import { Blueprint } from "./Blueprint";
import { Activity } from "./Activity";

/** Pending voucher requests: the part of the to-do list the dashboard doesn't load. */
function useAttentionData() {
  const [vouchers, setVouchers] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const [version, setVersion] = useState(0);
  const { rewards } = useFeatures(); // no voucher requests while the rewards module is off (#440)
  useEffect(() => {
    if (!rewards) return;
    let live = true;
    void apiFetch("/api/admin/reward-redemptions?status=pending").then(
      (v) => { if (live) { setFailed(false); setVouchers(Number(v?.pending_count ?? v?.redemptions?.length ?? 0)); } },
      () => { if (live) setFailed(true); },
    );
    return () => {
      live = false;
    };
  }, [version, rewards]);
  const reload = useCallback(() => { setFailed(false); setVouchers(null); setVersion((n) => n + 1); }, []);
  return { vouchers: rewards ? vouchers : 0, failed: rewards && failed, reload };
}

const day = (at: string) => sastLocaleDateString(new Date(at), "en-GB", { day: "numeric", month: "short", year: "numeric" });

/** Which month's TransUnion guide the lookups use now, and how TradeAPP came to it (#1593, services/tu_guide.py). */
function GuideInUse({ guide }: { guide: WebAdminDashboardVM["guideInUse"] }) {
  const { c, s } = useAdminUi();
  const month = guideMonth(guide?.month);
  if (!guide || !month) return null;
  return (
    <View testID="overview-tu-guide" style={[s.card, { flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", columnGap: 16, rowGap: 4, paddingHorizontal: 24, paddingVertical: 14 }]}>
      <Text style={{ color: c.textSecondary, fontSize: 14 }}>TransUnion guide in use</Text>
      <Text style={{ color: c.text, fontSize: 17, fontWeight: "700" }}>{month}</Text>
      <Text style={{ color: c.textSecondary, fontSize: 13 }}>
        {[guide.found_at ? `First used ${day(guide.found_at)}` : "This month's guide",
          guide.checked_at ? `last looked for a newer guide ${day(guide.checked_at)}` : ""].filter(Boolean).join(" · ")}
      </Text>
    </View>
  );
}

const TONE: Record<AttentionTask["key"], "warn" | "danger" | "neutral"> = { no_value: "warn", check: "danger", no_outcome: "neutral", attention: "warn" };

/**
 * The cockpit's first page: what needs the admin, from the queue's states (#1126), then the month so far. The counts
 * come from one small read (`/api/admin/submissions/counts`), never the cars themselves. TradeAPP does not price cars
 * (#331), so nothing here waits for a price.
 */
export function Overview({ screen }: { screen: WebAdminDashboardVM }) {
  const { c, s } = useAdminUi();
  const { setView, setQueueState, setSearch, setSelectedId, counts, reasons, countsTruncated, mtdLoading,
    loadMtd, exportCsv, loading, loadList, listError, guideInUse } = screen;
  const { vouchers, failed, reload } = useAttentionData();
  const compact = useWindowDimensions().height < 800;
  const openQueue = (tab: QueueState) => {
    setQueueState(tab);
    setSearch("");
    setSelectedId(null);
    setView("submissions");
  };
  const tasks = attentionTasks(reasons, counts);
  const voucher = buildTasks({ pendingVouchers: vouchers })[0];
  const busy = loading || mtdLoading;
  const ready = !loading && !listError;
  // An all-clear only from complete counts: every car counted, and the server said why cars need attention.
  const clear = ready && tasks.length === 0 && !countsTruncated;
  const pad = compact ? 18 : 24;

  return (
    <ScrollView style={{ flex: 1, backgroundColor: c.bg }} contentContainerStyle={{ paddingHorizontal: 32, paddingTop: compact ? 20 : 32, paddingBottom: 32 }}>
      <PageHeader title="Overview" description="What needs you now, and the month so far." actions={
        <>
          <Button icon={RefreshCw} label="Refresh" disabled={busy} onPress={() => { loadList(); loadMtd(); reload(); }} />
          <Button testID="admin-export-csv" variant="primary" icon={Download} label="Export CSV" onPress={exportCsv} />
        </>
      } />
      <View style={{ gap: compact ? 16 : 24 }}>
        <View testID="overview-attention" style={[s.card, { overflow: "hidden" }]}>
          <View style={{ flexDirection: "row", alignItems: "center", backgroundColor: clear ? c.okBg : c.card }}>
            <View style={{ padding: pad, gap: 9, flex: 1 }}>
              <Text accessibilityRole="header" style={{ color: c.text, fontSize: 17, fontWeight: "700" }}>Needs your attention</Text>
              {loading ? (
                <Text style={{ color: c.textSecondary, fontSize: 14 }}>Checking submissions…</Text>
              ) : listError ? (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                  <Text style={{ color: c.danger, fontSize: 14 }}>Couldn’t load the queue.</Text>
                  <Button label="Retry queue" onPress={loadList} />
                </View>
              ) : clear ? (
                <>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <CircleCheck color={c.ok} size={17} />
                    <Text testID="overview-clear" style={{ color: c.text, fontSize: 15 }}>Every car has a TransUnion value, and every car closed for covers has an outcome.</Text>
                  </View>
                  <View style={{ alignSelf: "flex-start", marginTop: 8 }}>
                    <Button label="View submissions" onPress={() => openQueue("live")} testID="cockpit-home-view-all-subs" />
                  </View>
                </>
              ) : null}
              {ready && countsTruncated ? (
                // Older cars are not counted (#1126 review): never an all-clear, and any rows above may be short.
                <Text testID="overview-partial" style={{ color: c.warn, fontSize: 14 }}>
                  {tasks.length ? "" : "Nothing needs attention among the newest 4,000 cars. "}These counts cover {QUEUE_WINDOW} only; older cars are not checked here.
                </Text>
              ) : null}
            </View>
            {clear ? (
              <View style={{ width: "40%", height: compact ? 120 : 140, marginRight: 18 }} pointerEvents="none">
                <Blueprint ink={c.ok} />
              </View>
            ) : null}
          </View>
          {ready ? tasks.map((t) => {
            const tone = toneColors(c, TONE[t.key]);
            return (
              <View key={t.key} testID={`overview-task-${t.key}`} style={{ flexDirection: "row", alignItems: "center", gap: 14,
                paddingHorizontal: pad, paddingVertical: 12, borderTopWidth: 1, borderTopColor: c.border }}>
                <View style={{ width: 26, height: 26, borderRadius: 13, backgroundColor: tone.bg, alignItems: "center", justifyContent: "center" }}>
                  <Text style={{ color: tone.fg, fontSize: 12, fontWeight: "700", fontVariant: ["tabular-nums"] }}>{t.count > 99 ? "99+" : t.count}</Text>
                </View>
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text style={{ color: c.text, fontSize: 14, fontWeight: "700" }}>{t.title}</Text>
                  <Text style={{ color: c.textSecondary, fontSize: 13 }}>{t.detail}</Text>
                </View>
                <Button label="Review" size="small" variant={t.key === "no_value" ? "primary" : "secondary"}
                  accessibilityLabel={`Review: ${t.title}`} onPress={() => openQueue(t.tab)} testID={`overview-task-${t.key}-go`} />
              </View>
            );
          }) : null}
          {voucher || failed ? (
            <View testID="overview-task-vouchers" style={{ flexDirection: "row", gap: 12, alignItems: "center",
              padding: 18, borderTopWidth: 1, borderColor: c.border }}>
              <Gift color={c.info} size={18} />
              <Text style={{ flex: 1, color: c.text }}>{voucher?.title ?? "Voucher requests unavailable"}</Text>
              <Button testID="overview-task-vouchers-go" label={voucher?.action ?? "Retry vouchers"}
                onPress={voucher ? () => setView(voucher.to) : reload} />
            </View>
          ) : null}
        </View>
        <GuideInUse guide={guideInUse} />
        <Activity screen={screen} />
      </View>
    </ScrollView>
  );
}
