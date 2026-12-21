import { expect, it, jest } from "@jest/globals";
import { act, renderHook, waitFor } from "@testing-library/react-native";
import { useReconPreference } from "@/src/redesign/recon/preference";

let mockActing = "dealer-A";
let mockUser = "first";
const mockSave = jest.fn<() => Promise<boolean>>().mockResolvedValue(true);
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { role: "dealer", id: mockUser } }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => mockActing }));
jest.mock("@/src/utils/storage", () => ({ storage: { getItem: async () => false, setItem: () => mockSave() } }));

it("requires opt-in per user and dealership and fails closed on save errors", async () => {
  const { result, rerender } = await renderHook(() => useReconPreference());
  await waitFor(() => expect(result.current.ready).toBe(true));
  expect(result.current.enabled).toBe(false);
  await act(async () => { result.current.select(true); });
  expect(result.current.enabled).toBe(true);
  mockActing = "dealer-B";
  await rerender(undefined);
  await waitFor(() => expect(result.current.ready).toBe(true));
  expect(result.current.enabled).toBe(false);
  mockActing = "all";
  await rerender(undefined);
  expect(result.current.dealershipId).toBeNull();
  expect(result.current.enabled).toBe(false);
  mockActing = "dealer-A";
  mockUser = "second";
  await rerender(undefined);
  await waitFor(() => expect(result.current.ready).toBe(true));
  expect(result.current.enabled).toBe(false);
  mockUser = "first";
  await rerender(undefined);
  expect(result.current.enabled).toBe(true);
  mockSave.mockResolvedValueOnce(false);
  await act(async () => { result.current.select(false); });
  expect(result.current.enabled).toBe(false);
  expect(result.current.error).toBe(true);
});
