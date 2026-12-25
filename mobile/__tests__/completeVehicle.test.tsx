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
jest.mock("@/src/components/feedback/toast", () => ({ ...jest.requireActual<object>("@/src/components/feedback/toast"), toast: { success: (...a: unknown[]) => mockSuccess(...a), error: jest.fn(), warning: jest.fn(), info: jest.fn() } }));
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
const mockPanels = jest.fn<(props: any) => void>();
jest.mock("@/src/redesign/submit/PanelMap", () => ({ PanelMap: (props: any) => { mockPanels(props); return null; } }));
jest.mock("expo-image-picker", () => ({ MediaTypeOptions: { Images: "Images" }, CameraType: { back: "back" },
  launchCameraAsync: async () => ({ canceled: false, assets: [{ uri: "photo" }] }),
  launchImageLibraryAsync: async () => ({ canceled: false, assets: [{ uri: "photo" }] }),
  requestCameraPermissionsAsync: async () => ({ granted: true }) }));
const mockConvert = jest.fn<() => Promise<string | null>>();
jest.mock("@/src/utils/photo", () => ({ ...jest.requireActual<object>("@/src/utils/photo"), toUploadDataUrl: () => mockConvert() }));
jest.mock("@/src/utils/photoUploads", () => ({ ...jest.requireActual<object>("@/src/utils/photoUploads"), uploadInBackground: jest.fn(),
  sendWithUploads: (slots: Record<string, string>, _generation: number, send: (sent: Record<string, string>) => Promise<unknown>) => send(slots) }));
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

  // Review of #1537: recon, marks and photos can be saved while the car is unseen.
  const EVIDENCE = { ...CAR, service_history: "No Service History", last_service_date: "TBC", overall_condition: "Good",
    marked_panels: [{ panel: "bonnet", state: "Dents", microns: null, recon_zar: 1200 }], panel_photo_ids: ["bonnet"],
    panel_photos: { bonnet: "/api/submissions/car/photos/abc?access_token=t" },
    reconditioning_items: [
      { category: "Tyres", label: "Tyres", area: "Front pair", amount_zar: 3000.5, photos: ["/api/submissions/car/photos/def?access_token=t"] },
      { category: "Windscreen", label: "Windscreen", amount_zar: 500, photos: [] },
      { category: "Bodywork", label: "Bodywork", body_panel: "bonnet", area: "Bonnet", amount_zar: 1200, photos: [] }] };
  const saveEvidence = async () => {
    await press("continue");
    await press("continue");
    await press("overall-Fair");
    await press("complete-save");
    await waitFor(() => expect(saves()).toHaveLength(1));
    return JSON.parse(saves()[0][1]!.body!);
  };

  it("opens with what is saved, and sends the saved lines by their place with only what changed", async () => {
    mockApi.mockImplementation(async (_url, init) => (init?.method === "POST" ? { told: 0 } : EVIDENCE));
    mockConvert.mockResolvedValue("data:image/jpeg;base64,new");
    await render(<CompleteVehicle id="car" />);
    expect((await screen.findByTestId("recon-area-0")).props.value).toBe("Front pair");
    expect(screen.getAllByLabelText("Saved photo")).toHaveLength(1);
    expect(mockPanels.mock.lastCall![0].savedPhotos).toEqual({ bonnet: EVIDENCE.panel_photos.bonnet });
    expect(mockPanels.mock.calls[0][0].vm.markedPanels).toEqual(EVIDENCE.marked_panels); // never drawn empty first
    expect(screen.queryByTestId("recon-area-2")).toBeNull(); // a marked part's cost stays with its mark
    expect(screen.queryByTestId("recon-photo-0")).toBeNull(); // a saved line keeps its photos; new ones go on a new line
    await press("complete-skip");
    expect(mockConfirm).not.toHaveBeenCalled(); // nothing entered yet

    await fireEvent.changeText(screen.getByTestId("recon-amount-1"), "750");
    await press("recon-add");
    await act(async () => { mockPanels.mock.lastCall![0].vm.updateReconItem(2, { category: "Rims" }); });
    await fireEvent.changeText(screen.getByTestId("recon-amount-2"), "900");
    await press("recon-photo-2");
    await screen.findByTestId("recon-photo-remove-2-0");
    const body = await saveEvidence();
    expect(body.reconditioning_items).toEqual([
      { index: 0 }, { index: 1, amount_zar: 750 }, { category: "Rims", area: null, amount_zar: 900, photos: ["data:image/jpeg;base64,new"] }]);
    expect(body).toMatchObject({ marked_panels: EVIDENCE.marked_panels, panel_photos: {}, service_history: "No Service History", last_service_date: null });
  });

  // An unseen car can hold a line that is only a name and a photo: a new line needs a category and an amount, this one doesn't.
  const OLDER = { ...EVIDENCE, marked_panels: [], reconditioning_items: [
    { label: "Tyres", amount_zar: 0, photos: ["/api/submissions/car/photos/def?access_token=t"] },
    { label: "Smoke smell", area: "Cabin", amount_zar: 0, photos: [] },
    { category: "Windscreen", label: "Windscreen", amount_zar: 500, photos: [] }] };

  it("keeps a saved line that lacks an amount or a category until it is removed, with a new line's photo on the new line", async () => {
    mockApi.mockImplementation(async (_url, init) => (init?.method === "POST" ? { told: 0 } : OLDER));
    mockConvert.mockResolvedValue("data:image/jpeg;base64,new");
    await render(<CompleteVehicle id="car" />);
    await screen.findByText("Already saved as “Smoke smell”. Add photos on a new line.");
    await press("recon-remove-2");
    await press("recon-add");
    await act(async () => { mockPanels.mock.lastCall![0].vm.updateReconItem(2, { category: "Rims" }); });
    await fireEvent.changeText(screen.getByTestId("recon-amount-2"), "900");
    await press("recon-photo-2");
    await screen.findByTestId("recon-photo-remove-2-0");
    const body = await saveEvidence();
    expect(body.reconditioning_items).toEqual([
      { index: 0 }, { index: 1 }, { category: "Rims", area: null, amount_zar: 900, photos: ["data:image/jpeg;base64,new"] }]);
  });

  it("asks for what is missing once a saved line is changed, and never drops it quietly", async () => {
    mockApi.mockImplementation(async (_url, init) => (init?.method === "POST" ? { told: 0 } : OLDER));
    await render(<CompleteVehicle id="car" />);
    await fireEvent.changeText(await screen.findByTestId("recon-amount-2"), ""); // the windscreen's cost is cleared
    await press("continue");
    expect(screen.getByTestId("complete-error").props.children).toBe("Recon line 3: please enter an amount.");
    await fireEvent.changeText(screen.getByTestId("recon-amount-2"), "500");
    await fireEvent.changeText(screen.getByTestId("recon-area-1"), "Boot");
    await press("continue");
    expect(screen.getByTestId("complete-error").props.children).toContain("Recon line 2: please choose a category");
    await fireEvent.changeText(screen.getByTestId("recon-area-1"), "Cabin");
    await fireEvent.changeText(screen.getByTestId("recon-amount-0"), "2500");
    const body = await saveEvidence();
    expect(body.reconditioning_items).toEqual([{ index: 0, amount_zar: 2500 }, { index: 1 }, { index: 2 }]);
  });

  it.each([["a computer", true], ["a phone", false]])("is out of reach while the one save is on its way, on %s", async (_name, desk) => {
    mockDesk = desk;
    let settle: { resolve: (answer: unknown) => void; reject: (error: Error) => void } = null!;
    mockApi.mockImplementation((_url, init) => (init?.method === "POST"
      ? new Promise((resolve, reject) => { settle = { resolve, reject }; }) : Promise.resolve(EVIDENCE)));
    await render(<CompleteVehicle id="car" />);
    await fireEvent.changeText(await screen.findByTestId("recon-area-0"), "Rear pair");
    const body = await saveEvidence();
    expect(body.reconditioning_items).toEqual([{ index: 0, area: "Rear pair" }, { index: 1 }]);

    const stuck = async () => {
      expect(screen.getByTestId("complete-saving")).toBeTruthy();
      expect(screen.queryByTestId("overall-Good")).toBeNull(); // hidden: neither seen, focused nor pressed
    };
    await stuck();
    for (const leave of [desk ? () => press("step-1") : () => fireEvent.press(screen.getAllByLabelText("Back")[0]),
      () => press("back"), () => press("complete-skip"), () => press("complete-save")]) {
      await leave();
      await stuck();
    }
    expect(mockConfirm).not.toHaveBeenCalled();
    expect(mockRouter.replace).not.toHaveBeenCalled();
    expect(saves()).toHaveLength(1);

    await act(async () => { settle.reject(new Error("offline")); });
    expect(screen.queryByTestId("complete-saving")).toBeNull();
    await press("overall-Good"); // back where it was, and working again
    await press("back");
    await press("back");
    expect(screen.getByTestId("recon-area-0").props.value).toBe("Rear pair");
    await press("continue");
    await press("continue");
    await press("complete-save");
    await waitFor(() => expect(saves()).toHaveLength(2));
    expect(JSON.parse(saves()[1][1]!.body!).overall_condition).toBe("Good");
    await act(async () => { settle.resolve({ told: 0 }); });
    expect(mockRouter.replace).toHaveBeenCalledWith("/vehicle/car");
  });

  it("waits for a photo that is still being added", async () => {
    mockApi.mockImplementation(async (_url, init) => (init?.method === "POST" ? { told: 0 } : EVIDENCE));
    let ready: (photo: string) => void = null!;
    mockConvert.mockImplementation(() => new Promise((resolve) => { ready = resolve; }));
    await render(<CompleteVehicle id="car" />);
    await screen.findByTestId("recon-add");
    await act(async () => { void mockPanels.mock.lastCall![0].vm.pickPanelPhoto("bonnet__2"); });
    await press("continue");
    await press("continue");
    await press("overall-Good");
    await press("complete-save");
    expect(saves()).toHaveLength(0);
    expect(screen.getByTestId("complete-error").props.children).toContain("still being added");
    await act(async () => { ready("data:image/jpeg;base64,late"); });
    await press("complete-save");
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(JSON.parse(saves()[0][1]!.body!).panel_photos).toEqual({ bonnet__2: "data:image/jpeg;base64,late" });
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
