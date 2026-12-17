import { expect, jest, test } from "@jest/globals";
import { apiTarget, statusFamily } from "@/src/utils/clientPerformance";
test("only allowlisted route labels leave the client", () => {
  expect(apiTarget("/api/submissions/private-id/covers?access_token=secret")).toBe("vehicle_covers");
  expect(apiTarget("/api/submissions/my?filter=secret")).toBe("submissions");
  expect(apiTarget("/api/auth/login")).toBeNull();
  expect(apiTarget("/api/submissions/private-id/photos/hash")).toBeNull();
});

test("new resource targets never disclose IDs, parameters or grants", () => {
  expect(apiTarget("/api/trading-desk/access?ignored=private")).toBe("desk_access");
  expect(apiTarget("/api/trading-desk/receiving?ignored=private")).toBe("desk_receiving");
  expect(apiTarget("/api/trading-desk/giving?ignored=private")).toBe("desk_giving");
  expect(apiTarget("/api/live-listings?ignored=private")).toBe("market_search");
  expect(apiTarget("/api/trading-desk/other")).toBeNull();
  expect(apiTarget("/api/auth/session?ignored=private")).toBe("session_check");
  expect(apiTarget("/api/dealer/home-analytics?date=private")).toBe("home_analytics");
  expect(apiTarget("/api/dealer/recent-submissions-ticker")).toBe("home_ticker");
  expect(apiTarget("/api/dealer/private")).toBeNull();
  expect(apiTarget("/api/auth/me")).toBe("auth_bootstrap");
  expect(apiTarget("/api/changes/wait?after=private")).toBeNull();
  expect(apiTarget("/api/changes")).toBeNull();
  expect(apiTarget("/api/cover/home-history")).toBe("cover_home_history");
  expect(apiTarget("/api/cover/received-batch?ids=private")).toBe("received_covers_batch");
  expect(apiTarget("/api/cover/submissions/secret/preview")).toBe("cover_preview");
  expect(apiTarget("/api/cover/submissions/secret")).toBe("cover_detail");
  expect(apiTarget("/api/submissions/private/media")).toBe("vehicle_media");
  expect(statusFamily(201)).toBe("2xx");
  expect(statusFamily(403)).toBe("4xx");
  expect(statusFamily(503)).toBe("5xx");
  expect(statusFamily()).toBe("no_response");
  expect(statusFamily(999)).toBe("no_response");
});


test("normalizes navigation intent without retaining route parameters", () => {
  const { navigationTarget } = require("@/src/utils/navigationPerformance");
  expect(navigationTarget("/(app)/vehicle/secret-id?private=1")).toBe("vehicle");
  expect(navigationTarget("/cover/secret-id")).toBe("cover_detail");
  expect(navigationTarget("/history")).toBe("history");
  expect(navigationTarget("/profile")).toBeNull();
});

test("a disabled server stops uploads until the next session", async () => {
  const previous = process.env.EXPO_PUBLIC_CLIENT_PERF_ENABLED;
  process.env.EXPO_PUBLIC_CLIENT_PERF_ENABLED = "true";
  jest.useFakeTimers();
  const random = jest.spyOn(Math, "random").mockReturnValue(0);
  try {
    await jest.isolateModulesAsync(async () => {
      const perf = require("@/src/utils/clientPerformance");
      const auth = require("@/src/context/authGeneration");
      const send = jest.fn<() => Promise<number>>().mockResolvedValue(404);
      perf.configureClientPerformance(send);
      const record = () => perf.recordPerfDuration("screen", "home", "first", "ok", 10, auth.authGeneration());
      record();
      await jest.advanceTimersByTimeAsync(30000);
      record();
      await jest.advanceTimersByTimeAsync(30000);
      expect(send).toHaveBeenCalledTimes(1);
      auth.bumpAuthGeneration();
      record();
      await jest.advanceTimersByTimeAsync(30000);
      expect(send).toHaveBeenCalledTimes(2);
    });
  } finally {
    random.mockRestore();
    jest.useRealTimers();
    if (previous === undefined) delete process.env.EXPO_PUBLIC_CLIENT_PERF_ENABLED;
    else process.env.EXPO_PUBLIC_CLIENT_PERF_ENABLED = previous;
  }
});

test("phase signals settle only once and a later session cannot receive them", async () => {
  const previous = process.env.EXPO_PUBLIC_CLIENT_PERF_ENABLED;
  process.env.EXPO_PUBLIC_CLIENT_PERF_ENABLED = "true";
  jest.useFakeTimers();
  const random = jest.spyOn(Math, "random").mockReturnValue(0);
  try {
    await jest.isolateModulesAsync(async () => {
      const perf = require("@/src/utils/clientPerformance");
      const auth = require("@/src/context/authGeneration");
      const { startPhase } = require("@/src/utils/performancePhases");
      const send = jest.fn<(events: unknown[]) => Promise<number>>().mockResolvedValue(202);
      perf.configureClientPerformance(send);
      const stale = startPhase("cover_report", "viewer_load");
      auth.bumpAuthGeneration();
      stale("ok");
      const ready = startPhase("owner_report", "pdf_ready");
      ready("ok");
      ready("cancelled");
      const photo = startPhase("gallery", "photo_wait");
      photo("cancelled");
      photo("ok");
      await jest.advanceTimersByTimeAsync(30000);
      expect(send).toHaveBeenCalledTimes(1);
      expect(send.mock.calls[0][0]).toEqual([
        expect.objectContaining({ kind: "phase", target: "owner_report", cohort: "pdf_ready", outcome: "ok" }),
        expect.objectContaining({ kind: "phase", target: "gallery", cohort: "photo_wait", outcome: "cancelled" }),
      ]);
    });
  } finally {
    random.mockRestore();
    jest.useRealTimers();
    if (previous === undefined) delete process.env.EXPO_PUBLIC_CLIENT_PERF_ENABLED;
    else process.env.EXPO_PUBLIC_CLIENT_PERF_ENABLED = previous;
  }
});
