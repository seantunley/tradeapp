import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Image, Pressable, ScrollView, Text, View } from "react-native";
import Banknote from "lucide-react-native/icons/banknote";
import Car from "lucide-react-native/icons/car";
import CircleCheck from "lucide-react-native/icons/circle-check";
import Download from "lucide-react-native/icons/download";
import Gift from "lucide-react-native/icons/gift";
import Inbox from "lucide-react-native/icons/inbox";
import PauseCircle from "lucide-react-native/icons/pause-circle";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import { apiFetch } from "@/src/api";
import type { WebAdminDashboardVM } from "@/src/features/admin-dashboard/useWebAdminDashboard";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ICON_STROKE,
  PageHeader,
  formatRand,
  useAdminUi,
  useNow,
} from "@/src/features/admin-shell/ui";
import { buildTasks, waited, type BillingRow, type TaskKind } from "./tasks";

const TASK_ICON: Record<TaskKind, typeof Inbox> = {
  price: Inbox,
  vouchers: Gift,
  invoices: Banknote,
  suspended: PauseCircle,
};

/** Pending voucher requests and each dealer's billing state: the parts of the to-do list the dashboard doesn't load. */
function useAttentionData() {
  const [vouchers, setVouchers] = useState<number | null>(null);
  const [billing, setBilling] = useState<BillingRow[] | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let live = true;
    void Promise.allSettled([
      apiFetch("/api/admin/reward-redemptions?status=pending"),
      apiFetch("/api/admin/billing/overview"),
    ]).then(([v, b]) => {
      if (!live) return;
      if (v.status === "fulfilled") setVouchers(Number(v.value?.pending_count ?? v.value?.redemptions?.length ?? 0));
      if (b.status === "fulfilled" && Array.isArray(b.value?.dealerships)) setBilling(b.value.dealerships);
    });
    return () => {
      live = false;
    };
  }, [version]);
  const reload = useCallback(() => setVersion((n) => n + 1), []);
  return { vouchers, billing, reload };
}

function today(): string {
  try {
    return new Date().toLocaleDateString("en-ZA", { weekday: "long", day: "numeric", month: "long" });
  } catch {
    return "";
  }
}

/** The admin's start page: what needs doing first, then this month's figures, then the queue itself. */
export function Overview({ screen }: { screen: WebAdminDashboardVM }) {
  const { c, s } = useAdminUi();
  const { setView, setSelectedId, incomingTotal, homeIncomingRows, mtd, mtdLoading, loadMtd, exportCsv, loading } =
    screen;
  const { vouchers, billing, reload } = useAttentionData();
  const nowMs = useNow();
  const oldest = useMemo(() => {
    const times = homeIncomingRows.map((r) => r.submitted_at || r.created_at).filter(Boolean) as string[];
    return times.sort()[0] ?? null;
  }, [homeIncomingRows]);
  const tasks = buildTasks({
    incoming: incomingTotal,
    oldestIncomingAt: oldest,
    pendingVouchers: vouchers,
    billing,
    nowMs,
  });

  const figures = [
    { label: "Cars priced", value: String(mtd?.evaluations?.priced_count ?? 0) },
    { label: "VIN reports", value: String(mtd?.reports?.count ?? 0) },
    { label: "Cars covered", value: String(mtd?.covers?.count ?? 0) },
    { label: "Billed", value: formatRand(mtd?.billing?.total_zar ?? 0) },
  ];
  const breakdown = [
    ["Valuations", mtd?.billing?.submission_amount_zar],
    ["VIN reports", mtd?.billing?.report_amount_zar],
    ["Cover fees", mtd?.billing?.cover_fee_amount_zar],
    ["Advertising", mtd?.billing?.advertising_amount_zar],
  ] as const;

  return (
    <ScrollView style={{ flex: 1, backgroundColor: c.bg }} contentContainerStyle={{ padding: 32, paddingBottom: 56 }}>
      <View style={{ width: "100%", gap: 20 }}>
        <PageHeader
          title="Overview"
          description={today()}
          actions={
            <>
              <Button
                icon={RefreshCw}
                accessibilityLabel="Refresh"
                onPress={() => {
                  reload();
                  loadMtd();
                }}
              />
              <Button testID="admin-export-csv" icon={Download} label="Export CSV" onPress={exportCsv} />
            </>
          }
        />

        <Card title="Needs your attention" flush testID="overview-attention">
          {tasks.length ? (
            tasks.map((t, i) => {
              const Icon = TASK_ICON[t.kind];
              return (
                <View
                  key={t.kind}
                  testID={`overview-task-${t.kind}`}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 14,
                    paddingHorizontal: 18,
                    paddingVertical: 14,
                    borderTopWidth: i ? 1 : 0,
                    borderTopColor: c.border,
                  }}
                >
                  <View
                    style={{
                      width: 36,
                      height: 36,
                      borderRadius: 9,
                      alignItems: "center",
                      justifyContent: "center",
                      backgroundColor: t.urgent ? c.dangerBg : c.cardElev,
                    }}
                  >
                    <Icon size={18} strokeWidth={ICON_STROKE} color={t.urgent ? c.danger : c.text} />
                  </View>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={{ color: c.text, fontSize: 15, fontWeight: "600" }}>{t.title}</Text>
                    <Text style={{ color: c.textSecondary, fontSize: 13 }}>{t.detail}</Text>
                  </View>
                  <Button
                    label={t.action}
                    variant={t.urgent ? "primary" : "secondary"}
                    onPress={() => setView(t.to)}
                    testID={`overview-task-${t.kind}-go`}
                  />
                </View>
              );
            })
          ) : (
            <EmptyState
              icon={CircleCheck}
              title="Nothing needs you right now"
              detail="No cars to price, no voucher requests, and every dealer is paid up."
            />
          )}
        </Card>

        <Card
          title="This month"
          description={
            mtd?.period?.month
              ? "Since 1 " + new Date(mtd.period.start).toLocaleDateString("en-ZA", { month: "long" })
              : undefined
          }
          actions={
            <Button
              label="Open billing"
              size="small"
              onPress={() => setView("billing")}
              testID="cockpit-home-mtd-open-billing"
            />
          }
          flush
        >
          <View
            style={{
              flexDirection: "row",
              flexWrap: "wrap",
              borderTopWidth: 1,
              borderTopColor: c.border,
              opacity: mtdLoading ? 0.6 : 1,
            }}
          >
            {figures.map((f, i) => (
              <View
                key={f.label}
                style={{
                  flexGrow: 1,
                  flexBasis: 180,
                  paddingHorizontal: 18,
                  paddingVertical: 16,
                  borderLeftWidth: i ? 1 : 0,
                  borderLeftColor: c.border,
                  gap: 4,
                }}
              >
                <Text style={s.label}>{f.label}</Text>
                <Text style={{ color: c.text, fontSize: 24, fontWeight: "700", fontVariant: ["tabular-nums"] }}>
                  {f.value}
                </Text>
              </View>
            ))}
          </View>
          <View
            style={{
              flexDirection: "row",
              flexWrap: "wrap",
              gap: 20,
              paddingHorizontal: 18,
              paddingVertical: 12,
              borderTopWidth: 1,
              borderTopColor: c.border,
            }}
          >
            {breakdown.map(([label, v]) => (
              <Text key={label} style={{ color: c.textSecondary, fontSize: 13 }}>
                {label}{" "}
                <Text style={{ color: c.text, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
                  {formatRand(v ?? 0)}
                </Text>
              </Text>
            ))}
          </View>
        </Card>

        <Card
          title="Waiting for a price"
          description={incomingTotal ? "Newest first. Select one to open it." : undefined}
          actions={
            incomingTotal ? (
              <Button
                label={"View all " + incomingTotal}
                size="small"
                onPress={() => setView("submissions")}
                testID="cockpit-home-view-all-subs"
              />
            ) : undefined
          }
          flush
        >
          {loading && !homeIncomingRows.length ? (
            <Text style={{ color: c.textSecondary, padding: 18 }}>Loading…</Text>
          ) : homeIncomingRows.length ? (
            homeIncomingRows.map((r) => {
              const wait = waited(r.submitted_at || r.created_at, nowMs);
              const car = [r.year, r.make_name, r.model_name].filter(Boolean).join(" ") || r.reference || "Vehicle";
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
                    setView("submissions");
                    setSelectedId(r.id);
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
            })
          ) : (
            <EmptyState icon={CircleCheck} title="Every submission has a price" />
          )}
        </Card>
      </View>
    </ScrollView>
  );
}
