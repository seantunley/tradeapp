/**
 * Every NOC panel on one page, worst first (#1468). A wide screen gets a board sized to be read across a room; a phone
 * gets the same cards as a list, with its alert settings underneath. One small read serves both.
 */
import React, { useEffect, useRef, useState } from "react";
import { Platform, Pressable, ScrollView, useWindowDimensions, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import ArrowLeft from "lucide-react-native/icons/arrow-left";
import BellRing from "lucide-react-native/icons/bell-ring";
import Maximize from "lucide-react-native/icons/maximize";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import { AdminText as Text, useAdminFace } from "@/src/features/admin-shell/AdminText";
import { useNocLayout } from "@/src/features/admin-shell/nocLayout";
import { Button, useNow } from "@/src/features/admin-shell/ui";
import { manualMonitoring } from "@/src/features/operations/economy";
import { formatClock, formatSpan } from "@/src/features/operations/model";
import { useInsight } from "@/src/features/operations/noc/useInsight";
import { PopupModal } from "@/src/components/PopupModal";
import { popupBackdrop, popupCard } from "@/src/theme/popup";
import { useCockpitColors } from "@/src/theme/cockpit";
import { onAppVisible } from "@/src/utils/appVisible";
import { reportCaught } from "@/src/utils/reportError";
import { AlertSettings } from "./AlertSettings";
import { oldAfter, pathOf, POLL_MS, rows, summary, worstFirst, type Panel, type PanelId, type Reading } from "./model";
import { PanelCard, ToneIcon, toneColor } from "./PanelCard";

const BACK_S = 30_000;
const BOARD_WIDTH = 900;

/** Ticks on its own, so the board doesn't draw again every second. */
function Clock({ u }: { u: number }) {
  const c = useCockpitColors();
  const now = useNow(1000);
  return <Text testID="noc-clock" style={{ color: c.text, fontSize: u * 1.8, lineHeight: u * 2.3, fontWeight: "600" }}>
    {formatClock(now)} <Text style={{ color: c.textSecondary, fontSize: u * 0.9 }}>SAST</Text>
  </Text>;
}

function fullScreen() {
  const change = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.();
  void change?.catch(reportCaught("switch full screen"));
}

export function StatusScreen({ onOpen, onBack }: { onOpen: (path: string) => void; onBack: () => void }) {
  const c = useCockpitColors();
  useAdminFace(c.info, c.borderLight);
  const { width, height } = useWindowDimensions();
  const canOpen = useNocLayout(); // a phone can't show the full panels
  const board = canOpen && width >= BOARD_WIDTH;
  const manual = manualMonitoring();
  const { data, failing, receivedAt, reload } = useInsight<Reading>("/api/operations/panels", POLL_MS);
  const [alerts, setAlerts] = useState(false);
  const now = useNow(5000);

  // Coming back to the app, for instance from a tapped alert, reads once if the last answer isn't recent.
  const last = useRef(receivedAt);
  useEffect(() => { last.current = receivedAt; }, [receivedAt]);
  useEffect(() => onAppVisible(() => { if (last.current && Date.now() - last.current > BACK_S) reload(); }), [reload]);

  const panels = worstFirst(data?.panels ?? []);
  const old = receivedAt != null && now - receivedAt > oldAfter(manual);
  const top = summary(panels);
  const open = canOpen ? (id: PanelId) => onOpen(pathOf(id)) : undefined;
  const checked = receivedAt == null ? "" : `Checked ${formatClock(receivedAt)}, ${formatSpan(receivedAt, Math.max(now, receivedAt))} ago.`;
  const line = !data ? (failing ? "The server didn't answer. Check your connection and your administrator access." : "Reading the panels…")
    : old ? `${checked} Too old to rely on.` : failing ? `${checked} The last try failed.`
      : `${checked} ${manual ? "Economy mode: it checks when you ask." : "Checks every minute."}`;
  const title = !data ? (failing ? "No reading" : "Checking") : old ? "Status not current" : top.text;
  const tone = data && !old ? top.tone : "unknown";
  const color = data && !old ? toneColor(c, top.tone) : c.textSecondary;
  // Set by the shorter side of the screen, so a wall TV reads as well as a laptop. The other walls use the same rule.
  const u = board ? Math.max(14, Math.min(width * 0.0105, height * 0.0185, 44)) : 15;

  const headline = (
    <View accessibilityLiveRegion="polite" style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: u * 0.9 }}>
      <ToneIcon tone={tone} size={u * 2.5} color={color} />
      <View style={{ flex: 1 }}>
        <Text testID="noc-summary" accessibilityRole="header" style={{ color: c.text, fontSize: u * 1.75, lineHeight: u * 2.2, fontWeight: "700" }}>{title}</Text>
        <Text testID="noc-freshness" style={{ color: old || failing ? c.warn : c.textSecondary, fontSize: u * 0.95, lineHeight: u * 1.4 }}>{line}</Text>
      </View>
    </View>
  );
  const back = (
    <Pressable testID="noc-back" accessibilityRole="button" accessibilityLabel="Back" onPress={onBack} hitSlop={10}
      style={{ width: 40, height: 40, alignItems: "center", justifyContent: "center" }}>
      <ArrowLeft size={22} color={c.text} />
    </Pressable>
  );
  const check = <Button testID="noc-check" icon={RefreshCw} label="Check now" onPress={reload} />;

  return (
    <View nativeID="trade-admin" testID="noc-status" style={{ flex: 1, backgroundColor: c.bg }}>
      <SafeAreaView style={{ flex: 1 }}>
        {board ? (
          <ScrollView contentContainerStyle={{ flexGrow: 1, padding: u * 1.4, gap: u * 1.2 }}>
            <View testID="noc-board" style={{ flexDirection: "row", alignItems: "center", gap: u }}>
              {back}
              {headline}
              <Clock u={u} />
              {check}
              <Button testID="noc-alerts-open" icon={BellRing} label="Alerts" onPress={() => setAlerts(true)} />
              {Platform.OS === "web" ? <Button testID="noc-full" icon={Maximize} accessibilityLabel="Full screen" onPress={fullScreen} /> : null}
            </View>
            {rows(panels).map((row, i) => (
              <View key={i} style={{ flexGrow: i ? 1 : 1.25, flexDirection: "row", gap: u * 1.2 }}>
                {row.map((p: Panel) => <PanelCard key={p.id} panel={p} u={u} old={old} most={i ? 2 : 4} size={i ? "card" : "lead"} onOpen={open && (() => open(p.id))} />)}
              </View>
            ))}
          </ScrollView>
        ) : (
          <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 48, gap: 14 }}>
            <View testID="noc-list" style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              {back}
              {check}
            </View>
            {headline}
            {panels.map((p) => <PanelCard key={p.id} panel={p} u={u} old={old} most={6} size="row" onOpen={open && (() => open(p.id))} />)}
            {data && !canOpen ? <Text style={{ color: c.textSecondary, fontSize: 14, lineHeight: 20 }}>The full panels open on a computer or a tablet.</Text> : null}
            <View style={{ backgroundColor: c.card, borderWidth: 1, borderColor: c.border, borderRadius: 14, padding: 18 }}><AlertSettings /></View>
          </ScrollView>
        )}
      </SafeAreaView>
      <PopupModal visible={alerts} transparent onRequestClose={() => setAlerts(false)}>
        <View style={popupBackdrop}>
          <ScrollView style={[popupCard(c), { flexGrow: 0 }]} contentContainerStyle={{ padding: 22, gap: 18 }}>
            <AlertSettings />
            <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
              <Button testID="noc-alerts-close" label="Close" onPress={() => setAlerts(false)} />
            </View>
          </ScrollView>
        </View>
      </PopupModal>
    </View>
  );
}
