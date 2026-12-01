import React, { useEffect, useMemo, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { type as typeScale } from "@/src/theme";
import { currentIssues, formatClock, formatSpan, headline, vitals } from "./model";
import type { OperationsData } from "./useOperationsData";
import { Segmented, StatusMark, useLayout, useOpsStyles } from "./ui";
import { IncidentsView } from "./views/IncidentsView";
import { OverviewView } from "./views/OverviewView";
import { PerformanceView } from "./views/PerformanceView";
import { SecurityView } from "./views/SecurityView";
import { SystemView } from "./views/SystemView";

type Tab = "overview" | "incidents" | "security" | "performance" | "system";

/** "Live, updated 3 s ago". Ticks on its own timer so the rest of the screen does not re-render every second. */
function Freshness({ ops }: { ops: OperationsData }) {
  const { s, c } = useOpsStyles();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const age = ops.receivedAt != null ? formatSpan(ops.receivedAt, Math.max(now, ops.receivedAt)) : "";
  const text =
    ops.phase === "live"
      ? "Live, updated " + age + " ago"
      : ops.phase === "stale"
        ? "Not updating since " + formatClock(ops.receivedAt, true)
        : ops.phase === "unreachable"
          ? "Server not answering"
          : "Connecting";
  const bad = ops.phase === "stale" || ops.phase === "unreachable";
  return (
    <View
      testID="ops-freshness"
      accessibilityLiveRegion="polite"
      style={{ flexDirection: "row", alignItems: "center", gap: 7 }}
    >
      <StatusMark level={ops.phase === "live" ? "ok" : bad ? "down" : "none"} size={8} />
      <Text style={[s.meta, s.number, bad && { color: c.danger, fontWeight: "700" }]}>{text}</Text>
    </View>
  );
}

export function OperationsScreen({ ops, onBack }: { ops: OperationsData; onBack: () => void }) {
  const { s, c } = useOpsStyles();
  const { wide, compact } = useLayout();
  const [tab, setTab] = useState<Tab>("overview");
  const issues = useMemo(() => currentIssues(ops.data), [ops.data]);
  const head = useMemo(() => headline(ops.phase, ops.data, issues), [ops.phase, ops.data, issues]);
  const vitalSigns = useMemo(() => vitals(ops.data, ops.history), [ops.data, ops.history]);

  const tabs = (
    <Segmented
      label="Operations sections"
      stretch={!wide}
      value={tab}
      onChange={setTab}
      options={[
        { value: "overview", label: "Overview" },
        { value: "incidents", label: "Incidents", badge: issues.length || undefined },
        { value: "security", label: "Security" },
        { value: "performance", label: compact ? "Speed" : "Performance" },
        { value: "system", label: "System" },
      ]}
    />
  );
  const back = (
    <Pressable
      testID="ops-back"
      accessibilityRole="button"
      accessibilityLabel="Back to the admin dashboard"
      onPress={onBack}
      hitSlop={8}
      style={({ pressed }) => [
        { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 36 },
        pressed && s.pressed,
      ]}
    >
      <Ionicons name="arrow-back" size={18} color={c.text} />
      {!compact ? <Text style={[s.meta, { fontWeight: "600" }]}>Admin</Text> : null}
    </Pressable>
  );
  const refresh = (
    <Pressable
      testID="ops-refresh"
      accessibilityRole="button"
      accessibilityLabel="Refresh now"
      onPress={ops.refresh}
      hitSlop={8}
      style={({ pressed }) => [s.button, { paddingHorizontal: 10 }, pressed && s.pressed]}
    >
      <Ionicons name="refresh" size={16} color={c.text} />
    </Pressable>
  );

  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <View
        style={{
          backgroundColor: c.paper,
          borderBottomWidth: 1,
          borderColor: c.border,
          paddingHorizontal: wide ? 24 : 16,
          paddingVertical: 12,
          gap: 12,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: wide ? 20 : 12 }}>
          {back}
          <Text accessibilityRole="header" style={[typeScale.h1, { color: c.text }]}>
            Operations
          </Text>
          {wide ? tabs : null}
          <View style={{ flex: 1 }} />
          {!compact ? <Freshness ops={ops} /> : null}
          {refresh}
        </View>
        {compact ? <Freshness ops={ops} /> : null}
        {!wide ? tabs : null}
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: wide ? 24 : 16, paddingBottom: 48 }}>
        <View style={{ width: "100%", maxWidth: 1240, alignSelf: "center" }}>
          {tab === "overview" ? (
            <OverviewView
              ops={ops}
              head={head}
              issues={issues}
              vitals={vitalSigns}
              onOpenIncidents={() => setTab("incidents")}
            />
          ) : null}
          {tab === "incidents" ? <IncidentsView ops={ops} issues={issues} /> : null}
          {tab === "security" ? <SecurityView /> : null}
          {tab === "performance" ? <PerformanceView ops={ops} /> : null}
          {tab === "system" ? <SystemView ops={ops} /> : null}
        </View>
      </ScrollView>
    </View>
  );
}
