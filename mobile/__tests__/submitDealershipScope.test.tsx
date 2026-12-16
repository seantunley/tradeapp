/** #1044 review: the dealership a car is submitted for. An edited car goes to the dealership that loaded it, a scan link's
 *  car to the dealership the link was sent for, any other to the one picked: the same order SubmitRedesign uses for the
 *  TransUnion lookup and the VIN check (its own test), so a quote paid for is a quote the submit can accept. */
import { beforeEach, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";

jest.mock("expo-router", () => ({ useRouter: () => ({}), usePathname: () => "/", Link: "Link" }));
jest.mock("@/src/utils/features", () => ({ useFeatures: () => ({ feedDays: false, loaded: true }) }));
const mockSent: { path: string; headers: Record<string, string> }[] = [];
jest.mock("@/src/api", () => ({
  apiFetch: async (path: string, init: any) => { mockSent.push({ path, headers: init.headers }); return { id: "s1" }; } }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1" } }) }));
// The picker (the group manager's choice for the next new car) says D1.
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ dealershipForNewRecord: () => ({ "X-Dealership-Id": "D1" }) }));
// eslint-disable-next-line import/first
import { useSubmitAction } from "@/src/features/submit/hooks/useSubmitAction";

async function send(over: Record<string, unknown>, linked: string | null = null) {
  const form = { feedDays: "14", photos: {}, mileage: "1000", vin: "TBC", params: {}, options: {}, markedPanels: [], reconItems: [],
    extrasOther: "", ...over };
  const vm = new Proxy(form as any, { get: (o, k: string) => (k in o ? o[k] : /^(set|reset)/.test(k) ? () => {} : undefined) });
  const hook = await renderHook(() => useSubmitAction(vm, false, linked));
  await act(async () => { await hook.result.current.performSubmit(); });
  return mockSent.pop()!;
}
beforeEach(() => { mockSent.length = 0; });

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
