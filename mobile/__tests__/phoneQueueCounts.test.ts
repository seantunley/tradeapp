import { it, expect } from "@jest/globals";
import { incomingTile, queueCount, QUEUE_SCOPE } from "@/src/features/submissions/queueCounts";

it("keeps a capped queue distinct from an exact count even when no new cars are visible", () => {
  expect(queueCount(undefined)).toBe("0");
  expect(queueCount(undefined, true)).toBe("0+");
  expect(queueCount(4000, true)).toBe("4,000+");
  expect(incomingTile(3998, true)).toEqual({ badge: "3,998+", hint: `3,998+ incoming. ${QUEUE_SCOPE}` });
  expect(incomingTile(0, true).badge).toBe("0+");
  expect(incomingTile(0, false)).toEqual({ hint: "No incoming submissions" });
  expect(incomingTile(null, false).badge).toBeUndefined();
  expect(incomingTile(7, false).badge).toBe("7");
});
