import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { AppState } from "react-native";
import { ReadMeter } from "@/src/features/operations/readMeter";
import { act, renderHook } from "@testing-library/react-native";

const mockFetch = jest.fn<(path: string, options?: unknown) => Promise<any>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string, options?: unknown) => mockFetch(path, options) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "admin" } }) }));

import { useOperationsData } from "@/src/features/operations/useOperationsData";
import { headline } from "@/src/features/operations/model";
import { useInsight } from "@/src/features/operations/noc/useInsight";
import { manualMonitoring, monitoringTimeout } from "@/src/features/operations/economy";

const original = process.env.EXPO_PUBLIC_APP_ECONOMY_MODE;
beforeEach(() => {
  jest.useFakeTimers();
  mockFetch.mockReset();
  mockFetch.mockImplementation(async () => ({ points: [], items: [] }));
});
afterEach(() => {
  if (original === undefined) delete process.env.EXPO_PUBLIC_APP_ECONOMY_MODE;
  else process.env.EXPO_PUBLIC_APP_ECONOMY_MODE = original;
  jest.useRealTimers();
});

test("economy mode reads snapshot and detail once and refreshes on demand", async () => {
  process.env.EXPO_PUBLIC_APP_ECONOMY_MODE = "true";
  const root = await renderHook(() => useOperationsData(true));
  const detail = await renderHook(() => useInsight("/api/operations/database", 10000));
  await act(async () => {});
  const count = mockFetch.mock.calls.length;
  expect(count).toBe(3);
  expect(mockFetch.mock.calls.some(([p]) => p.includes("/deployments"))).toBe(false);
  await act(async () => { await jest.advanceTimersByTimeAsync(120000); });
  expect(mockFetch.mock.calls.length).toBe(count);
  await act(async () => { root.result.current.refresh(); detail.result.current.reload(); });
  expect(mockFetch.mock.calls.length).toBe(count + 3);
  await root.unmount();
  await detail.unmount();
});

test("normal mode restores the five-second snapshot poll", async () => {
  process.env.EXPO_PUBLIC_APP_ECONOMY_MODE = "false";
  expect(manualMonitoring()).toBe(false);
  const root = await renderHook(() => useOperationsData(true));
  await act(async () => {});
  const count = mockFetch.mock.calls.length;
  await act(async () => { await jest.advanceTimersByTimeAsync(5000); });
  expect(mockFetch.mock.calls.length).toBeGreaterThan(count);
  await root.unmount();
});

test("client timing details follow the Performance panel, including workflow reuse", async () => {
  process.env.EXPO_PUBLIC_APP_ECONOMY_MODE = "false";
  mockFetch.mockImplementation(async (path: string) => ({
    instance: { id: "api-1" }, observed_at: "2026-12-14T10:00:01Z",
    ...(path.includes("workflows=true") ? { workflows: { end: Date.parse("2026-12-14T10:00:00Z") / 1000, minutes: 15, rows: [] } } : {}),
  }));
  const root = await renderHook(() => useOperationsData(true));
  await act(async () => { await jest.advanceTimersByTimeAsync(5000); });
  await act(async () => { root.result.current.setScope!({view: "performance", minutes: 5, workflowReadings: true}); });
  await act(async () => { await jest.advanceTimersByTimeAsync(5000); });
  await act(async () => { root.result.current.setScope!({view: "database", minutes: 5}); });
  expect(mockFetch.mock.calls.map(([p]) => p).filter(p => p.includes("/snapshot"))).toEqual([
    "/api/operations/snapshot?workflows=true&client_timings=false", "/api/operations/snapshot?client_timings=false",
    "/api/operations/snapshot?workflows=true", "/api/operations/snapshot", "/api/operations/snapshot?client_timings=false",
  ]);
  await root.unmount();
});

test("the wall retains five-minute traffic between workflow reads, stops on pause and refreshes on resume", async () => {
  process.env.EXPO_PUBLIC_APP_ECONOMY_MODE = "false";
  mockFetch.mockImplementation(async (path:string) => ({
    instance:{id:"api-1"}, observed_at:"2026-12-14T10:00:01Z", database:{latency_ms:28},
    ...(path.includes("workflows=true")?{workflows:{end:Date.parse("2026-12-14T10:00:00Z")/1000,minutes:15,rows:[]}}:{})
  }));
  const root=await renderHook(()=>useOperationsData(true));
  await act(async()=>{});
  mockFetch.mockClear();
  const wall={view:"wall",minutes:5};
  await act(async()=>{root.result.current.setScope!(wall)});
  await act(async()=>{await jest.advanceTimersByTimeAsync(10000)});
  expect(mockFetch.mock.calls.map(([p])=>p)).toEqual(["/api/operations/snapshot?wall=true&workflows=true","/api/operations/snapshot?wall=true"]);
  expect(root.result.current.data?.workflows?.minutes).toBe(15);
  expect(root.result.current.wallDatabaseTrend).toEqual([28,28]);
  await act(async()=>{root.result.current.setScope!({...wall,paused:true})});
  await act(async()=>{await jest.advanceTimersByTimeAsync(90000)});
  expect(mockFetch).toHaveBeenCalledTimes(2);
  expect(root.result.current.wallDatabaseTrend).toEqual([28,28]);
  mockFetch.mockResolvedValueOnce({instance:{id:"api-2"},database:{latency_ms:null}});
  await act(async()=>{root.result.current.setScope!(wall)});
  expect(root.result.current.wallDatabaseTrend).toEqual([null]);
  expect(mockFetch.mock.calls[2][0]).toBe("/api/operations/snapshot?wall=true&workflows=true");
  await root.unmount();
});


test("no snapshot, history or detail polls in background, then one read per visible source", async () => {
  process.env.EXPO_PUBLIC_APP_ECONOMY_MODE = "false";
  const old = AppState.currentState;
  try {
    AppState.currentState = "background";
    const root = await renderHook(() => useOperationsData(true));
    const detail = await renderHook(() => useInsight("/api/operations/database", 10000));
    await act(async () => { await jest.advanceTimersByTimeAsync(60000); });
    expect(mockFetch).not.toHaveBeenCalled();
    AppState.currentState = "active";
    await act(async () => { await jest.advanceTimersByTimeAsync(2000); });
    expect(mockFetch).toHaveBeenCalledTimes(3);
    expect(mockFetch.mock.calls.some(([p])=>p.endsWith("snapshot?workflows=true&client_timings=false"))).toBe(true);
    mockFetch.mockClear();
    await act(async () => { root.result.current.setScope!({view:"topology", minutes:15}); });
    expect(mockFetch.mock.calls.map(([p])=>p)).toEqual(["/api/operations/snapshot?topology_minutes=15&client_timings=false"]);
    await root.unmount();
    await detail.unmount();
  } finally {
    AppState.currentState = old;
  }
});

test("acknowledgement sends a note, retirement sends a reason, and errors remain visible", async () => {
  process.env.EXPO_PUBLIC_APP_ECONOMY_MODE = "true";
  const root = await renderHook(() => useOperationsData(true));
  mockFetch.mockImplementation(async (p) => {
    if (p.endsWith("/acknowledge")) throw {status:403, data:{detail:"Operator needed"}};
    return {};
  });
  await act(async () => { expect(await root.result.current.act("acknowledge","i1","  Checking storage  ")).toBe(false); });
  const bodyFor = (action:string) => JSON.parse((mockFetch.mock.calls.find(([p])=>p.endsWith("/"+action))![1] as any).body);
  expect(bodyFor("acknowledge")).toEqual({incident_id:"i1",note:"Checking storage"});
  expect(root.result.current.notice?.text).toContain("Operator needed");
  await act(async () => { await root.result.current.act("close-retired","i1","Replaced server","old"); });
  expect(bodyFor("close-retired")).toMatchObject({reason:"Replaced server",instance:"old"});
  expect(bodyFor("close-retired")).not.toHaveProperty("note");
  await root.unmount();
});

test("the local console meter records totals only when enabled", async () => {
  const m = new ReadMeter();
  await m.track("overview",async()=>({}));
  expect(m.totals.size).toBe(0);
  m.toggle();
  await m.track("overview",async()=>({text:"private"}));
  await expect(m.track("overview",async()=>{throw new Error("failed");})).rejects.toThrow("failed");
  expect(m.totals.get("overview")).toMatchObject({reads:2,failed:1});
  expect(JSON.stringify([...m.totals])).not.toContain("private");
  m.toggle();
  await m.track("overview",async()=>({}));
  expect(m.totals.get("overview")?.reads).toBe(2);
});

test("unchanged workflow minutes transfer once and never carry across servers", async () => {
  process.env.EXPO_PUBLIC_APP_ECONOMY_MODE = "false";
  let server="A";
  const end=1800000000;
  mockFetch.mockImplementation(async (p:string) => ({
    observed_at:new Date(end*1000+5000).toISOString(), instance:{id:server},
    ...(p.includes("workflows=true") ? {workflows:{end,minutes:15,rows:[]}} : {}),
  }));
  const root = await renderHook(() => useOperationsData(true));
  await act(async () => { await jest.advanceTimersByTimeAsync(5000); });
  expect(root.result.current.data?.workflows?.end).toBe(end);
  expect(mockFetch.mock.calls.filter(([p])=>p.includes("workflows=true"))).toHaveLength(1);
  server="B";
  await act(async () => { await jest.advanceTimersByTimeAsync(5000); });
  expect(root.result.current.data?.workflows).toBeUndefined();
  await act(async () => { await jest.advanceTimersByTimeAsync(5000); });
  expect(root.result.current.data?.workflows?.end).toBe(end);
  expect(mockFetch.mock.calls.filter(([p])=>p.includes("workflows=true"))).toHaveLength(2);
  await root.unmount();
});

test("investigating a failed workflow never turns the next service-only poll into a recovery", async () => {
  process.env.EXPO_PUBLIC_APP_ECONOMY_MODE = "false";
  const end = 1800000000;
  const workflow = { key: "trust_report", requests: 100, server_errors: 10, p95_ms: 1200, status: "failed" };
  mockFetch.mockImplementation(async path => ({
    observed_at: new Date(end * 1000 + 5000).toISOString(), instance: { id: "A" },
    services: [{ id: "api", status: "healthy" }], database: { status: "healthy" },
    ...(path.includes("workflows=true") ? { workflows: { end, minutes: 15, rows: [workflow] } } : {}),
  }));
  const root = await renderHook(() => useOperationsData(true));
  const status = () => headline(root.result.current.phase, root.result.current.data, []);
  expect(status()).toMatchObject({ level: "down", title: "Trust Report needs attention" });
  await act(async () => { root.result.current.setScope!({ view: "endpoints", minutes: 15 }); });
  expect(status()).toMatchObject({ level: "none", title: expect.stringContaining("Workflows not assessed") });
  await act(async () => { await jest.advanceTimersByTimeAsync(5000); });
  expect(status().level).toBe("none");
  expect(mockFetch.mock.calls.filter(([p]) => p.includes("workflows=true"))).toHaveLength(1);
  await act(async () => { root.result.current.setScope!({ view: "overview", minutes: 15 }); });
  expect(status().level).toBe("down");
  await root.unmount();
});

test("only development economy mode extends client diagnostic deadlines", () => {
  process.env.EXPO_PUBLIC_APP_ECONOMY_MODE = "true";
  expect(monitoringTimeout(8000)).toBe(45000);
  process.env.EXPO_PUBLIC_APP_ECONOMY_MODE = "false";
  expect(monitoringTimeout(8000)).toBe(8000);
});
