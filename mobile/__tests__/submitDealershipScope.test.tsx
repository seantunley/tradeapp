/** #1044 review: the dealership a car is submitted for. An edited car goes to the dealership that loaded it, a scan link's
 *  car to the dealership the link was sent for, any other to the one picked: the same order SubmitRedesign uses for the
 *  TransUnion lookup and the VIN check (its own test), so a quote paid for is a quote the submit can accept. Also how
 *  the VIN check ended, sent beside the car's own VIN and never in its place (#1047 review). */
import { beforeEach, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";

jest.mock("expo-router", () => ({ useRouter: () => ({}), usePathname: () => "/", Link: "Link" }));
jest.mock("@/src/utils/features", () => ({ useFeatures: () => ({ feedDays: false, loaded: true }) }));
const mockSent: { path: string; headers: Record<string, string>; body: any }[] = [];
const mockWarn = jest.fn();
jest.mock("@/src/components/feedback/toast", () => ({ toast: { warning: (...a: unknown[]) => mockWarn(...a) } }));
let mockLeft: string[] | undefined; // the reports an edit with another VIN leaves behind (#1499)
let mockRefuse = 0; // how many of the next submits the server answers with "confirm the covers it cancels" (#1117)
jest.mock("@/src/api", () => ({
  apiFetch: async (path: string, init: any) => {
    mockSent.push({ path, headers: init.headers, body: init.body ? JSON.parse(init.body) : null });
    if (mockRefuse > 0) {
      mockRefuse -= 1;
      throw Object.assign(new Error("covers"), { status: 409, data: { detail: { code: "confirm_cover_cancellation", count: 2, token: "t1" } } });
    }
    return { id: "s1", ...(mockLeft ? { reports_left: mockLeft } : {}) };
  } }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1" } }) }));
// The picker (the group manager's choice for the next new car) says D1.
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ dealershipForNewRecord: () => ({ "X-Dealership-Id": "D1" }) }));
// eslint-disable-next-line import/first
import { draftWriter } from "@/src/features/submit/draftCheckpoint";
// eslint-disable-next-line import/first
import { useSubmitAction } from "@/src/features/submit/hooks/useSubmitAction";
// eslint-disable-next-line import/first
import type { VinCheck } from "@/src/redesign/submit/vinCheck";

const VIN = "WVWZZZAUZEW000001";

async function hookFor(over: Record<string, unknown>, linked: string | null = null) {
  const form = { feedDays: "14", photos: {}, mileage: "1000", vin: "TBC", params: {}, options: {}, markedPanels: [], reconItems: [],
    extrasOther: "", writer: draftWriter(), ...over };
  const vm = new Proxy(form as any, { get: (o, k: string) => (k in o ? o[k] : /^(set|reset|carLocation)/.test(k) ? () => {} : undefined) });
  return renderHook(() => useSubmitAction(vm, false, linked));
}
async function send(over: Record<string, unknown>, linked: string | null = null, result: VinCheck | null = null) {
  const hook = await hookFor(over, linked);
  await act(async () => { await hook.result.current.performSubmit(null, null, result); });
  return mockSent.pop()!;
}
beforeEach(() => { mockSent.length = 0; mockRefuse = 0; mockLeft = undefined; mockWarn.mockClear(); });

it("names the reports that stay with the old version when an edit changed the VIN", async () => {
  mockLeft = [];
  await send({ resubmitFromId: "car-1" });
  expect(mockWarn).not.toHaveBeenCalled();
  mockLeft = ["Ownership", "Spec data"];
  await send({ resubmitFromId: "car-1" });
  expect(mockWarn).toHaveBeenCalledWith("Reports not moved", expect.stringContaining("Ownership, Spec data."));
});

it("sends a new car to the dealership picked", async () => {
  expect((await send({})).headers).toEqual(expect.objectContaining({ "X-Dealership-Id": "D1" }));
});

it("sends a scan link's car to the dealership the link was sent for", async () => {
  expect((await send({}, "D5")).headers).toEqual(expect.objectContaining({ "X-Dealership-Id": "D5" }));
});

it("sends an edited car to the dealership that loaded it, whatever the picker says", async () => {
  const sent = await send({ resubmitFromId: "car-1", resubmitDealershipId: "D9" });
  expect(sent.path).toContain("/api/submissions/car-1/resubmit");
  expect(sent.headers).toEqual(expect.objectContaining({ "X-Dealership-Id": "D9" }));
});

const OUTCOMES: [VinCheck | null, boolean, boolean][] = [
  ["ok", false, false], ["skipped", true, false], ["unchecked", false, true], ["unchecked-skipped", true, true],
  [null, false, false], // a screen that doesn't run the check
];
const flags = (body: any) => [body.vin_warning_skipped ?? false, body.vin_check_unavailable ?? false];

it.each([["a new car", {}], ["an edited car", { resubmitFromId: "car-1", resubmitDealershipId: "D9" }]])(
  "sends %s with its own VIN and how the VIN check ended beside it", async (_name, over) => {
    for (const [result, skipped, unavailable] of OUTCOMES) {
      const { body } = await send({ vin: VIN, ...over }, null, result);
      expect(body.vin).toBe(VIN);
      expect(flags(body)).toEqual([skipped, unavailable]);
    }
  });

it("keeps both through the confirmation of cancelled covers", async () => {
  for (const [result, skipped, unavailable] of OUTCOMES) {
    mockRefuse = 1;
    const hook = await hookFor({ vin: VIN, resubmitFromId: "car-1", resubmitDealershipId: "D9" });
    await act(async () => { await hook.result.current.performSubmit(null, null, result); });
    expect(hook.result.current.coverConfirm).toMatchObject({ token: "t1" });
    await act(async () => { await hook.result.current.confirmCoverCancellation(); });
    const [first, again] = mockSent.splice(0);
    for (const { body } of [first, again]) {
      expect(body.vin).toBe(VIN);
      expect(flags(body)).toEqual([skipped, unavailable]);
    }
  }
});
