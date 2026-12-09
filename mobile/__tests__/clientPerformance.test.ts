import { expect, test } from "@jest/globals";
import { apiTarget, statusFamily } from "@/src/utils/clientPerformance";
test("only allowlisted route labels leave the client", () => {
  expect(apiTarget("/api/submissions/private-id/covers?access_token=secret")).toBe("vehicle_covers");
  expect(apiTarget("/api/submissions/my?filter=secret")).toBe("submissions");
  expect(apiTarget("/api/auth/login")).toBeNull();
  expect(apiTarget("/api/submissions/private-id/photos/hash")).toBeNull();
});

test("new resource targets never disclose IDs, parameters or grants", () => {
  expect(apiTarget("/api/auth/me")).toBe("auth_bootstrap");
  expect(apiTarget("/api/changes/wait?after=private")).toBe("change_wait");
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
