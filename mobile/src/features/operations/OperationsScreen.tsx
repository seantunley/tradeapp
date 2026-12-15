import type { Investigation } from "./views/WorkflowBoard";
import { manualMonitoring, OperationsRefresh, ReadScope } from "./economy";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { type as typeScale, useTheme } from "@/src/theme";
import { currentIssues, formatClock, formatDateTime, formatSpan, headline, issueCount, vitals } from "./model";
import { NocWall } from "./NocWall";
import type { OperationsData } from "./useOperationsData";
import { Button, RevealDetails, StatusMark, useLayout, useOpsStyles, type IconName } from "./ui";
import { DatabaseView } from "./views/DatabaseView";
import { EndpointsView } from "./views/EndpointsView";
import { IncidentsView } from "./views/IncidentsView";
import { OverviewView } from "./views/OverviewView";
import { PerformanceView } from "./views/PerformanceView";
import { ProtectionView } from "./views/ProtectionView";
import { RunbooksView } from "./views/RunbooksView";
import { ScanView } from "./views/ScanView";
import { SecurityView } from "./views/SecurityView";
import { SecurityHost } from "./securityWall/SecurityHost";
import { SystemView } from "./views/SystemView";
import { ThresholdsView } from "./views/ThresholdsView";
import { TopologyView } from "./views/TopologyView";
import { TrendsView } from "./views/TrendsView";

const BillingHost = React.lazy(() => import("./billingWall/BillingHost"));

type View_ = "overview" | "incidents" | "endpoints" | "topology" | "database" | "performance" | "trends" | "infrastructure"
  | "billing" | "scans" | "security" | "protection" | "runbooks" | "thresholds";

const NAV: { group: string; items: [View_, string, IconName][] }[] = [
  { group: "Monitor", items: [["overview", "Overview", "grid-outline"], ["incidents", "Incidents", "alert-circle-outline"],
    ["endpoints", "Endpoints", "git-branch-outline"], ["topology", "Topology & flows", "git-network-outline"],
    ["database", "Database", "server-outline"], ["performance", "Performance", "speedometer-outline"],
    ["trends", "Trends", "trending-up-outline"], ["infrastructure", "Infrastructure", "cube-outline"],
    ["scans", "Disc scans", "scan-outline"]] },
  { group: "Protect", items: [["security", "Security", "shield-outline"], ["protection", "Encryption & backups", "lock-closed-outline"]] },
  { group: "Operate", items: [["billing", "Billing NOC", "receipt-outline"], ["runbooks", "Runbooks", "book-outline"], ["thresholds", "Thresholds", "options-outline"]] },
];

/** "Live, updated 3 s ago". Ticks on its own timer so the rest of the screen does not re-render every second. */
function Freshness({ ops }: { ops: OperationsData }) {
  const { s, c } = useOpsStyles();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const age = ops.receivedAt != null ? formatSpan(ops.receivedAt, Math.max(now, ops.receivedAt)) : "";
  const text = ops.phase === "live" ? (manualMonitoring() ? "On demand, updated " : "Live, updated ") + age + " ago"
    : ops.phase === "stale" ? "Not updating since " + formatClock(ops.receivedAt, true)
      : ops.phase === "unreachable" ? "Server not answering" : "Connecting";
  const bad = ops.phase === "stale" || ops.phase === "unreachable";
  return (
    <View testID="ops-freshness" accessibilityLiveRegion="polite" style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
      <StatusMark level={ops.phase === "live" ? "ok" : bad ? "down" : "none"} size={8} />
      <Text style={[s.meta, s.number, bad && { color: c.danger, fontWeight: "700" }]}>{text}</Text>
    </View>
  );
}

function HeaderButton({ icon, label, onPress, testID, text }: { icon: IconName; label: string; onPress: () => void; testID: string; text?: string }) {
  const { s, c } = useOpsStyles();
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} onPress={onPress} hitSlop={8}
      style={({ pressed }) => [s.button, { paddingHorizontal: 10 }, pressed && s.pressed]}>
      <Ionicons name={icon} size={16} color={c.text} />
      {text ? <Text style={s.buttonText}>{text}</Text> : null}
    </Pressable>
  );
}

export function OperationsScreen({ ops, onBack }: { ops: OperationsData; onBack: () => void }) {
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => { ops.refresh(); setRevision((n) => n + 1); }, [ops.refresh]);
  return <OperationsRefresh.Provider value={{ revision, refresh }}>
    <OperationsContent ops={{ ...ops, refresh }} onBack={onBack} />
  </OperationsRefresh.Provider>;
}

function OperationsContent({ ops, onBack }: { ops: OperationsData; onBack: () => void }) {
  const { s, c } = useOpsStyles();
  const { wide, compact } = useLayout();
  const theme = useTheme();
  const [view, setView] = useState<View_>("overview");
  const [wall, setWall] = useState(false);
  const [secure, setSecure] = useState(false);
  const [hold, setHold] = useState(false);
  const viewport = React.useRef<ScrollView>(null);
  const origin = React.useRef<View>(null);
  const reveal = useCallback((target: View) => {
    if (!origin.current || !target.measureLayout) return;
    target.measureLayout(origin.current, (_x,y) => viewport.current?.scrollTo({y,animated:false}));
  }, []);
  const [minutes, setMinutes] = useState(5);
  const [evidence, setEvidence] = useState<Investigation | null>(null);
  const measurement = useMemo(() => ops.meter ? {meter:ops.meter, view:secure ? "securityWall" : wall ? "wall" : view} : undefined, [ops.meter,view,wall,secure]);
  const [workflow, setWorkflow] = useState<string | null>(null);
  useEffect(() => {
    ops.setScope?.(view === "billing" ? { view: "billing", minutes: 5, paused: true } :
      secure ? { view: "securityWall", minutes: 15, paused: true } :
      wall ? { view: "wall", minutes: 5, paused: hold } : { view, minutes });
  }, [ops.setScope, view, minutes, wall, hold, secure]);
  const issues = useMemo(() => currentIssues(ops.data), [ops.data]);
  const head = useMemo(() => headline(ops.phase, ops.data, issues), [ops.phase, ops.data, issues]);
  const vitalSigns = useMemo(() => vitals(ops.data, ops.history), [ops.data, ops.history]);
  const open = (v: string) => setView(v as View_);
  if (view === "billing") return <ReadScope.Provider value={measurement}>
    <React.Suspense fallback={<Button label="Back to Operations" onPress={() => setView("overview")} />}>
      <BillingHost onExit={() => setView("overview")} />
    </React.Suspense>
  </ReadScope.Provider>;
  if (secure) return <ReadScope.Provider value={measurement}>
    <SecurityHost onExit={() => setSecure(false)} />
  </ReadScope.Provider>;
  if (wall) return <ReadScope.Provider value={measurement}>
    <NocWall ops={ops} held={hold} setHeld={setHold} onExit={(destination) => {
      setHold(false);
      setWall(false);
      if (destination) { setEvidence(null); setView(destination); }
    }} />
  </ReadScope.Provider>;

  const item = ([id, label, icon]: [View_, string, IconName], chip: boolean) => {
    const active = view === id;
    const badge = id === "incidents" ? issueCount(ops.data, issues) : 0;
    return (
      <Pressable key={id} testID={`ops-nav-${id}`} accessibilityRole="tab" accessibilityState={{ selected: active }} onPress={() => { setEvidence(null); setView(id); }}
        style={({ pressed }) => [{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 12, paddingVertical: chip ? 7 : 9,
          borderRadius: 8, backgroundColor: active ? c.primary : "transparent" }, chip && !active && { borderWidth: 1, borderColor: c.border }, pressed && s.pressed]}>
        <Ionicons name={icon} size={17} color={active ? c.onPrimary : c.textSecondary} />
        <Text style={[s.body, { fontWeight: active ? "700" : "500", color: active ? c.onPrimary : c.text }, !chip && { flex: 1 }]}>{label}</Text>
        {badge ? <View style={s.badge}><Text style={s.badgeText}>{badge}</Text></View> : null}
      </Pressable>
    );
  };

  const content = (
    <ReadScope.Provider value={measurement}>
    <RevealDetails.Provider value={reveal}>
    <View ref={origin} collapsable={false}>
      {evidence && <View style={[s.card,{padding:14,gap:8,marginBottom:14}]}>
        <View style={{flexDirection:"row",alignItems:"center",gap:12,flexWrap:"wrap",justifyContent:"space-between"}}>
          <Text style={s.bodyStrong}>{evidence.name} · Investigation</Text>
          <Button label="Back to dealer workflows" onPress={()=>{setEvidence(null); setView("overview");}}/>
        </View>
        <Text style={s.meta}>Original reading · {formatDateTime(evidence.start)} – {formatClock(evidence.end)} SAST · Server {evidence.server.slice(0,8) || "unknown"}</Text>
        <Text style={s.body}>{evidence.volume} samples · {evidence.failures} failed · p95 {evidence.p95==null ? "unavailable" : Math.round(evidence.p95)+" ms"}</Text>
        <Text style={s.meta}>Cause unconfirmed. The readings below update independently.</Text>
        {evidence.server && ops.data?.instance?.id && evidence.server!==ops.data.instance.id &&
          <Text style={[s.meta,{color:c.warning}]}>The current snapshot came from a different server.</Text>}
        <View style={{flexDirection:"row",gap:8,flexWrap:"wrap"}}>
          {evidence.route && view!=="endpoints" && <Button label="Endpoint" onPress={()=>open("endpoints")}/>}
          {view!=="topology" && <Button label="Traffic" onPress={()=>{setMinutes(15);open("topology");}}/>}
          {view!=="infrastructure" && <Button label="Releases" onPress={()=>open("infrastructure")}/>}
          {view!=="runbooks" && <Button label="Runbook" onPress={()=>open("runbooks")}/>}
          {view!=="incidents" && <Button label="Incidents" onPress={()=>open("incidents")}/>}
        </View>
      </View>}
      {ops.historyFailed && (view === "overview" || view === "performance") &&
        <Text style={[s.hint,{color:c.warning}]}>History unavailable. {ops.historyAt ? "Last received " + formatClock(ops.historyAt) + " SAST." : "No reading yet."}</Text>}
      {ops.deploymentsFailed && view === "infrastructure" &&
        <Text style={[s.hint,{color:c.warning}]}>Release history unavailable. {ops.deploymentsAt ? "Last received " + formatClock(ops.deploymentsAt) + " SAST." : "No reading yet."}</Text>}
      {view === "overview" ? <OverviewView workflow={workflow} setWorkflow={setWorkflow} investigate={(selection, destination) => { setEvidence(selection); if(destination==="topology") setMinutes(15); open(destination); }} ops={ops} head={head} issues={issues} vitals={vitalSigns} onOpenIncidents={() => setView("incidents")} onOpenView={open} /> : null}
      {view === "incidents" ? <IncidentsView ops={ops} issues={issues} onOpenView={open} /> : null}
      {view === "endpoints" ? <EndpointsView route={evidence?.route} server={evidence?.server} /> : null}
      {view === "topology" ? <TopologyView ops={ops} minutes={minutes} setMinutes={setMinutes} /> : null}
      {view === "database" ? <DatabaseView /> : null}
      {view === "performance" ? <PerformanceView ops={ops} /> : null}
      {view === "trends" ? <TrendsView /> : null}
      {view === "infrastructure" ? <SystemView ops={ops} /> : null}
      {view === "scans" ? <ScanView /> : null}
      {view === "security" ? <>
        <Button testID="ops-security-wall" label="Security NOC" icon="shield-checkmark-outline" primary onPress={() => setSecure(true)} />
        <SecurityView />
      </> : null}
      {view === "protection" ? <ProtectionView /> : null}
      {view === "runbooks" ? <RunbooksView openView={open} focus={evidence?.runbook} /> : null}
      {view === "thresholds" ? <ThresholdsView /> : null}
    </View></RevealDetails.Provider>
    </ReadScope.Provider>
  );

  // A view whose backend isn't on this server is left out rather than shown failing (Security needs #83/#85).
  const nav = NAV.map((g) => ({ ...g, items: g.items.filter(([id]) => id !== "security" || ops.data?.features?.security !== false) }))
    .filter((g) => g.items.length);
  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <View style={{ backgroundColor: c.paper, borderBottomWidth: 1, borderColor: c.border, paddingHorizontal: wide ? 20 : 12, paddingVertical: 10,
        flexDirection: "row", alignItems: "center", gap: wide ? 16 : 10, borderTopWidth: 3, borderTopColor:
          head.level === "down" ? c.danger : head.level === "warn" ? c.warning : head.level === "ok" ? c.success : c.border }}>
        <Pressable testID="ops-back" accessibilityRole="button" accessibilityLabel="Back to the admin dashboard" onPress={onBack} hitSlop={8}
          style={({ pressed }) => [{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: 36 }, pressed && s.pressed]}>
          <Ionicons name="arrow-back" size={18} color={c.text} />
          {!compact ? <Text style={[s.meta, { fontWeight: "600" }]}>Admin</Text> : null}
        </Pressable>
        <Text accessibilityRole="header" style={[typeScale.h1, { color: c.text }]}>Operations</Text>
        {!compact && view !== "overview" ? (
          <Text style={[s.meta, { flex: 1 }]} numberOfLines={1}>{head.title}</Text> // the overview shows it large
        ) : <View style={{ flex: 1 }} />}
        {!compact ? <Freshness ops={ops} /> : null}
        <HeaderButton testID="ops-theme" icon={theme.mode === "dark" ? "sunny-outline" : "moon-outline"}
          label={theme.mode === "dark" ? "Light theme" : "Dark theme"} onPress={theme.toggle} />
        <HeaderButton testID="ops-wall" icon="tv-outline" label="NOC wall display" text={compact ? undefined : "NOC wall"} onPress={() => setWall(true)} />
        <HeaderButton testID="ops-refresh" icon="refresh" label="Refresh now" onPress={ops.refresh} />
      </View>
      {manualMonitoring() || ops.data?.economy?.enabled ? <Text style={[s.meta, { paddingHorizontal: 16, paddingVertical: 8, color: c.warning }]}>Development economy mode: {manualMonitoring() ? "monitoring on demand; use Refresh." : "automatic UI polling is still on."} {ops.data?.economy?.enabled ? "Backend economy enabled." : "Backend economy not confirmed."} Primary database background probes are {ops.data?.economy?.background_database_probes === false ? "off; database health is measured on demand." : "not confirmed off."} Disable before commercial launch.</Text> : null}
      {wide ? (
        <View style={{ flex: 1, flexDirection: "row" }}>
          <ScrollView style={{ width: 236, flexGrow: 0, borderRightWidth: 1, borderColor: c.border, backgroundColor: c.paper }}
            contentContainerStyle={{ padding: 12, gap: 4 }}>
            {nav.map((g) => (
              <View key={g.group} style={{ gap: 2, marginBottom: 10 }}>
                <Text style={[s.meta, { fontWeight: "800", textTransform: "uppercase", letterSpacing: 0.8, paddingHorizontal: 12, marginBottom: 4 }]}>{g.group}</Text>
                {g.items.map((i) => item(i, false))}
              </View>
            ))}
          </ScrollView>
          <ScrollView ref={viewport} key={view} style={{ flex: 1 }} contentContainerStyle={{ padding: 24, paddingBottom: 48 }}>{content}</ScrollView>
        </View>
      ) : (
        <>
          {compact ? <View style={{ paddingHorizontal: 12, paddingTop: 8 }}><Freshness ops={ops} /></View> : null}
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }}
            contentContainerStyle={{ paddingHorizontal: 12, paddingVertical: 10, gap: 6 }}>
            {nav.flatMap((g) => g.items).map((i) => item(i, true))}
          </ScrollView>
          <ScrollView ref={viewport} key={view} style={{ flex: 1 }} contentContainerStyle={{ padding: 16, paddingBottom: 48 }}>{content}</ScrollView>
        </>
      )}
    </View>
  );
}
