/** #829: the deal log is for managers only, and groups entries by SAST day (newest day first). */
jest.mock("@/src/api", () => ({ apiFetch: jest.fn() }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: null }) }));
import { byDay, canSeeDealLog, type DealLogEntry } from "@/src/redesign/vehicle/DealLog";

const entry = (at: string, what: string): DealLogEntry => ({ at, what, who: "TradeAPP", dealership: null, detail: null, kind: "vehicle", device: "" });

test("only dealership managers see the deal log", () => {
  expect(canSeeDealLog({ role: "dealer", is_manager: true })).toBe(true);
  expect(canSeeDealLog({ role: "dealer", is_pricing_agent: true })).toBe(true);
  expect(canSeeDealLog({ role: "dealer", dealer_group_id: "g1" })).toBe(true);
  expect(canSeeDealLog({ role: "dealer", is_manager: false })).toBe(false);
  expect(canSeeDealLog({ role: "admin", is_manager: true })).toBe(false);
  expect(canSeeDealLog(null)).toBe(false);
});

test("entries are grouped by SAST day, newest first", () => {
  const days = byDay([
    entry("2026-12-09T21:30:00+00:00", "Submitted the vehicle"), // 23:30 SAST, 9 Dec
    entry("2026-12-09T22:30:00+00:00", "Completed the checks"), // 00:30 SAST, 10 Dec
    entry("2026-12-10T08:00:00+00:00", "Placed a cover"),
  ]);
  expect(days.map(d => [d.day, d.entries.map(e => e.what)])).toEqual([
    ["10 Dec 2026", ["Placed a cover", "Completed the checks"]],
    ["9 Dec 2026", ["Submitted the vehicle"]],
  ]);
});
