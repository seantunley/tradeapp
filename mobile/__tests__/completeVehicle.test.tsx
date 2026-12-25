/** A car loaded "Vehicle unseen", completed once its deal is done (#1533): offered with Deal done and skippable, then
 *  Submit's Recon, Service history and Condition steps saved on the same car. */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react-native";
import React from "react";

type Init = { method?: string; body?: string; generation?: number };
const mockApi = jest.fn<(url: string, init?: Init) => Promise<any>>();
const mockConfirm = jest.fn<(options: { title: string; message: string; confirmLabel: string; cancelLabel: string }) => Promise<boolean>>();
const mockSuccess = jest.fn();
const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
let mockDesk = true;
jest.mock("@/src/api", () => ({ apiFetch: (url: string, init?: Init) => mockApi(url, init), setRecordDealership: jest.fn() }));
jest.mock("@/src/components/feedback/dialog", () => ({ dialog: { confirm: mockConfirm }, useDialog: () => ({ confirm: mockConfirm }) }));
jest.mock("@/src/components/feedback/toast", () => ({ toast: { success: (...a: unknown[]) => mockSuccess(...a), error: jest.fn(), warning: jest.fn(), info: jest.fn() } }));
jest.mock("@/src/redesign/tokens", () => ({ ...jest.requireActual<object>("@/src/redesign/tokens"), useDesk: () => mockDesk }));
jest.mock("expo-router", () => ({ useRouter: () => mockRouter, useLocalSearchParams: () => ({ id: "car" }), useNavigation: () => ({ setParams: jest.fn() }) }));
jest.mock("react-native-safe-area-context", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  return { SafeAreaView: View, useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) };
});
jest.mock("@/src/redesign/Page", () => {
  const { View, Text } = jest.requireActual<typeof import("react-native")>("react-native");
  const React = jest.requireActual<typeof import("react")>("react");
  return { Page: ({ children }: any) => React.createElement(View, null, children),
    PageHead: ({ title, sub, right }: any) => React.createElement(View, null, React.createElement(Text, null, title), React.createElement(Text, null, sub), right) };
});
// The parts diagram has its own tests; the recon lines here are the real ones.
jest.mock("@/src/redesign/submit/PanelMap", () => ({ PanelMap: () => null }));
const { CompleteVehicle } = require("@/src/redesign/vehicle/CompleteVehicle");
const { CompleteVehicleButton } = require("@/src/redesign/vehicle/completeOffer");
const { useOutcome } = require("@/src/redesign/vehicle/useOutcome");
const { unsavedWork } = require("@/src/utils/unsavedWork");

const URL = "/api/submissions/car/condition";
const CAR = { id: "car", reference: "TA-1001", name: "2021 Ford Ranger", revision: 3, dealership_id: "D", can_complete: true };
const saves = () => mockApi.mock.calls.filter(([, init]) => init?.method === "POST");
const press = (id: string) => fireEvent.press(screen.getByTestId(id));

beforeEach(() => {
  jest.clearAllMocks();
  mockDesk = true;
  mockConfirm.mockReset().mockResolvedValue(false);
  mockApi.mockReset().mockImplementation(async (_url, init) => (init?.method === "POST" ? { told: 2 } : CAR));
});

describe("the offer with Deal done", () => {
  const record = async (sub: object, answer: object) => {
    mockApi.mockImplementation(async () => ({ deal: answer }));
    const { result } = await renderHook(() => useOutcome({ id: "car", deal: { done: null }, ...sub }, () => {}, []));
    await act(async () => { result.current.setDraft({ outcome: "done", buyer: "stock", final: 90000 }); });
    await act(async () => { await result.current.save(); });
  };

  it("opens the page when the dealer says yes, and nothing else when they skip", async () => {
    await record({ unseen: true }, { done: true });
    expect(mockConfirm).toHaveBeenCalledTimes(1);
    const asked = mockConfirm.mock.calls[0][0];
    expect([asked.confirmLabel, asked.cancelLabel]).toEqual(["Add details", "Skip"]);
    expect(asked.message).toContain("The valuation and the deal stay as they are.");
    expect(mockRouter.push).not.toHaveBeenCalled();
    expect(saves()).toHaveLength(0);
    mockConfirm.mockResolvedValue(true);
    await record({ unseen: true }, { done: true });
    expect(mockRouter.push).toHaveBeenCalledWith("/vehicle/complete/car");
  });

  it.each([
    ["a car that was seen", { unseen: false }, { done: true }],
    ["a deal already done", { unseen: true, deal: { done: true } }, { done: true }],
    ["no deal", { unseen: true }, { done: false }],
  ])("is not made for %s", async (_name, sub, answer) => {
    await record(sub, answer);
    expect(mockApi).toHaveBeenCalled();
    expect(mockConfirm).not.toHaveBeenCalled();
  });
});

describe("the page", () => {
  it("asks for what Submit asks, saves it on the same car and says who will be told", async () => {
    await render(<CompleteVehicle id="car" />);
    await screen.findByText("2021 Ford Ranger · TA-1001 · Step 1 of 3");
    await press("continue"); // recon may be empty: nothing needed fixing
    await press("continue");
    expect(screen.getByTestId("complete-error").props.children).toBe("Please choose the service history.");
    await press("svc-None");
    expect(screen.queryByTestId("complete-error")).toBeNull(); // answered: no longer asked for
    await press("continue");
    await press("complete-save");
    expect(saves()).toHaveLength(0);
    expect(screen.getByTestId("complete-error")).toBeTruthy();
    await press("overall-Good");
    expect(unsavedWork()).toBe(true);
    await press("complete-save");
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith("/vehicle/car"));
    expect(saves()).toHaveLength(1);
    expect(saves()[0][0]).toBe(URL);
    const body = JSON.parse(saves()[0][1]!.body!);
    expect(body).toMatchObject({ revision: 3, overall_condition: "Good", paint_evidence: false, accident_damage: false,
      reconditioning_items: [], marked_panels: [], panel_photos: {} });
    for (const area of ["mechanical", "cosmetic", "interior", "history"]) expect(body[`${area}_condition`]).toBeGreaterThan(0);
    expect(body.service_history).toBeTruthy();
    // Nothing of the valuation is sent: the server refuses anything but these answers.
    expect(Object.keys(body).filter((key) => /price|quote|mileage$|trade|photos$/.test(key))).toEqual(["last_service_mileage", "panel_photos"]);
    expect(mockSuccess).toHaveBeenCalledWith("Condition and recon added", "The 2 dealers who covered this vehicle will be told.");
  });

  it("can be left untouched, and asks first once something is entered", async () => {
    mockDesk = false;
    const page = await render(<CompleteVehicle id="car" />);
    await fireEvent.press(await screen.findByTestId("complete-skip"));
    expect(mockConfirm).not.toHaveBeenCalled();
    expect(mockRouter.replace).toHaveBeenCalledWith("/vehicle/car");
    mockRouter.replace.mockClear();
    await press("continue");
    await press("svc-None");
    await press("complete-skip");
    expect(mockConfirm).toHaveBeenCalledTimes(1);
    expect(mockRouter.replace).not.toHaveBeenCalled(); // stayed
    mockConfirm.mockResolvedValue(true);
    await press("complete-skip");
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith("/vehicle/car"));
    expect(saves()).toHaveLength(0);
    await page.unmount();
    expect(unsavedWork()).toBe(false);
  });

  it("keeps the answers when the save fails", async () => {
    mockApi.mockImplementation(async (_url, init) => { if (init?.method === "POST") throw new Error("offline"); return CAR; });
    await render(<CompleteVehicle id="car" />);
    await screen.findByTestId("continue");
    await press("continue");
    await press("svc-None");
    await press("continue");
    await press("overall-Good");
    await press("complete-save");
    await waitFor(() => expect(screen.getByTestId("complete-save").props.accessibilityState?.disabled).toBeFalsy());
    expect(mockRouter.replace).not.toHaveBeenCalled();
    expect(unsavedWork()).toBe(true);
  });

  it("shows no form for a car that can't be completed", async () => {
    mockApi.mockResolvedValue({ ...CAR, can_complete: false });
    await render(<CompleteVehicle id="car" />);
    await fireEvent.press(await screen.findByTestId("complete-back"));
    expect(mockRouter.replace).toHaveBeenCalledWith("/vehicle/car");
    expect(screen.queryByTestId("continue")).toBeNull();
  });
});

it("opens later from the car's Condition & recon", async () => {
  await render(<CompleteVehicleButton id="car" />);
  await press("complete-vehicle");
  expect(mockRouter.push).toHaveBeenCalledWith("/vehicle/complete/car");
});
