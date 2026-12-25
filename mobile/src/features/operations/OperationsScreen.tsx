import type { Investigation } from "./views/WorkflowBoard";
import { manualMonitoring, OperationsRefresh, ReadScope } from "./economy";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Platform, Pressable, ScrollView, Text, View } from "react-native";
import BrandLogo from "@/src/components/BrandLogo";
import { Ionicons } from "@expo/vector-icons";
import { type as typeScale, useTheme } from "@/src/theme";
import { currentIssues, formatClock, formatDateTime, formatSpan, headline, issueCount, parseTime, vitals } from "./model";
import { Asset } from "expo-asset";
import { useWallDisplay } from "@/src/features/admin-shell/CockpitFrame";
import { NocWall } from "./NocWall";
import type { OperationsData } from "./useOperationsData";
import { Button, DesktopConsole, RevealDetails, Segmented, StatusLabel, StatusMark, tint, useLayout, useOpsStyles, type IconName } from "./ui";
import { OpenSection } from "./views/DesktopRegister";
import { DatabaseView } from "./views/DatabaseView";
import { EndpointsView } from "./views/EndpointsView";
import { IncidentsView } from "./views/IncidentsView";
import { OverviewView } from "./views/OverviewView";
import { OwnershipView } from "./views/OwnershipView";
import { PerformanceView } from "./views/PerformanceView";
import { ProtectionView } from "./views/ProtectionView";
import { RunbooksView } from "./views/RunbooksView";
import { ControlsView } from "./views/ControlsView";
import { ScanView } from "./views/ScanView";
import { SecurityView } from "./views/SecurityView";
import { SecurityHost } from "./securityWall/SecurityHost";
import { SystemView } from "./views/SystemView";
import { ThresholdsView } from "./views/ThresholdsView";
import { TopologyView } from "./views/TopologyView";
import { TrendsView } from "./views/TrendsView";

const CostsHost = React.lazy(() => import("./costs/CostsHost"));
const BillingHost = React.lazy(() => import("./billingWall/BillingHost"));

type View_ = "overview" | "incidents" | "endpoints" | "topology" | "database" | "performance" | "trends" | "infrastructure"
  | "scans" | "security" | "protection" | "controls" | "runbooks" | "thresholds" | "ownership";

type Wall = "wall" | "securityWall" | "billing" | "costs";
/** The names the NOC overview's links use (#1468). */
const PANELS: Record<string, Wall> = { operations: "wall", security: "securityWall", billing: "billing", costs: "costs" };
const WALLS: { id: Wall; label: string; icon: IconName; testID: string }[] = [
  { id: "wall", label: "Operations NOC", icon: "tv-outline", testID: "ops-wall" },
  { id: "securityWall", label: "Security NOC", icon: "shield-checkmark-outline", testID: "ops-security-wall" },
  { id: "costs", label: "Running costs", icon: "wallet-outline", testID: "ops-nav-costs" },
  { id: "billing", label: "Billing NOC", icon: "receipt-outline", testID: "ops-nav-billing" },
];

const NAV: { group: string; items: [View_, string, IconName][] }[] = [
  { group: "Monitor", items: [["overview", "Overview", "grid-outline"], ["incidents", "Incidents", "alert-circle-outline"],
    ["endpoints", "Endpoints", "git-branch-outline"], ["topology", "Topology & flows", "git-network-outline"],
    ["database", "Database", "server-outline"], ["ownership", "Ownership History", "document-text-outline"],
    ["performance", "Performance", "speedometer-outline"],
    ["trends", "Trends", "trending-up-outline"], ["infrastructure", "Infrastructure", "cube-outline"],
    ["scans", "Disc scans", "scan-outline"]] },
  { group: "Protect", items: [["security", "Security", "shield-outline"], ["protection", "Encryption & backups", "lock-closed-outline"]] },
  { group: "Operate", items: [["controls", "Controls", "construct-outline"], ["runbooks", "Runbooks", "book-outline"], ["thresholds", "Thresholds", "options-outline"]] },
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

function HeaderButton({ icon, label, onPress, testID }: { icon: IconName; label: string; onPress: () => void; testID: string }) {
  const { s, c } = useOpsStyles();
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} onPress={onPress} hitSlop={8}
      style={({ pressed }) => [s.button, { paddingHorizontal: 10 }, pressed && s.pressed]}>
      <Ionicons name={icon} size={16} color={c.text} />
    </Pressable>
  );
}

export function OperationsScreen({ ops, onBack, onBackups, panel, onPanelClosed }: {
  ops: OperationsData; onBack: () => void; onBackups?: () => void; panel?: string; onPanelClosed?: () => void;
}) {
  const [requested, setRequested] = useState<Wall | null>(panel && Object.hasOwn(PANELS, panel) ? PANELS[panel] : null);
  // Opened by a link: closing it goes back there. Anything opened from this console closes to this console.
  const [linked, setLinked] = useState(!!requested);
  const setWall = useCallback((next: Wall | null) => { setLinked(false); setRequested(next); }, []);
  // Running costs opens only once the server has said this administrator may see it.
  const waiting = linked && requested === "costs" && ops.phase === "loading";
  const selectedWall = (requested === "securityWall" && ops.data?.features?.security === false)
    || (requested === "costs" && ops.data?.features?.running_costs !== true) ? null : requested;
  // Clear the selection in the component that owns it. A later grant must not reopen this wall.
  if (requested !== selectedWall && !waiting) setWall(null);
  const desktop = useLayout().wide && Platform.OS === "web" && !selectedWall;
  useWallDisplay(!!selectedWall || waiting);
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => { ops.refresh(); setRevision((n) => n + 1); }, [ops.refresh]);
  if (waiting) return <View testID="ops-opening" style={{ flex: 1, backgroundColor: "#0b0e11" }} />;
  return <OperationsRefresh.Provider value={{ revision, refresh }}>
    <DesktopConsole.Provider value={desktop}>
      <OperationsContent ops={{ ...ops, refresh }} onBack={onBack} onBackups={onBackups} wall={selectedWall} setWall={setWall}
        leave={linked && onPanelClosed ? onPanelClosed : () => setWall(null)} />
    </DesktopConsole.Provider>
  </OperationsRefresh.Provider>;
}

function OperationsContent({ ops, onBack, onBackups, wall, setWall, leave }: {
  ops: OperationsData; onBack: () => void; onBackups?: () => void; wall: Wall | null; setWall: (wall: Wall | null) => void;
  leave: () => void;
}) {
  const { s, c } = useOpsStyles();
  const theme = useTheme();
  const { width, wide, compact, framed } = useLayout();
  const desktop = React.useContext(DesktopConsole);
  useEffect(() => {
    if (!desktop || typeof document === "undefined") return;
    const face = document.createElement("style");
    const url = Asset.fromModule(require("../../../assets/fonts/schibsted-grotesk-latin.woff2")).uri;
    face.textContent = `@font-face{font-family:OperationsSans;src:url("${url}") format("woff2");font-weight:400 900;font-display:swap}
      #ops-register-panel, #ops-threshold-panel { position:sticky; top:12px; max-height:calc(100vh - ${framed ? 168 : 106}px); overflow-y:auto }
      #ops-workflows [role="button"]:not([aria-selected="true"]):hover,
      #ops-register [role="button"]:not([aria-selected="true"]):hover { background-color:${c.cardElev} !important }
    `;
    document.head.appendChild(face);
    return () => face.remove();
  }, [desktop, framed, c.cardElev]);
  const securityAvailable = ops.data?.features?.security !== false;
  const [tab, setView] = useState<View_>("overview");
  const ownershipAvailable = wide && Platform.OS === "web";
  const view = (tab === "security" && !securityAvailable) || (tab === "ownership" && !ownershipAvailable) ? "overview" : tab;
  const costsAvailable = ops.data?.features?.running_costs === true;
  // A security view closed because Security went away stays closed when it returns. Adjusted during render
  // (React's "adjust state when a prop changes"), not in an effect, so there is no extra render pass.
  if (tab !== view) setView(view);
  const [hold, setHold] = useState(false);
  const viewport = React.useRef<ScrollView>(null);
  const origin = React.useRef<View>(null);
  const reveal = useCallback((target: View) => {
    if (!origin.current || !target.measureLayout) return;
    target.measureLayout(origin.current, (_x,y) => viewport.current?.scrollTo({y,animated:false}));
  }, []);
  const [minutes, setMinutes] = useState(5);
  const [evidence, setEvidence] = useState<Investigation | null>(null);
  const measurement = useMemo(() => ops.meter ? { meter: ops.meter, view: wall ?? view } : undefined, [ops.meter, view, wall]);
  const [workflow, setWorkflow] = useState<string | null>(null);
  const [inspect, setInspect] = useState(false);
  useEffect(() => {
    ops.setScope?.(wall === "costs" ? { view: "costs", minutes: 5, paused: true } :
      wall === "billing" ? { view: "billing", minutes: 5, paused: true } :
      wall === "securityWall" ? { view: "securityWall", minutes: 15, paused: true } :
      wall === "wall" ? { view: "wall", minutes: 5, paused: hold } :
        desktop && (view === "thresholds" || view === "performance") ? { view, minutes, workflowReadings: true } : { view, minutes });
  }, [ops.setScope, view, minutes, wall, hold, desktop]);
  const issues = useMemo(() => currentIssues(ops.data), [ops.data]);
  const head = useMemo(() => headline(ops.phase, ops.data, issues), [ops.phase, ops.data, issues]);
  const vitalSigns = useMemo(() => vitals(ops.data, ops.history), [ops.data, ops.history]);
  const open = (v: string) => setView(v as View_);
  if (wall === "costs") return <ReadScope.Provider value={measurement}>
    <React.Suspense fallback={<Button label="Back" onPress={leave} />}>
      <CostsHost onExit={leave} />
    </React.Suspense>
  </ReadScope.Provider>;
  if (wall === "billing") return <ReadScope.Provider value={measurement}>
    <React.Suspense fallback={<Button label="Back" onPress={leave} />}>
      <BillingHost onExit={leave} />
    </React.Suspense>
  </ReadScope.Provider>;
  if (wall === "securityWall") return <ReadScope.Provider value={measurement}>
    <SecurityHost onExit={(target) => {
      if (!target) { leave(); return; }
      setWall(null);
      if (target === "security" && securityAvailable) { setEvidence(null); setView("security"); }
    }} />
  </ReadScope.Provider>;
  if (wall === "wall") return <ReadScope.Provider value={measurement}>
    <NocWall ops={ops} held={hold} setHeld={setHold} onOwnership={ownershipAvailable ? () => {
      setHold(false); setWall(null); setEvidence(null); setView("ownership");
    } : undefined} onExit={(destination) => {
      setHold(false);
      if (!destination) { leave(); return; }
      setWall(null);
      setEvidence(null);
      setView(destination);
    }} />
  </ReadScope.Provider>;

  const rail = desktop && inspect && view === "overview";
  const switchMode = (active: boolean) => {
    setInspect(active);
    viewport.current?.scrollTo({ y: 0, animated: false });
  };
  const item = ([id, label, icon]: [View_, string, IconName], chip: boolean) => {
    const active = view === id;
    const badge = id === "incidents" ? issueCount(ops.data, issues) : 0;
    return (
      <Pressable key={id} testID={`ops-nav-${id}`} accessibilityRole="tab" accessibilityLabel={label} accessibilityState={{ selected: active }}
        onPress={() => { setEvidence(null); setView(id); if (id === "overview") switchMode(false); }}
        style={({ pressed }) => [{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 12, paddingVertical: chip ? 7 : 9,
          borderRadius: 8, backgroundColor: active ? desktop ? tint(c.primary, .14) : c.primary : "transparent" },
          desktop && { paddingHorizontal: 9, minHeight: 38 }, rail && { justifyContent: "center" },
          chip && !active && { borderWidth: 1, borderColor: c.border }, pressed && s.pressed]}>
        <Ionicons name={icon} size={17} color={active ? desktop ? c.primary : c.onPrimary : c.textSecondary} />
        {!rail && <Text style={[s.body, { fontWeight: active ? "700" : "500", color: active ? desktop ? c.primary : c.onPrimary : c.text },
          desktop && { fontSize: 13 }, !chip && { flex: 1 }]}>{label}</Text>}
        {badge ? <View style={[s.badge, rail && { position: "absolute", top: 0, right: 0 }]}><Text style={s.badgeText}>{badge}</Text></View> : null}
      </Pressable>
    );
  };

  const content = (
    <ReadScope.Provider value={measurement}>
    <RevealDetails.Provider value={reveal}>
    <View ref={origin} collapsable={false}>
      {ops.prompt}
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
      {view === "overview" ? <OverviewView workflow={workflow} inspect={rail} setWorkflow={(key) => {
        setWorkflow(key); if (desktop) switchMode(true);
      }} investigate={(selection, destination) => { setEvidence(selection); if(destination==="topology") setMinutes(15); open(destination); }} ops={ops} head={head} issues={issues} vitals={vitalSigns} onOpenIncidents={() => setView("incidents")} onOpenView={open} /> : null}
      {view === "incidents" ? <IncidentsView ops={ops} issues={issues} onOpenView={open} /> : null}
      {view === "endpoints" ? <EndpointsView route={evidence?.route} server={evidence?.server} /> : null}
      {view === "topology" ? <TopologyView ops={ops} minutes={minutes} setMinutes={setMinutes} /> : null}
      {view === "database" ? <DatabaseView /> : null}
      {view === "performance" ? <PerformanceView ops={ops} /> : null}
      {view === "trends" ? <TrendsView /> : null}
      {view === "infrastructure" ? <SystemView ops={ops} /> : null}
      {view === "scans" ? <ScanView /> : null}
      {view === "security" ? <SecurityView /> : null}
      {view === "protection" ? <ProtectionView /> : null}
      {view === "controls" ? <ControlsView openView={open} /> : null}
      {view === "runbooks" ? <RunbooksView openView={open} focus={evidence?.runbook} /> : null}
      {view === "thresholds" ? <ThresholdsView data={ops.phase === "live" ? ops.data : null} /> : null}
      {view === "ownership" && <OwnershipView />}
    </View></RevealDetails.Provider>
    </ReadScope.Provider>
  );

  // A view whose backend isn't on this server is left out rather than shown failing (Security needs #83/#85).
  const nav = NAV.map((g) => ({ ...g, items: g.items.filter(([id]) =>
    (id !== "security" || securityAvailable) && (id !== "ownership" || ownershipAvailable)) }))
    .filter((g) => g.items.length);
  const inline = desktop || width >= (costsAvailable ? 1430 : 1200);
  const split = costsAvailable && width < 440;
  const shortcuts = (
    <View testID="ops-noc-shortcuts" style={{ flexDirection: "row", gap: 6, flexWrap: split ? "wrap" : "nowrap" }}>
      {onBackups && !inline && <Pressable testID="ops-backup-link" accessibilityRole="button" accessibilityLabel="Backup NOC"
        onPress={onBackups} style={({ pressed }) => [s.button, { backgroundColor: c.cardElev, flex: 1, minHeight: 44,
          paddingHorizontal: compact ? 4 : 10, paddingVertical: 5 }, split && { flexBasis: "45%" }, pressed && s.pressed]}>
        <Text style={[s.buttonText, { textAlign: "center", flexShrink: 1 }]}>{width < 440 ? "Backup\nNOC" : "Backup NOC"}</Text>
      </Pressable>}
      {WALLS.filter(({ id }) => id !== "costs" || costsAvailable).map(({ id, icon, label, testID }) => id === "securityWall" && !securityAvailable ? null : (
        <Pressable key={id} testID={testID} accessibilityRole="button" accessibilityLabel={label} onPress={() => setWall(id)}
          style={({ pressed }) => [s.button, { backgroundColor: c.cardElev, paddingHorizontal: compact || (desktop && width < 1140) ? 4 : 10, paddingVertical: 5 },
            !inline && { flex: 1, minHeight: 44 }, split && { flexBasis: "45%" }, pressed && s.pressed]}>
          {!compact && !(desktop && width < 1140 && costsAvailable) && <Ionicons name={icon} size={16} color={desktop ? c.textSecondary : c.primary} />}
          <Text style={[s.buttonText, { textAlign: "center", flexShrink: 1 }]}>
            {width < 440 && securityAvailable ? label.replace(" ", "\n") : label}
          </Text>
        </Pressable>
      ))}
    </View>
  );
  if (desktop) {
    const row = { flexDirection: "row", alignItems: "center", gap: 10 } as const;
    const label = nav.flatMap(g => g.items).find(([id]) => id === view)?.[1];
    const economy = ops.data?.economy;
    return <View style={{ flex: 1, backgroundColor: c.bg }}>
      <View style={[row, { backgroundColor: c.paper, paddingHorizontal: 20, height: 66, borderBottomWidth: 1, borderColor: c.border }]}>
        {!framed && <>
          <View style={{ width: width < 1140 ? 162 : 186, borderRightWidth: 1, borderColor: c.border }}><BrandLogo size="sm" linkToHome /></View>
          <Pressable testID="ops-back" accessibilityRole="button" accessibilityLabel="Back to the admin dashboard"
            onPress={onBack} style={row}><Ionicons name="arrow-back" size={16} color={c.textSecondary}/><Text style={s.meta}>Admin</Text></Pressable>
          <Ionicons name="chevron-forward" size={14} color={c.textSecondary}/>
        </>}
        <Text style={[s.title, { flex: 1 }]}>Operations</Text>
        {shortcuts}
        {!framed && <HeaderButton testID="ops-theme" icon={theme.mode === "dark" ? "sunny-outline" : "moon-outline"}
          label={theme.mode === "dark" ? "Light theme" : "Dark theme"} onPress={theme.toggle}/>}
      </View>
      <View style={{ flex: 1, flexDirection: "row" }}>
        <ScrollView style={{ width: rail ? 72 : 218, flexGrow: 0, backgroundColor: c.paper, borderRightWidth: 1, borderColor: c.border }}
          contentContainerStyle={{ flexGrow: 1, padding: 12, paddingTop: 20, gap: 18 }}>
          {nav.map(g => <View key={g.group} style={{ gap: 3 }}>
            {!rail && <Text style={[s.meta, { fontSize: 10, fontWeight: "700", letterSpacing: 1.3, paddingLeft: 10, marginBottom: 5 }]}>{g.group.toUpperCase()}</Text>}
            {g.items.map(i => item(i, false))}
          </View>)}
          {!rail && <View style={[row, { padding: 10, marginTop: "auto", borderTopWidth: 1, borderColor: c.border }]}>
            <Ionicons name="server-outline" color={c.textSecondary} size={18}/>
            <View><Text style={s.bodyStrong}>Server</Text>
              <Text style={s.meta}>{ops.data?.instance?.id?.slice(0,8) || "Unknown"}</Text></View>
          </View>}
        </ScrollView>
        <ScrollView ref={viewport} key={view} style={{ flex: 1 }} contentContainerStyle={{ padding: width < 1200 ? 16 : 30, paddingTop: 24, gap: 16, paddingBottom: 48 }}>
          <View style={[row, { flexWrap: "wrap", justifyContent: "space-between" }]}>
            <View style={{ gap: 6 }}>
              <View style={[row, { flexWrap: "wrap" }]}>
              <Text accessibilityRole="header" style={[s.title, { fontSize: 29, lineHeight: 35, letterSpacing: -.9 }]}>
                {view === "overview" ? rail ? "Workflow inspector" : "Operations overview" : label}
              </Text>
              {view === "overview" && !rail && <StatusLabel level={head.level} label={head.title}/>}
              </View>
              <View style={[row, { flexWrap: "wrap" }]}><Freshness ops={ops}/>
                {!!ops.data && <Text style={s.meta}>·  {formatDateTime(parseTime(ops.data.observed_at))} SAST</Text>}
              </View>
            </View>
            <View style={row}>
              {view === "overview" && <Segmented label="Overview layout" value={rail ? 1 : 0}
                options={[{ value: 0, label: "Overview" }, { value: 1, label: "Inspect" }]} onChange={n => switchMode(n === 1)}/>}
              <Button testID="ops-refresh" label="Refresh" primary icon="refresh" onPress={ops.refresh}/>
            </View>
          </View>
          {(manualMonitoring() || economy?.enabled) && <Text style={[s.meta, { color: c.warning }]}>
            Economy mode · {manualMonitoring() ? "Refresh to check now." : "Automatic UI polling is on."} {economy?.background_database_probes === false
              ? "Background database checks are off." : "Background database checks may still run."} {!economy?.enabled && "Backend economy mode unconfirmed. "}Disable before commercial launch.
          </Text>}
          {(ops.phase !== "live" || !ops.data || head.level === "down" || head.level === "warn") &&
            <Text style={s.meta}>{view === "overview" && !rail ? head.detail : head.title + " · " + head.detail}</Text>}
          <OpenSection.Provider value={open}>{content}</OpenSection.Provider>
        </ScrollView>
      </View>
    </View>;
  }
  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <View style={{ backgroundColor: c.paper, borderBottomWidth: 1, borderColor: c.border, paddingHorizontal: wide ? 20 : 12, paddingVertical: 10,
        gap: 10, borderTopWidth: 3, borderTopColor:
          head.level === "down" ? c.danger : head.level === "warn" ? c.warning : head.level === "ok" ? c.success : c.border }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: wide ? 16 : 10 }}>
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
          {inline && shortcuts}
          <HeaderButton testID="ops-theme" icon={theme.mode === "dark" ? "sunny-outline" : "moon-outline"}
            label={theme.mode === "dark" ? "Light theme" : "Dark theme"} onPress={theme.toggle} />
          <HeaderButton testID="ops-refresh" icon="refresh" label="Refresh now" onPress={ops.refresh} />
        </View>
        {!inline && shortcuts}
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
