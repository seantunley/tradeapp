import { carName } from "@/src/utils/carName";
import React, { useCallback, useEffect, useState } from "react";
import { Image, Pressable, ScrollView, useWindowDimensions, View } from "react-native";
import { AdminText as Text } from "@/src/features/admin-shell/AdminText";
import Car from "lucide-react-native/icons/car";
import CircleCheck from "lucide-react-native/icons/circle-check";
import Download from "lucide-react-native/icons/download";
import Gift from "lucide-react-native/icons/gift";
import Inbox from "lucide-react-native/icons/inbox";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import { apiFetch } from "@/src/api";
import { useFeatures } from "@/src/utils/features";
import type { WebAdminDashboardVM } from "@/src/features/admin-dashboard/useWebAdminDashboard";
import {
  Badge,
  Button,
  ICON_STROKE,
  PageHeader,
  useAdminUi,
  useNow,
} from "@/src/features/admin-shell/ui";
import { buildTasks, waited } from "./tasks";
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

export function Overview({ screen }: { screen: WebAdminDashboardVM }) {
  const { c, s } = useAdminUi();
  const { setView, setBucket, setSearch, setSelectedId, incomingTotal, homeIncomingRows, mtdLoading,
    loadMtd, exportCsv, loading, loadList, listError } = screen;
  const { vouchers, failed, reload } = useAttentionData();
  const nowMs = useNow();
  const compact = useWindowDimensions().height < 800;
  const openQueue = (id: string | null = null) => {
    setBucket("incoming");
    setSearch("");
    setSelectedId(id);
    setView("submissions");
  };
  // Only the four newest cars are loaded. Never infer the oldest wait from that preview.
  const count = Math.max(incomingTotal, homeIncomingRows.length);
  const tasks = buildTasks({ incoming: count, pendingVouchers: vouchers, nowMs });
  const pricing = tasks.find(t => t.kind === "price");
  const voucher = tasks.find(t => t.kind === "vouchers");
  const busy = loading || mtdLoading;
  const ready = !loading && !listError;
  const tone = !ready ? (loading ? c.textSecondary : c.danger) : pricing ? c.warn : c.ok;
  const Icon = ready && !pricing ? CircleCheck : Inbox;

  return (
    <ScrollView style={{ flex: 1, backgroundColor: c.bg }} contentContainerStyle={{ paddingHorizontal: 32, paddingTop: compact ? 20 : 32, paddingBottom: 32 }}>
      <PageHeader title="Overview" actions={
        <>
          <Button icon={RefreshCw} label="Refresh" disabled={busy} onPress={() => { loadList(); loadMtd(); reload(); }} />
          <Button testID="admin-export-csv" variant="primary" icon={Download} label="Export CSV" onPress={exportCsv} />
        </>
      } />
      <View style={{ gap: compact ? 16 : 24 }}>
        <View testID="overview-attention" style={[s.card, { overflow: "hidden" }]}>
          <View style={{ flexDirection: "row", alignItems: "center", backgroundColor: ready && !pricing ? c.okBg : c.card }}>
            <View testID="overview-task-price" style={{ padding: compact ? 18 : 24, gap: 9, flex: 1 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Icon color={tone} size={17} />
                <Text style={{ fontSize: 11, fontWeight: "700", color: tone, letterSpacing: 1.5 }}>PRICING QUEUE</Text>
              </View>
              <Text style={{ color: c.text, fontSize: 25, fontWeight: "700", letterSpacing: -0.7 }}>
                {loading ? "Checking submissions…" : listError ? "Couldn’t load the queue" : pricing?.title ?? "No submissions waiting for a price"}
              </Text>
              {ready && !pricing ? (
                <View style={{ alignSelf: "flex-start", marginTop: 8 }}>
                  <Button label="View submissions"
                    onPress={() => openQueue()} testID="cockpit-home-view-all-subs" />
                </View>
              ) : listError && !loading ? (
                <View style={{ alignSelf: "flex-start" }}><Button label="Retry queue" onPress={loadList} /></View>
              ) : null}
            </View>
            {ready && !pricing ? (
              <View style={{ width: "46%", height: compact ? 142 : 164, marginRight: 18 }} pointerEvents="none">
                <Blueprint ink={c.ok} />
              </View>
            ) : ready && pricing ? (
              <View style={{ padding: 24 }}>
                <Button testID="cockpit-home-view-all-subs" label={`View all ${count}`} variant="primary" onPress={() => openQueue()} />
              </View>
            ) : null}
          </View>
          {ready && pricing ? homeIncomingRows.map((r) => {
            const wait = waited(r.submitted_at || r.created_at, nowMs);
            const car = carName(r.year, r.make_name, r.model_name) || r.reference || "Vehicle";
            const sub = [
              r.derivative_name,
              typeof r.mileage === "number" ? r.mileage.toLocaleString("en-ZA") + " km" : "",
            ]
              .filter(Boolean)
              .join(", ");
            return (
              <Pressable
                key={r.id}
                testID={`cockpit-home-recent-row-${r.id}`}
                accessibilityRole="button"
                onPress={() => {
                  openQueue(r.id);
                }}
                style={({ hovered }: { pressed: boolean; hovered?: boolean }) => [
                  {
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 14,
                    paddingHorizontal: 18,
                    paddingVertical: 12,
                    borderTopWidth: 1,
                    borderTopColor: c.border,
                  },
                  hovered && { backgroundColor: c.cardElev },
                ]}
              >
                <View
                  style={{
                    width: 56,
                    height: 40,
                    borderRadius: 6,
                    overflow: "hidden",
                    backgroundColor: c.cardElev,
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  {r.front_photo ? (
                    <Image source={{ uri: r.front_photo }} style={{ width: 56, height: 40 }} resizeMode="cover" />
                  ) : (
                    <Car size={18} strokeWidth={ICON_STROKE} color={c.textDisabled} />
                  )}
                </View>
                <View style={{ flex: 2, minWidth: 0 }}>
                  <Text numberOfLines={1} style={{ color: c.text, fontSize: 14, fontWeight: "600" }}>
                    {car}
                  </Text>
                  <Text numberOfLines={1} style={{ color: c.textSecondary, fontSize: 13 }}>
                    {r.reference}
                    {sub ? ", " + sub : ""}
                  </Text>
                </View>
                <Text numberOfLines={1} style={{ flex: 1, color: c.textSecondary, fontSize: 13 }}>
                  {r.company_name || r.dealer_name || r.submitted_by_name || "Dealer not recorded"}
                </Text>
                {wait ? <Badge label={"Waiting " + wait} tone="warn" /> : null}
              </Pressable>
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
        <Activity screen={screen} />
      </View>
    </ScrollView>
  );
}
