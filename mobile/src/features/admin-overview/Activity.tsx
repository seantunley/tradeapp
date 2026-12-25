import React from "react";
import { Pressable, View } from "react-native";
import { AdminText as Text } from "@/src/features/admin-shell/AdminText";
import Svg, { Circle } from "react-native-svg";
import ArrowUpRight from "lucide-react-native/icons/arrow-up-right";
import Banknote from "lucide-react-native/icons/banknote";
import Building2 from "lucide-react-native/icons/building-2";
import FileSearch from "lucide-react-native/icons/file-search";
import Handshake from "lucide-react-native/icons/handshake";
import Inbox from "lucide-react-native/icons/inbox";
import Receipt from "lucide-react-native/icons/receipt";
import Tags from "lucide-react-native/icons/tags";
import { Card, formatRand, useAdminUi } from "@/src/features/admin-shell/ui";
import type { WebAdminDashboardVM } from "@/src/features/admin-dashboard/useWebAdminDashboard";
import type { MtdStats } from "@/src/features/admin-dashboard/cockpitTypes";
import { sastLocaleDateString } from "@/src/utils/sast";

function ReportMix({ reports }: { reports: MtdStats["reports"] }) {
  const { c } = useAdminUi();
  const inks = [c.ok, c.info, c.warn, c.textDisabled];
  const rows = reports.count ? reports.by_type.slice(0, 3) : [];
  const rest = reports.count - rows.reduce((sum, row) => sum + row.count, 0);
  if (rest > 0) rows.push({ type: "other-reports", name: "Other reports", count: rest });
  const length = Math.PI * 100;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 26, flexWrap: "wrap", paddingTop: 10 }}>
      <View style={{ width: 142, height: 142, alignItems: "center", justifyContent: "center" }}>
        <View style={{ position: "absolute" }}>
          <Svg width={142} height={142} viewBox="0 0 120 120" fill="none">
            <Circle cx={60} cy={60} r={50} stroke={c.border} strokeWidth={13} />
            {rows.map((row, i) => {
              const before = rows.slice(0, i).reduce((sum, r) => sum + r.count, 0);
              const arc = length * row.count / reports.count;
              return <Circle key={row.type} cx={60} cy={60} r={50} strokeWidth={13} stroke={inks[i]}
                transform={`rotate(${360 * before / reports.count - 90} 60 60)`}
                strokeDasharray={[rows.length === 1 ? length : Math.max(0.1, arc - 2), length]} />;
            })}
          </Svg>
        </View>
        <Text style={{ color: c.text, fontWeight: "700", fontSize: 26 }}>{reports.count}</Text>
        <Text style={{ color: c.textSecondary, fontSize: 12 }}>VIN reports</Text>
      </View>
      <View style={{ flexGrow: 1, flexBasis: 190, gap: 16 }}>
        {!reports.count && <Text style={{ color: c.textSecondary, fontSize: 14 }}>No VIN reports ordered this month.</Text>}
        {rows.map((row, i) => (
          <View key={row.type} style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <View style={{ width: 9, height: 9, borderRadius: 3, backgroundColor: inks[i] }} />
            <Text style={{ flex: 1, color: c.textSecondary, fontSize: 14 }}>{row.name}</Text>
            <Text style={{ color: c.text, fontSize: 14, fontWeight: "700" }}>{row.count}</Text>
            <Text style={{ textAlign: "right", width: 44, color: c.textSecondary, fontSize: 13 }}>
              {Math.round(100 * row.count / reports.count)}%
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}

const links = [
  { to: "submissions", title: "Submissions", detail: "Every car and where it stands", icon: Inbox },
  { to: "dealers", title: "Accounts", detail: "Manage dealerships and users", icon: Building2 },
  { to: "billing", title: "Billing", detail: "Check invoices and payments", icon: Receipt },
] as const;

export function Activity({ screen }: { screen: WebAdminDashboardVM }) {
  const { c, s } = useAdminUi();
  const { mtd, mtdError, mtdLoading, setView } = screen;
  const data = mtdError || mtdLoading ? null : mtd;
  const period = data?.period?.start && sastLocaleDateString(data.period.start, "en-ZA", { month: "long", year: "numeric" });
  const figures = [
    { label: "Submissions valued", value: data?.evaluations?.priced_count, icon: Tags, tone: c.ok, fill: c.okBg },
    { label: "VIN reports", value: data?.reports?.count, icon: FileSearch, tone: c.info, fill: c.infoBg },
    { label: "Covers given", value: data?.covers?.count, icon: Handshake, tone: c.warn, fill: c.warnBg },
    { label: "Value of covers given", value: formatRand(data?.covers?.total_zar), icon: Banknote, tone: c.ok, fill: c.okBg },
  ];
  return (
    <View style={{ gap: 16 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Text style={{ color: c.text, fontSize: 19, fontWeight: "700", letterSpacing: -0.4 }}>Month to date</Text>
        <Text style={{ color: mtdError ? c.warn : c.textSecondary, fontSize: 13 }}>
          {mtdLoading ? "Updating…" : period || "Figures unavailable. Refresh to retry."}
        </Text>
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 16 }}>
        {figures.map(({ label, value, icon: Icon, tone, fill }) => (
          <View key={label} style={[s.card, { padding: 18, flexBasis: 185, flexGrow: 1, gap: 10 }]}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
              <View style={{ padding: 7, borderRadius: 9, backgroundColor: fill }}>
                <Icon size={18} color={tone} strokeWidth={1.8} />
              </View>
              <Text style={{ flexShrink: 1, color: c.textSecondary, fontSize: 14, fontWeight: "500" }}>{label}</Text>
            </View>
            <Text style={{ color: c.text, fontSize: String(value).length > 10 ? 22 : 30, letterSpacing: -0.8,
              fontWeight: "700", fontVariant: ["tabular-nums"] }}>{value ?? "—"}</Text>
          </View>
        ))}
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 16 }}>
        <Card title="VIN reports by type" style={{ flexBasis: 410, flexGrow: 1.6 }}>
          {data?.reports && (data.reports.count === 0 || data.reports.by_type?.length) ? <ReportMix reports={data.reports} /> : (
            <Text style={{ color: c.textSecondary, paddingVertical: 12 }}>
              {mtdLoading ? "Loading reports…" : "Report breakdown unavailable."}
            </Text>
          )}
        </Card>
        <Card title="Quick links" flush style={{ flexBasis: 315, flexGrow: 1 }}>
          {links.map(({ to, title, detail, icon: Icon }) => (
            <Pressable key={to} accessibilityRole="link" onPress={() => {
                if (to === "submissions") screen.setSelectedId(null);
                setView(to);
              }}
              style={({ hovered }: { pressed: boolean; hovered?: boolean }) => ({
                flexDirection: "row", alignItems: "center", paddingHorizontal: 19, gap: 14, paddingVertical: 10,
                borderTopWidth: 1, borderColor: c.border, backgroundColor: hovered ? c.cardElev : "transparent",
              })}>
              <Icon size={19} color={c.textSecondary} strokeWidth={1.7} />
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ fontSize: 14, color: c.text, fontWeight: "600" }}>{title}</Text>
                <Text style={{ fontSize: 12, color: c.textSecondary }}>{detail}</Text>
              </View>
              <ArrowUpRight size={17} color={c.textDisabled} />
            </Pressable>
          ))}
        </Card>
      </View>
    </View>
  );
}
