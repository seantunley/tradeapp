/**
 * Operations console, NOC views (#96): each detail view shows what the server measured, colours follow the shared
 * thresholds, a planned service (HA) is shown as planned, the wall display opens and closes, and threshold changes
 * need a reason and are sent to the server.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { createRoot } from "test-renderer";
import { WorkflowBoard } from "@/src/features/operations/views/WorkflowBoard";
import { DesktopRegister, OpenSection } from "@/src/features/operations/views/DesktopRegister";
import { DesktopConsole } from "@/src/features/operations/ui";
import { EndpointsView } from "@/src/features/operations/views/EndpointsView";
import { IncidentsView } from "@/src/features/operations/views/IncidentsView";
import { PerformanceView } from "@/src/features/operations/views/PerformanceView";
import { ThresholdsView } from "@/src/features/operations/views/ThresholdsView";
import { historyWindow } from "@/src/features/operations/views/ResponseHistory";
import { thresholdReadings } from "@/src/features/operations/views/thresholdReadings";
import { OperationsRefresh } from "@/src/features/operations/economy";

jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }) }));
const mockApiFetch = jest.fn<(path: string, options?: any) => Promise<any>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string, options?: any) => mockApiFetch(path, options) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "adm" } }) }));

// Expo hosts "use dom" in a native WebView. Exercise the real host's readings and
// actions at that boundary. The rendered wall has separate browser evidence.
type Surface = React.ComponentProps<typeof import("@/src/features/operations/wall/WallSurface").default>;
let mockWall: Surface;
jest.mock("@/src/features/operations/wall/WallSurface", () => ({
  __esModule: true,
  default: (props: Surface) => {
    mockWall = props;
    const { Pressable } = require("react-native");
    return <Pressable testID="wall-exit-action" onPress={() => props.onExit()} />;
  },
}));
jest.mock("@/src/features/operations/securityWall/SecurityHost", () => ({
  SecurityHost: ({ onExit }: { onExit: () => void }) => {
    const { Pressable } = require("react-native");
    return <Pressable testID="security-exit-action" onPress={onExit} />;
  },
}));
jest.mock("@/src/features/operations/billingWall/BillingHost", () => ({
  __esModule: true,
  default: ({ onExit }: { onExit: () => void }) => {
    const { Pressable } = require("react-native");
    return <Pressable testID="billing-exit-action" onPress={onExit} />;
  },
}));
const { buildWall, nodeLabel, providerLabel, snapshotView } = require("@/src/features/operations/wall/readings");

// Jest's CommonJS runner cannot execute Metro's import(). Supply the mocked
// billing module to the real lazy/Suspense boundary while loading this screen.
const react = require("react");
const realLazy = react.lazy;
const lazyLoader = jest.spyOn(react, "lazy").mockImplementation(() =>
  realLazy(async () => require("@/src/features/operations/billingWall/BillingHost")),
);
const { OperationsScreen } = require("@/src/features/operations/OperationsScreen");
lazyLoader.mockRestore();
const { DEFAULT_THRESHOLDS } = require("@/src/features/operations/noc/thresholds");
const { runbookFor } = require("@/src/features/operations/noc/runbooks");
const { apiEvidence, diagnosis, delivery } = require("@/src/features/operations/wall/diagnosis");

test("operator steps distinguish the failing component from an external outage", () => {
  for (const [service, expected] of Object.entries({
    database_pool: "pool", background_jobs: "jobs", database_tls: "tls", heartbeat: "heartbeat",
    certificates: "certificate", "provider:E-mail": "email", "provider:Storage": "storage",
    "provider:Postmark": "email", "provider:Postmark check": "email", "provider:New supplier": "provider", unknown: "probe",
  })) expect(runbookFor(service).id).toBe(expected);
  const frame = { db: { poolBusy: 9, poolMax: 10 }, limits: { db_connections_pct: 85 } };
  const live = diagnosis("database_pool", { live: true, frame });
  expect(live.evidence).toContain("9 of 10");
  expect(live.evidence).toContain("85%");
  expect(diagnosis("database_pool", { live: false, held: true, frame }).next).toContain("Resume");
  expect(delivery({ store: "available", alerting: { webhook: true }, outbox: { dead: 1, pending: 2 } }).next)
    .toContain("on-call");
});

test("API diagnosis uses the actual minute, sample gates and strict server limits", () => {
  const read = (requests: number | null, errors: number | null, p95_ms: number | null) => apiEvidence({
    limits: { api_error_rate: 0.1, api_p95_ms: 600 },
    api: { requests, errors, p95_ms, minute: "2026-12-15T18:11:00Z" },
  });
  expect(read(null, null, null)).toContain("No complete minute");
  expect(read(0, 0, null)).toContain("unconfirmed");
  expect(read(4, 4, 700)).not.toContain("exceeded");
  expect(read(19, 4, 600)).not.toContain("exceeded");
  expect(read(20, 2, 600)).not.toContain("exceeded");
  expect(read(20, 3, 600)).toContain("Failures exceeded 10%");
  expect(read(5, 5, 700)).toContain("5 of 5 requests failed");
  expect(read(5, 5, 700)).toContain("Response time exceeded 600 ms");
  expect(read(5, 5, 700)).toContain("20:11");
});
let mockStored: any;

const minute = (i: number, requests: number, errors = 0) =>
  ({ at: new Date(Date.parse("2026-12-01T10:00:00Z") + i * 60000).toISOString(), requests, server_errors: errors, p95_ms: 40 + i });
const row = (key: string, over: object = {}) => ({ key, requests: 30, per_minute: 6, client_errors: 0, server_errors: 0, error_rate: 0,
  p50_ms: 20, p95_ms: 45, p99_ms: 90, last_server_error: null, ...over });
const RESPONSES: Record<string, any> = {
  "/api/operations/endpoints": { scope: "this instance", accuracy: "percentiles within 2% (log buckets); counts exact", minutes: 5,
    rows: [row("GET /api/auth/me"), row("POST /api/submissions", { server_errors: 3, error_rate: 0.1, p95_ms: 950 })],
    series: [minute(0, 10), minute(1, 12, 1), minute(2, 9)] },
  "/api/operations/topology": { nodes: [
    { id: "api", name: "API (FastAPI)", group: "app", status: "healthy", source: "measured" },
    { id: "database", name: "PostgreSQL (primary)", group: "data", status: "healthy", source: "probe" },
    { id: "replication", name: "Database replica (HA)", group: "data", status: "planned", source: "not built yet", needs: "A streaming replica and failover" },
    { id: "backups", name: "Backups and offline escrow", group: "data", status: "planned", source: "not built yet", needs: "Backup job reporting its last good run" }],
    edges: [{ from: "api", to: "database" }], flows: [] },
  "/api/operations/flows": { scope: "this instance", accuracy: "x", minutes: 5, inbound: { requests: 60, per_minute: 12, server_errors: 3 },
    outbound: [row("Kredo", { requests: 10, per_minute: 2, server_errors: 2, error_rate: 0.2 })],
    series: { api: [minute(0, 10)], providers: { Kredo: [minute(0, 2, 1)] } } },
  "/api/operations/database": { connections: { by_state: { active: 3, idle: 6 }, total: 9, max: 10, pool: { size: 5, idle: 2, max: 10 } },
    running: [{ pid: 7, state: "active", wait_event_type: "Lock", wait_event: "tuple", seconds: 2, query: { statement: "UPDATE users SET name = ? WHERE id = ?", id: "a1" } }],
    complete: true, age_seconds: 1, waiting_locks: 0, cache_hit_ratio: 0.99, deadlocks: 0, commits: 1000, rollbacks: 2, temp_bytes: 0,
    size: { bytes: 80e6, limit_bytes: null, limit_source: "not configured" }, tables: [{ name: "submissions", bytes: 1e6, rows: 100, dead_rows: 1 }],
    replication: { status: "measured", replicas: [] }, instance_disk: { total_bytes: 100, used_bytes: 50, free_bytes: 50 } },
  "/api/operations/encryption": { checked_at: "2026-12-01T10:00:00Z", checks: [
    { id: "database_in_transit", label: "Database connection encrypted (TLS)", status: "ok", detail: "TLSv1.3" },
    { id: "mfa_key", label: "MFA secret encryption key loaded", status: "fail" }] },
  "/api/operations/history": { hours: 12, status: "available", minutes: 2, points: [], totals: [] },
};
function respond(path: string, options?: any) {
  if (options?.method === "PATCH") return mockStored.patch ?? Promise.resolve({ thresholds: DEFAULT_THRESHOLDS, revision: 4 });
  if (path.startsWith("/api/operations/thresholds")) return Promise.resolve(mockStored);
  const key = Object.keys(RESPONSES).find((k) => path.startsWith(k));
  return key ? Promise.resolve(RESPONSES[key]) : Promise.reject(new Error(`unexpected ${path}`));
}

const ops = () => ({
  phase: "live", receivedAt: Date.now(), history: [], busy: false, notice: null, refresh: jest.fn(), act: jest.fn(), retireStopped: jest.fn(),
  data: { observed_at: "2026-12-01T10:00:00Z", scope: "local", database: { status: "healthy", latency_ms: 3, size_bytes: 1, pool_size: 5, pool_idle: 2, pool_max: 10 },
    api: { requests: 10, errors: 0, p95_ms: 40, scope: "x" }, services: [{ id: "api", status: "healthy" }, { id: "database", status: "healthy" }],
    incidents: [], deployment: { version: null, region: null }, jobs: [], modules: {}, shared_status: "not_configured", shared: null },
});

describe("operations NOC views", () => {
  beforeEach(() => {
    mockApiFetch.mockReset();
    mockStored = { thresholds: DEFAULT_THRESHOLDS, revision: 3, can_change: true };
    mockApiFetch.mockImplementation(respond);
  });

  test("endpoints: routes listed, the failing one marked, drill-down opens its series", async () => {
    await render(<OperationsScreen ops={ops()} onBack={jest.fn()} />);
    await fireEvent.press(screen.getByTestId("ops-nav-endpoints"));
    await waitFor(() => expect(screen.getByTestId("endpoint-POST /api/submissions")).toBeTruthy());
    expect(screen.getByText("1 route failing")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("endpoint-POST /api/submissions"));
    await waitFor(() => expect(mockApiFetch.mock.calls.some(([p]) => p.includes("key=POST%20%2Fapi%2Fsubmissions"))).toBe(true));
  });

  test("desktop route filtering closes the hidden chart without probing a fallback", async () => {
    await render(<DesktopConsole.Provider value><EndpointsView/></DesktopConsole.Provider>);
    const probes = () => mockApiFetch.mock.calls.filter(([path]) => path.includes("series_only=true"));
    await fireEvent.press(await screen.findByTestId("endpoint-POST /api/submissions"));
    expect(await screen.findByTestId("endpoint-drill-latency")).toBeTruthy();
    const search = screen.getByLabelText("Filter routes");
    await fireEvent.changeText(search, "auth");
    expect(screen.getByTestId("endpoint-GET /api/auth/me").props.accessibilityState.selected).toBe(true);
    expect(screen.queryByTestId("endpoint-drill-latency")).toBeNull();
    await fireEvent.changeText(search, "");
    expect(screen.queryByText("Close")).toBeNull();
    expect(probes()).toHaveLength(1);
    await fireEvent.press(screen.getByTestId("endpoint-GET /api/auth/me"));
    expect(probes()[1][0]).toContain("key=GET%20%2Fapi%2Fauth%2Fme");
  });

  test("collapsing the route list and losing a route on refresh both stop its drill-down", async () => {
    const path = "/api/operations/endpoints";
    const routes = Array.from({length:11}, (_,i) => row("GET /api/area" + i, {requests: 100-i}));
    let visible = routes;
    mockApiFetch.mockImplementation((url, options) => url.startsWith(path)
      ? Promise.resolve({...RESPONSES[path], rows:visible}) : respond(url,options));
    const page = (revision:number) => <OperationsRefresh.Provider value={{revision,refresh:jest.fn()}}>
      <DesktopConsole.Provider value><EndpointsView/></DesktopConsole.Provider>
    </OperationsRefresh.Provider>;
    const view = await render(page(0));
    await fireEvent.press(await screen.findByText("Show all 11"));
    await fireEvent.press(screen.getByTestId("endpoint-GET /api/area10"));
    expect(await screen.findByTestId("endpoint-drill-latency")).toBeTruthy();
    await fireEvent.press(screen.getByText("Show fewer"));
    expect(screen.queryByText("Close")).toBeNull();
    await fireEvent.press(screen.getByTestId("endpoint-GET /api/area1"));
    expect(await screen.findByTestId("endpoint-drill-latency")).toBeTruthy();
    visible = routes.slice(2);
    await view.rerender(page(1));
    await waitFor(() => expect(screen.queryByText("Close")).toBeNull());
    expect(screen.getByTestId("endpoint-GET /api/area2").props.accessibilityState.selected).toBe(true);
  });

  test("topology: HA is shown as planned with what it needs; the failing provider flow is listed", async () => {
    await render(<OperationsScreen ops={ops()} onBack={jest.fn()} />);
    await fireEvent.press(screen.getByTestId("ops-nav-topology"));
    await fireEvent.press(await screen.findByText("Services (4)"));
    await waitFor(() => expect(screen.getByTestId("topology-replication")).toBeTruthy());
    expect(screen.getByText("Needs: A streaming replica and failover")).toBeTruthy();
    await fireEvent.press(screen.getByText("Traffic"));
    expect(await screen.findByTestId("flow-Kredo")).toBeTruthy();
  });

  test("inbound requests and quiet callbacks share the attached snapshot with no extra polls", async () => {
    const o:any = ops();
    o.data.instance = {id:"local"};
    o.data.controls = {can_acknowledge:false};
    const base = RESPONSES["/api/operations/topology"];
    const web = {...row("web"), complete:true, status:"healthy", last_at:o.data.observed_at, history:[30]};
    const webhooks = {...web, requests:0, per_minute:0, last_at:null, p95_ms:null, history:[0], status:"unknown"};
    o.data.topology = {...base, minutes:5, instance:"local", observed_at:o.data.observed_at,
      nodes:[...base.nodes, {id:"web", name:"Web app", status:"healthy", source:"30 API requests in 5 min"},
        {id:"webhooks", name:"Inbound webhooks", status:"unknown", source:"No traffic in 5 min"}],
      edges:[...base.edges, {from:"web",to:"api"}, {from:"webhooks",to:"api"}],
      traffic:{...RESPONSES["/api/operations/flows"], sources:{web,webhooks}}};
    await render(<OperationsScreen ops={o} onBack={jest.fn()}/>);
    await fireEvent.press(screen.getByTestId("ops-nav-topology"));
    expect(screen.getByText("30 requests")).toBeTruthy();
    expect(screen.getByText("No traffic")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("map-web"));
    expect(screen.getByText("30 API requests in 5 min")).toBeTruthy();
    expect(mockApiFetch).not.toHaveBeenCalled();
  });

  test("one attached graph, optional Worker data and no extra topology or traffic probes", async () => {
    const o:any = ops();
    o.data.controls = {can_acknowledge:false};
    o.data.topology = {...RESPONSES["/api/operations/topology"], minutes:5, instance:"sample", observed_at:o.data.observed_at,
      flows:RESPONSES["/api/operations/flows"].outbound,traffic:RESPONSES["/api/operations/flows"]};
    mockApiFetch.mockImplementation(async (path:string)=> path.endsWith("/edge") ?
      {status:"available", requests:68, errors:0, subrequests:68, cpu_p99_ms:2.915} : respond(path));
    await render(<OperationsScreen ops={o} onBack={jest.fn()}/>);
    await fireEvent.press(screen.getByTestId("ops-nav-topology"));
    expect(screen.getByTestId("map-api")).toBeTruthy();
    expect(mockApiFetch).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText("View"));
    expect(await screen.findByText("Worker requests")).toBeTruthy();
    expect(mockApiFetch.mock.calls.map(([p])=>p)).toEqual(["/api/operations/edge"]);
    await fireEvent.press(screen.getByText("Traffic"));
    await fireEvent.press(screen.getByTestId("flow-Kredo"));
    await fireEvent.press(screen.getByRole("tab", {name:"Failures"}));
    expect(screen.getByTestId("flows-chart")).toBeTruthy();
  });

  test("workflow to route and back keeps the original interval and selected workflow", async () => {
    const o:any = ops();
    o.data.instance={id:"server-A"};
    o.data.workflows={minutes:15,end:1796100000,rows:[{key:"get_cover",route:"POST /api/submissions",
      requests:50,server_errors:1,client_errors:0,complete:true,p95_ms:421,previous_ms:320,status:"degraded",series:[]}]};
    await render(<OperationsScreen ops={o} onBack={jest.fn()}/>);
    await fireEvent.press(screen.getByTestId("workflow-get_cover"));
    await fireEvent.press(screen.getByText("View endpoint"));
    expect(screen.getByText("Get Cover · Investigation")).toBeTruthy();
    await waitFor(()=>expect(mockApiFetch.mock.calls.some(([p])=>p.includes("minutes=15&key=POST%20%2Fapi%2Fsubmissions&series_only=true"))).toBe(true));
    await fireEvent.press(screen.getByText("Back to dealer workflows"));
    expect(screen.getByTestId("workflow-get_cover").props.accessibilityState.selected).toBe(true);
  });

  test("105 open incidents stay counted and resolved history remains reachable", async () => {
    const o:any = ops();
    o.data.shared_status = "available";
    const incident = {id:"i1",service:"database",message:"Database probe failed",severity:"P1",acknowledged_at:null,resolved_at:null};
    o.data.shared={instances:[],incidents:[incident],open_total:105};
    o.data.controls={can_acknowledge:false};
    mockApiFetch.mockImplementation(async (path:string)=> path.includes("state=resolved") ?
      {incidents:[{...incident,id:"resolved",resolved_at:"2026-12-01T10:00:00Z"}],next:null}
      : path.includes("before_id=") ? {incidents:[{...incident,id:"i105"}],next:null}
      : {incidents:[incident], next:{last_seen:"2026-11-30T12:00:00Z",id:"i/100"}});
    await render(<OperationsScreen ops={o} onBack={jest.fn()}/>);
    expect(screen.getByText("105 problems need attention")).toBeTruthy();
    expect(screen.queryByTestId("ops-ack-i1")).toBeNull();
    await fireEvent.press(screen.getByTestId("ops-nav-incidents"));
    await screen.findByTestId("ops-issue-i1");
    await fireEvent.press(screen.getByText("Next"));
    expect(await screen.findByTestId("ops-issue-i105")).toBeTruthy();
    expect(mockApiFetch.mock.calls.some(([p])=>p.endsWith("before_id=i%2F100"))).toBe(true);
    await fireEvent.press(screen.getByText("Resolved"));
    expect(await screen.findByText("Resolved incidents")).toBeTruthy();
    expect(mockApiFetch.mock.calls.some(([p])=>p.endsWith("state=resolved"))).toBe(true);
  });

  test("database, encryption and backups show what was measured, and backups say planned, not healthy", async () => {
    await render(<OperationsScreen ops={ops()} onBack={jest.fn()} />);
    await fireEvent.press(screen.getByTestId("ops-nav-database"));
    await waitFor(() => expect(screen.getByTestId("db-gauge-connections")).toBeTruthy());
    expect(screen.getByText(/plan limit not configured/)).toBeTruthy();
    await fireEvent.press(screen.getByTestId("ops-nav-protection"));
    await waitFor(() => expect(screen.getByTestId("enc-mfa_key")).toBeTruthy());
    expect(screen.getByText("Failing")).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId("backups-planned")).toBeTruthy());
  });

  test("a failed restore retains the previous point and gives the operator the next check", async () => {
    mockApiFetch.mockImplementation(async (path: string) => path.startsWith("/api/operations/topology") ?
      { nodes: [{ id: "backups", status: "failed", source: "Restore failed", recovery: {
        action: "Keep the last verified copy.", copied: 1796112000, point: 1796025600, restored: 1796025750,
        tables: 2, rows: 18, objects: 8, mirrored: 6, enabled: true, served: 3, errors: 1, last_served: null,
      } }] } : respond(path));
    await render(<OperationsScreen ops={ops()} onBack={jest.fn()} />);
    await fireEvent.press(screen.getByTestId("ops-nav-protection"));
    await waitFor(() => expect(screen.getByTestId("recovery-evidence")).toBeTruthy());
    expect(screen.getByText("Keep the last verified copy.")).toBeTruthy();
    expect(screen.getByText(/2 tables · 18 rows · 8 files · 6 mirrored/)).toBeTruthy();
    expect(screen.getByText(/3 served · 1 failed/)).toBeTruthy();
    expect(screen.getByText(/Last verified recovery point.*SAST/)).toBeTruthy();
  });

  test("the recovery view separates deduplication savings, compressed storage and mirror size", async () => {
    mockApiFetch.mockImplementation(async (path: string) => path.startsWith("/api/operations/topology") ?
      { nodes: [{ id: "backups", status: "healthy", source: "Verified", recovery: {
        action: "Verified restore.", restored: 1796025750, tables: 3, rows: 210, objects: 20, mirrored: 19,
        enabled: true, served: 1, errors: 0, transfer: { logical_bytes: 8192, new_bytes: 1024,
          uploaded_bytes: 900, manifest_bytes: 124, db_blocks: 14, reused_blocks: 13, fetched: 0 },
        efficiency: { points: 4, logical_bytes: 32768, unique_bytes: 8192, physical_bytes: 7168,
          mirror_bytes: 4096, applied: false, marked_bytes: 0, candidates: 2, at: 1796025850 },
      } }] } : respond(path));
    await render(<OperationsScreen ops={ops()} onBack={jest.fn()} />);
    await fireEvent.press(screen.getByTestId("ops-nav-protection"));
    await waitFor(() => expect(screen.getByTestId("recovery-efficiency")).toBeTruthy());
    expect(screen.getByText(/32 KB logical · 8 KB unique · 7 KB stored/)).toBeTruthy();
    expect(screen.getByText(/4[.,]00× deduplication · 75[.,]0% less data/)).toBeTruthy();
    expect(screen.getByText(/24 KB before compression/)).toBeTruthy();
    expect(screen.getByText(/13 of 14 database blocks reused · 0 of 20/)).toBeTruthy();
    expect(screen.getByText(/Preview only · 2 unreferenced/)).toBeTruthy();
  });

  test("runbooks open their steps and lead to the view that shows the problem", async () => {
    await render(<OperationsScreen ops={ops()} onBack={jest.fn()} />);
    await fireEvent.press(screen.getByTestId("ops-nav-runbooks"));
    await fireEvent.press(screen.getByTestId("runbook-database"));
    expect(screen.getByText(/connections against the maximum/)).toBeTruthy();
    await fireEvent.press(screen.getByText("Open Database"));
    await waitFor(() => expect(screen.getByTestId("db-gauge-connections")).toBeTruthy());
  });

  test("the NOC header close button exits the wall once", async () => {
    // Render the actual DOM controls below Expo's mocked WebView boundary.
    const { WallTools } = require("@/src/features/operations/wall/parts");
    const onExit = jest.fn();
    await render(<WallTools manual={false} held={false} full={false}
      toggle={jest.fn()} toggleFull={jest.fn()} onExit={onExit} />);
    const [close] = screen.container.queryAll((n) => n.type === "button" && n.props["data-testid"] === "noc-close");
    await fireEvent(close, "click");
    expect(onExit).toHaveBeenCalledTimes(1);
    expect(onExit).toHaveBeenCalledWith();
  });

  test("a quiet minute keeps the peak visible and a previous server cannot hide a current problem", async () => {
    const state: any = ops();
    const message = "In the last minute the slowest 5% of 16 requests took 1500 ms";
    Object.assign(state.data, {
      observed_at: new Date().toISOString(), instance: { id: "new" }, limits: { api_p95_ms: 800 },
      api: { requests: 16, errors: 0, p95_ms: 1500, isolated_slow: true, over_limit: 2,
        slowest_route: { key: "POST /api/auth/login", requests: 1, p95_ms: 1500 } },
      sign_in_timings: [{ key: "password_check", requests: 1, p95_ms: 260 }],
      shared_status: "available", shared: { open_total: 1, instances: [], incidents: [
        { id: "old", instance: "old", service: "api", severity: "P2", message, last_seen: "2026-12-16T12:00:00Z",
          handed_over_at: "2026-12-16T12:01:00Z", acknowledged_at: null, resolved_at: null },
      ] },
    });
    await render(<OperationsScreen ops={state} onBack={jest.fn()} />);
    await fireEvent.press(screen.getByTestId("ops-wall"));
    const wall = buildWall(mockWall.input, Date.now());
    expect(wall.latency).toBe("amber");
    expect(wall.rt).toBe(1500);
    expect(apiEvidence(wall.frame)).toContain("2 of 16 exceeded 800 ms");
    expect(wall.frame.signInTimings).toEqual(state.data.sign_in_timings);
    expect(wall.main.title).toContain("previous server");
    expect(wall.main.message).not.toContain("In the last minute");
    const frame = snapshotView({ ...state.data, incidents: [{ service: "api", severity: "P2", message }] }, "live");
    expect(buildWall({ ...mockWall.input, frame }, Date.now()).main.instance).toBe("new");
  });

  test("the wall rate and chart use finished minutes, and wait for five of them after a restart", async () => {
    const state: any = ops();
    state.data.instance = { id: "one" };
    const api = [60, 62, 58, 60, 60, 60, 7].map((n, i) => minute(i, n));
    const traffic = { inbound: { requests: 247, per_minute: 49.4, server_errors: 0, complete: true }, series: { api, providers: {} } };
    state.data.topology = { minutes: 5, instance: "one", nodes: [], flows: [], edges: [], traffic };
    await render(<OperationsScreen ops={state} onBack={jest.fn()} />);
    await fireEvent.press(screen.getByTestId("ops-wall"));
    const wall = buildWall(mockWall.input, Date.now());
    expect(wall.pace).toEqual({ total: 300, minutes: 5, rate: 60 });
    expect(wall.series.map((p: any) => p.requests)).toEqual([60, 62, 58, 60, 60, 60]);
    expect(wall.n).toBe(247);  // failures in the current minute still count at once
  });

  test("Email shows Postmark sends separately from checks, even when the provider list is busy", async () => {
    const state: any = ops();
    state.data.instance = { id: "one" };
    const mail = { id: "email", name: "E-mail", status: "failed", providers: ["Postmark", "Postmark check", "E-mail"] };
    const sends = row("Postmark", { status: "failed", failures: 3, message_refusals: 2 });
    const check = row("Postmark check", { status: "healthy", failures: 0 });
    const other = Array.from({ length: 7 }, (_, i) => row("Other " + i, { status: "healthy" }));
    state.data.topology = { minutes: 5, instance: "one", nodes: [mail], flows: [...other, sends, check], edges: [] };
    await render(<OperationsScreen ops={state} onBack={jest.fn()} />);
    await fireEvent.press(screen.getByTestId("ops-wall"));
    const wall = buildWall(mockWall.input, Date.now());
    expect(wall.status).toContainEqual(expect.objectContaining({ id: "email", name: "Email · Postmark", tone: "red" }));
    expect(wall.linked(mail)).toEqual([sends, check]);
    expect(diagnosis("provider:Postmark", wall).evidence).toContain("3 of 30 attempts were unconfirmed");
    expect(diagnosis("provider:Postmark check", wall).next).toContain("sends no message");
    const topology = { ...state.data.topology, nodes: [{ ...mail, status: "unknown" }], flows: [check] };
    const frame = snapshotView({ ...state.data, topology }, "live");
    const idle = buildWall({ ...mockWall.input, frame }, Date.now());
    expect(idle.status).toContainEqual(expect.objectContaining({ id: "email", name: "Email", tone: "grey" }));
    expect(idle.inactive).toContain("Postmark");
    const { EmailActivity } = require("@/src/features/operations/wall/Inspector");
    const activity = createRoot();
    const show = (w: typeof wall) => act(async () => {
      activity.render(<EmailActivity w={w} open={jest.fn()} />);
    });
    await show(wall);
    const amounts = () => activity.container.queryAll((n) => n.type === "b").map((n) => n.children.join(""));
    expect(amounts().slice(0, 3)).toEqual(["30", "25", "3"]);
    await show(idle);
    const labels = () => activity.container.queryAll((n) => n.type === "small").map((n) => n.children.join(""));
    expect(labels()).toContain("Last acceptance · None since startup");
    const prior = { ...idle, lastSuccess: { Postmark: "2026-12-01T09:30:00Z" } };
    await show(prior);
    expect(labels()).toContain("Last acceptance · 1 Dec, 11:30 SAST");
    await act(async () => activity.unmount());
  });

  test("latency has its own label and successful calls stay local to their API instance", async () => {
    const state:any = ops();
    state.data.instance = {id:"one"};
    const web = {id:"web",name:"Web app",status:"failed",source:"API p95 1190 ms",latency_only:true};
    const peak = {route:"GET /api/live-listings",peak_ms:2150,status:200,at:state.data.observed_at};
    const traffic = {...RESPONSES["/api/operations/flows"],provider_last_success:{TransUnion:"2026-12-01T09:30:00Z"},
      sources:{web:{...row("web"),latency_only:true,slowest_routes:[peak]}}};
    state.data.topology = {minutes:5, instance:"one", nodes:[web,{id:"vehicle_reports", providers:["TransUnion","Kredo"]}],
      flows:[row("Kredo")], traffic, edges:[]};
    await render(<OperationsScreen ops={state} onBack={jest.fn()} />);
    await fireEvent.press(screen.getByTestId("ops-wall"));
    const wall = buildWall(mockWall.input, Date.now());
    expect(nodeLabel(wall.node("web"))).toBe("Slow");
    expect(nodeLabel({...web,latency_only:false})).toBe("failed");
    expect(providerLabel(row("Kredo",{status:"failed",failures:0}))).toBe("Slow");
    expect(providerLabel(row("Kredo",{status:"failed",failures:1}))).toBe("Critical");
    expect(wall.traffic.sources.web.slowest_routes).toEqual([peak]);
    expect(wall.quiet).toEqual(["TransUnion"]);
    expect(wall.lastSuccess.TransUnion).toBe("2026-12-01T09:30:00Z");
    expect(wall.providers).toHaveLength(1);
    const frame = snapshotView({...state.data,instance:{id:"two"}}, "live");
    const switched = buildWall({...mockWall.input,frame}, Date.now());
    expect(switched.lastSuccess).toEqual({});
    expect(switched.traffic).toBeUndefined();
  });

  test("the wall reuses unchanged readings and updates the display for fresh data", async () => {
    const state = ops();
    const { rerender } = await render(<OperationsScreen ops={state} onBack={jest.fn()} />);
    await fireEvent.press(screen.getByTestId("ops-wall"));
    await waitFor(() => expect(mockWall.input.db.data).toBeTruthy());
    const previous = mockWall.input;
    await rerender(<OperationsScreen ops={{...state}} onBack={jest.fn()} />);
    expect(mockWall.input).toBe(previous);
    await rerender(<OperationsScreen ops={{...state, receivedAt:state.receivedAt + 10000}} onBack={jest.fn()} />);
    expect(mockWall.input.at).toBe(state.receivedAt + 10000);
  });

  test("each header shortcut opens its own wall and returns to the previous tab", async () => {
    const setScope = jest.fn();
    await render(<OperationsScreen ops={{ ...ops(), setScope }} onBack={jest.fn()} />);
    expect(screen.getByTestId("ops-nav-security")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("ops-nav-runbooks"));
    for (const [label, exit, scope] of [
      ["Operations NOC", "wall-exit-action", { view: "wall", minutes: 5, paused: false }],
      ["Security NOC", "security-exit-action", { view: "securityWall", minutes: 15, paused: true }],
      ["Billing NOC", "billing-exit-action", { view: "billing", minutes: 5, paused: true }],
    ] as const) {
      await fireEvent.press(screen.getByRole("button", { name: label }));
      const close = await screen.findByTestId(exit);
      expect(screen.queryByTestId("ops-noc-shortcuts")).toBeNull();
      expect(setScope).toHaveBeenLastCalledWith(scope);
      await fireEvent.press(close);
      expect(screen.getByTestId("ops-nav-runbooks").props.accessibilityState.selected).toBe(true);
      expect(setScope).toHaveBeenLastCalledWith({ view: "runbooks", minutes: 5 });
    }
  });

  test("a server without Security hides both entry points and closes an active security wall", async () => {
    const state = ops();
    const { rerender } = await render(<OperationsScreen ops={state} onBack={jest.fn()} />);
    await fireEvent.press(screen.getByTestId("ops-security-wall"));
    const disabled = { ...state, data: { ...state.data, features: { security: false } } };
    await rerender(<OperationsScreen ops={disabled} onBack={jest.fn()} />);
    expect(screen.queryByTestId("security-exit-action")).toBeNull();
    expect(screen.queryByTestId("ops-security-wall")).toBeNull();
    expect(screen.queryByTestId("ops-nav-security")).toBeNull();
    expect(screen.getByTestId("ops-wall")).toBeTruthy();
    expect(screen.getByTestId("ops-nav-billing")).toBeTruthy();
    await rerender(<OperationsScreen ops={state} onBack={jest.fn()} />);
    expect(screen.getByTestId("ops-security-wall")).toBeTruthy();
  });

  test("the wall display opens full screen and closes again", async () => {
    await render(<OperationsScreen ops={ops()} onBack={jest.fn()} />);
    await fireEvent.press(screen.getByTestId("ops-wall"));
    expect(screen.getByTestId("noc-wall")).toBeTruthy();
    expect(mockWall.input.frame.phase).toBe("live");
    await fireEvent.press(screen.getByTestId("wall-exit-action"));
    expect(screen.queryByTestId("noc-wall")).toBeNull();
  });

  test("the wall only acknowledges a fresh open record with an explicit grant and a valid note", async () => {
    const state = ops();
    state.act.mockImplementation(async () => true);
    Object.assign(state.data, {
      shared_status: "available", controls: { can_acknowledge: true },
      shared: { open_total: 102, instances: [], incidents: [
        {id: "rec", service:"api", message:"Slow requests", severity:"P2"},
        {id: "old", service:"api", message:"Old", severity:"P2", resolved_at: "2026-12-13T09:00:00Z"},
      ] },
    });
    await render(<OperationsScreen ops={state} onBack={jest.fn()} />);
    await fireEvent.press(screen.getByTestId("ops-wall"));
    expect(mockWall.input.frame.open).toBe(102);
    const send=mockWall.onAcknowledge;
    for(const [key,text] of [["missing","Checking"],["old","Closed"],["rec","  a "],["rec","x".repeat(501)]]){
      expect(await send(key,text)).toBe(false);
    }
    expect(state.act).not.toHaveBeenCalled();
    await act(async()=>{expect(await send("rec","  Investigating  ")).toBe(true)});
    expect(state.act).toHaveBeenCalledWith("acknowledge","rec","Investigating");
    expect(await mockWall.onAcknowledge("rec","Duplicate")).toBe(false);
  });

  test("on-demand wall does not wake database diagnostics until Inspect and shows missing readings neutrally",async()=>{
    const mode=process.env.EXPO_PUBLIC_APP_ECONOMY_MODE;
    process.env.EXPO_PUBLIC_APP_ECONOMY_MODE="true";
    try{
      const state=ops();
      Object.assign(state.data.database,{status:"unknown",latency_ms:null,measurement:"on_demand_only"});
      await render(<OperationsScreen ops={state} onBack={jest.fn()} />);
      mockApiFetch.mockClear();
      await fireEvent.press(screen.getByTestId("ops-wall"));
      const wall=buildWall(mockWall.input,Date.now());
      expect(wall.dbTone).toBe("grey");
      expect(wall.requestDB).toBe(true);
      expect(wall.live).toBe(true);
      expect(buildWall(mockWall.input,Date.now()+301000).live).toBe(false);
      expect(await mockWall.onAcknowledge("missing","Test")).toBe(false);
      expect(mockApiFetch.mock.calls.some(([url])=>/database|endpoints|flows|topology/.test(url))).toBe(false);
      await act(async()=>{await mockWall.onInspectDB()});
      expect(mockApiFetch.mock.calls.filter(([url])=>url==="/api/operations/database?summary=true")).toHaveLength(1);
    }finally{
      if(mode===undefined)delete process.env.EXPO_PUBLIC_APP_ECONOMY_MODE;
      else process.env.EXPO_PUBLIC_APP_ECONOMY_MODE=mode;
    }
  });

  test("client TLS is visible on overview and wall and overdue jobs are visible", async () => {
    const state = ops();
    Object.assign(state.data.database, { tls: { status: "ok", detail: "TLSv1.3 verified" } });
    Object.assign(state.data, { jobs: [{ id: "trash_retention", status: "running", health: "failed", health_error: "RunOverdue", in_progress: true }] });
    await render(<OperationsScreen ops={state} onBack={jest.fn()} />);
    expect(screen.getByText("Verified client TLS")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("ops-nav-performance"));
    expect(screen.getByText("RunOverdue")).toBeTruthy();
    expect(screen.getByText("Needs attention")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("ops-wall"));
    const wall = buildWall(mockWall.input, Date.now());
    expect(wall.status).toContainEqual(expect.objectContaining({name:"Database TLS",value:"Verified"}));
    expect(wall.status).toContainEqual(expect.objectContaining({id:"jobs",tone:"red"}));
  });

  test("desktop reset removes just the workflow override and history loads only on request", async () => {
    const key = "workflow_get_cover_p95_ms";
    mockStored.thresholds = { ...DEFAULT_THRESHOLDS, [key]: { ...DEFAULT_THRESHOLDS.api_p95_ms,
      warn: 900, crit: 1200, overridden: true, inherits: "api_p95_ms", alerts: false } };
    mockStored.can_view_history = true;
    mockApiFetch.mockImplementation((path, options) => path.endsWith("/thresholds/history")
      ? Promise.resolve({ changes: [{ revision: 3, reason: "A slower upload", before: { [key]: null }, after: { [key]: { warn: 900, crit: 1200 } } }] })
      : respond(path, options));
    await render(<DesktopConsole.Provider value><ThresholdsView/></DesktopConsole.Provider>);
    await fireEvent.press(await screen.findByTestId("th-reset-" + key));
    expect(screen.getByTestId("th-" + key + "-warn").props.value).toBe("500");
    expect(mockApiFetch.mock.calls.map(([p]) => p)).toEqual(["/api/operations/thresholds?workflows=true"]);
    await fireEvent.press(screen.getByText("Change history"));
    expect(await screen.findByText("A slower upload")).toBeTruthy();
    expect(screen.getByText(/Follows API → 900 \/ 1200/)).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId("th-reason"), "Use shared levels");
    await fireEvent.press(screen.getByTestId("th-save"));
    const sent = mockApiFetch.mock.calls.find(([, o]) => o?.method === "PATCH")!;
    expect(JSON.parse(sent[1].body)).toEqual({ revision: 3, values: { [key]: null }, reason: "Use shared levels" });
  });

  test("a background refresh cannot silently move an existing draft to a new revision", async () => {
    const editor = (revision: number) => <OperationsRefresh.Provider value={{ revision, refresh: jest.fn() }}>
      <DesktopConsole.Provider value><ThresholdsView/></DesktopConsole.Provider>
    </OperationsRefresh.Provider>;
    const view = await render(editor(0));
    await fireEvent.changeText(await screen.findByTestId("th-api_p95_ms-warn"), "420");
    await fireEvent.changeText(screen.getByTestId("th-reason"), "Review timing");
    mockStored = { ...mockStored, revision: 4 };
    await view.rerender(editor(1));
    expect(await screen.findByText(/Another operator changed/)).toBeTruthy();
    expect(screen.getByTestId("th-save").props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(screen.getByText("Discard draft"));
    expect(screen.getByTestId("th-api_p95_ms-warn").props.value).toBe("500");
    expect(mockApiFetch.mock.calls.some(([, o]) => o?.method === "PATCH")).toBe(false);
  });

  test("desktop workflows compare actual limits and inspect the flagged row without a probe", async () => {
    const select = jest.fn();
    const sample = { key:"get_cover", requests:428, server_errors:0, client_errors:0, complete:true,
      p95_ms:642, previous_ms:460, status:"degraded", route:"POST /api/submissions",
      limits:{ p95_ms:{warn:500,crit:800},error_rate:{warn:.01,crit:.05} },
      series:[{at:1,requests:24,p95_ms:620},{at:61,requests:2,p95_ms:null},{at:121,requests:31,p95_ms:664}] };
    const data = { ...ops().data, workflows:{ minutes:15,end:1000,rows:[
      {...sample,key:"sign_in",status:"healthy",p95_ms:190},sample
    ]}};
    const board = (stale:boolean) => <DesktopConsole.Provider value>
      <WorkflowBoard data={data} stale={stale} setWorkflow={select} onOpenView={jest.fn()}/>
    </DesktopConsole.Provider>;
    const view = await render(board(false));
    expect(screen.getByText("Slow")).toBeTruthy();
    expect(screen.getByText(/142 ms over the warning level/)).toBeTruthy();
    await fireEvent.press(screen.getByText("Investigate Get Cover"));
    expect(select).toHaveBeenCalledWith("get_cover");
    await view.rerender(board(true));
    expect(screen.queryByText(/over the warning level/)).toBeNull();
    expect(screen.getByText("Last known workflow")).toBeTruthy();
    expect(mockApiFetch).not.toHaveBeenCalled();
  });

  test("workflow advice respects the server verdict even with nonzero failures", async () => {
    const board = (status:string, server_errors:number) => {
      const data = {...ops().data, workflows:{minutes:15,end:1000,rows:[{
        key:"sign_in", requests:654, server_errors, client_errors:0, complete:true,
        p95_ms:197, previous_ms:null, status, route:null, series:[],
        limits:{p95_ms:{warn:500,crit:800},error_rate:{warn:.01,crit:.05}}
      }]}};
      return <DesktopConsole.Provider value>
        <WorkflowBoard data={data} stale={false} onOpenView={jest.fn()}/>
      </DesktopConsole.Provider>;
    };
    const view = await render(board("healthy",1));
    expect(screen.getByText("Normal")).toBeTruthy();
    expect(screen.getByText(/654 samples · 1 failed/)).toBeTruthy();
    expect(screen.queryByText("NEEDS ATTENTION")).toBeNull();
    expect(screen.queryByText("Check Sign-in")).toBeNull();
    await view.rerender(board("degraded",7));
    expect(screen.getByText("NEEDS ATTENTION")).toBeTruthy();
    expect(screen.getByText("Check Sign-in")).toBeTruthy();
  });

  test("Performance distinguishes a partial interval with enough samples for p95", async () => {
    const state = ops();
    const sample = {key:"get_cover", requests:32, server_errors:0, client_errors:0, complete:false,
      p95_ms:633.8, previous_ms:null, status:"degraded", route:null, series:[]};
    const data = {...state.data, workflows:{minutes:15,end:1000,rows:[
      sample, {...sample,key:"sign_in",complete:true,status:"healthy",p95_ms:197},
    ]}};
    await render(<DesktopConsole.Provider value>
      <PerformanceView ops={{...state,data} as React.ComponentProps<typeof PerformanceView>["ops"]}/>
    </DesktopConsole.Provider>);
    expect(screen.getByText("15 min · Partial window")).toBeTruthy();
    expect(screen.getAllByText("Get Cover · Partial").length).toBeGreaterThan(0);
    expect(screen.getByText("Sign-in")).toBeTruthy();
    expect(screen.getByText("634 ms")).toBeTruthy();
    expect(screen.queryByText("15 completed minutes")).toBeNull();
  });

  test("one sign-in shows sampling progress and never invents a slow reading", async () => {
    const data = { ...ops().data, workflows:{ minutes:15,end:1000,rows:[
      {key:"sign_in",requests:1,server_errors:0,client_errors:0,complete:false,p95_ms:null,previous_ms:null,status:"unknown",route:null,series:[]}
    ]}};
    await render(<DesktopConsole.Provider value>
      <WorkflowBoard data={data} stale={false} onOpenView={jest.fn()}/>
    </DesktopConsole.Provider>);
    expect(screen.getByText("Partial")).toBeTruthy();
    expect(screen.getByText(/15 min · Partial window/)).toBeTruthy();
    expect(screen.getByText("1 of 20")).toBeTruthy();
    expect(screen.queryByText("p95 —")).toBeNull();
    expect(screen.queryByText("NEEDS ATTENTION")).toBeNull();
  });

  test("desktop section details follow the selected identity when rows change order", async () => {
    const open = jest.fn();
    const register = (ids:string[]) => <DesktopConsole.Provider value><OpenSection.Provider value={open}>
      <DesktopRegister title="Service map" panel="Follow the request" icon="pulse-outline"
        columns={["Service","Requests","Failed","p95"]} link={["endpoints","Endpoints"]}
        rows={ids.map(id=>({id,values:[id,4,0,"—"],testID:"row-"+id,note:"Details for "+id}))}/>
    </OpenSection.Provider></DesktopConsole.Provider>;
    const view = await render(register(["API","Postmark"]));
    await fireEvent.press(screen.getByTestId("row-Postmark"));
    await view.rerender(register(["Storage","Postmark","API"]));
    expect(screen.getByText("Details for Postmark")).toBeTruthy();
    await fireEvent.press(screen.getByText("Open Endpoints"));
    expect(open).toHaveBeenCalledWith("endpoints");
    await view.rerender(register(["API"]));
    expect(screen.getByText("Details for API")).toBeTruthy();
  });

  test("desktop separates missing values, incomplete workflows and measured zero failures", () => {
    const state = ops().data;
    const values = thresholdReadings({ ...state, workflows: { minutes: 15, end: 1000, rows: [
      { key: "photos", requests: 15, complete: false, p95_ms: null, server_errors: 0, client_errors: 0,
        previous_ms: null, status: "unknown", route: null, series: [] }] } });
    expect(values.api_error_rate).toBe(0);
    expect(values.workflow_photos_error_rate).toBeUndefined();
    expect(values.db_connections_pct).toBe(30);
    expect(values.provider_error_rate).toBeNull();
  });

  test("history comparison excludes other servers and preserves holes", () => {
    const end = Date.parse("2026-12-15T19:00:00Z");
    const points = [0, 1, 15, 25].map(minutes => ({ instance: "a", api_p95_ms: minutes || null,
      database_ms: null, at: new Date(end - minutes * 60000).toISOString() }));
    const window = historyWindow([...points, { ...points[0], instance: "b" }], "a", "api_p95_ms", end, 15);
    expect(window.current.map(p => p.v)).toEqual([1, null]);
    expect(window.previous.map(p => p.v)).toEqual([25, 15]);
    expect(window.previous[1].t).toBe(end);
  });

  test("thresholds need a reason; only the changed measure is sent, against the revision on screen", async () => {
    await render(<OperationsScreen ops={ops()} onBack={jest.fn()} />);
    await fireEvent.press(screen.getByTestId("ops-nav-thresholds"));
    await fireEvent.changeText(await screen.findByTestId("th-api_p95_ms-warn"), "400");
    expect(screen.getByTestId("th-save").props.accessibilityState?.disabled).toBe(true);
    await fireEvent.changeText(screen.getByTestId("th-reason"), "Tighter target for launch");
    await fireEvent.press(screen.getByTestId("th-save"));
    await waitFor(() => expect(mockApiFetch.mock.calls.some(([, o]) => o?.method === "PATCH")).toBe(true));
    const body = JSON.parse(mockApiFetch.mock.calls.find(([, o]) => o?.method === "PATCH")![1].body);
    expect(body).toEqual({ revision: 3, values: { api_p95_ms: { warn: 400, crit: 800 } }, reason: "Tighter target for launch" });
  });

  test("a change someone else beat is not saved and says so; a level past its range can't be saved", async () => {
    mockStored.patch = Promise.reject(Object.assign(new Error("conflict"), { status: 409 }));
    mockStored.patch.catch(() => undefined);
    await render(<OperationsScreen ops={ops()} onBack={jest.fn()} />);
    await fireEvent.press(screen.getByTestId("ops-nav-thresholds"));
    await fireEvent.changeText(await screen.findByTestId("th-api_error_rate-crit"), "7");
    expect(screen.getByText("Between 0 and 1")).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId("th-api_error_rate-crit"), "0.2");
    await fireEvent.changeText(screen.getByTestId("th-reason"), "Noisy provider week");
    await fireEvent.press(screen.getByTestId("th-save"));
    expect(await screen.findByText(/someone else changed the levels/)).toBeTruthy();
  });

  test("an admin who is not an operator sees the levels read only", async () => {
    mockStored.can_change = false;
    mockStored.change_needs = "operator";
    await render(<OperationsScreen ops={ops()} onBack={jest.fn()} />);
    await fireEvent.press(screen.getByTestId("ops-nav-thresholds"));
    expect(await screen.findByTestId("th-api_p95_ms-warn")).toBeTruthy();
    expect(screen.queryByTestId("th-save")).toBeNull();
    expect(screen.getByText(/^Defaults in use\. Read only: changing levels needs a security operator/)).toBeTruthy();
  });
});

describe("incidents: an all-clear only when it is known (#1499)", () => {
  const data = { observed_at: "2026-12-20T08:00:00Z", incidents: [], shared_status: "available", shared: { incidents: [] },
    services: [], jobs: [], instance: { id: "abc" }, controls: {} };
  const ops = (over: object = {}, phase = "live") => ({ data: { ...data, ...over }, phase, receivedAt: 1, busy: false, notice: null,
    act: jest.fn(), refresh: jest.fn() }) as any;
  const show = (reading: any, desktop = false) =>
    render(<DesktopConsole.Provider value={desktop}><IncidentsView issues={[]} ops={reading} onOpenView={() => {}} /></DesktopConsole.Provider>);

  test("an operations database that can't be used says why, not that it is switched off", async () => {
    const why = "The operations database is at schema version 8; apply operations_schema.sql (version 9). Nothing is stored or sent until then.";
    const view = await show(ops({ shared_status: "schema_outdated", shared: null, shared_problem: why }));
    expect(screen.getByText("Incidents are not being recorded")).toBeTruthy();
    expect(screen.getByText(why + " Problems the server sees right now are still listed below.")).toBeTruthy();
    expect(screen.queryByText(/switched on/)).toBeNull();
    await view.unmount();
    await show(ops({ shared_status: "not_configured", shared: null }));
    expect(screen.getByText(/until the operations database is switched on \(OPS_DATABASE_URL\)/)).toBeTruthy();
  });

  test("a live reading with its history says so; an old one or an unanswered history does not", async () => {
    const view = await show(ops());
    expect(screen.getByText("Nothing that is being checked is failing.")).toBeTruthy();
    for (const reading of [ops({ shared_status: "failed", shared: null }), ops({}, "stale"), { ...ops({}, "unreachable"), data: null }]) {
      await view.rerender(<DesktopConsole.Provider value={false}><IncidentsView issues={[]} ops={reading} onOpenView={() => {}} /></DesktopConsole.Provider>);
      expect(screen.queryByText("No open incidents")).toBeNull();
      expect(screen.queryByText("Nothing that is being checked is failing.")).toBeNull();
      expect(screen.getByText("Open incidents not known")).toBeTruthy();
    }
  });

  test("the register says loading, then failed, never an empty list, and dates each incident", async () => {
    let answer: (rows: object) => void = () => {};
    let refuse: (error: Error) => void = () => {};
    mockApiFetch.mockImplementation(() => new Promise((resolve, reject) => { answer = resolve; refuse = reject; }));
    await show(ops(), true);
    await fireEvent.press(screen.getByText("Resolved"));
    expect(screen.queryByText("No resolved incidents to display")).toBeNull();
    await act(async () => { refuse(new Error("down")); });
    expect(screen.getByText("Could not read the incidents")).toBeTruthy();
    expect(screen.queryByText("No resolved incidents to display")).toBeNull();
    await fireEvent.press(screen.getByText("Reload list"));
    await act(async () => { answer({ next: null, incidents: [{ id: "i1", severity: "P2", service: "database",
      message: "Database response exceeds 500 ms", state: "resolved", opened_at: "2026-12-01T06:05:00Z", resolved_at: "2026-12-01T07:00:00Z" }] }); });
    expect(screen.getByTestId("register-i1")).toHaveTextContent(/1 Dec, 08:05/);
  });
});
