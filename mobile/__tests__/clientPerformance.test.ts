import { expect, test } from "@jest/globals";
import { apiTarget } from "@/src/utils/clientPerformance";
test("only allowlisted route labels leave the client", () => {
  expect(apiTarget("/api/submissions/private-id/covers?access_token=secret")).toBe("vehicle_covers");
  expect(apiTarget("/api/submissions/my?filter=secret")).toBe("submissions");
  expect(apiTarget("/api/auth/login")).toBeNull();
  expect(apiTarget("/api/submissions/private-id/photos/hash")).toBeNull();
});
