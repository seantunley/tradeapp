/** Run the real account preference hook behind the Recon and Profile screens (#1634). */
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import React, { useState } from "react";
import { Platform } from "react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import type { SubmitVehicleVM } from "@/src/features/submit/useSubmitVehicle";
import type { MarkedPanel } from "@/src/features/submit/options";
import type { connectInspectionVoice } from "@/src/features/submit/inspectionVoice";
import { GuidedInspection } from "@/src/redesign/submit/GuidedInspection";
import { InspectionAssistantSetting } from "@/src/redesign/profile/InspectionAssistantSetting";
import { notesHolder } from "@/src/features/submit/guidedInspection";

let mockUser = "u1";
const mockApi = jest.fn<(path: string, options?: { method?: string; body?: string }) => Promise<unknown>>();
const mockConfig = jest.fn<() => Promise<{ features: { guided_inspection: boolean } }>>();
const mockStore = new Map<string, string>();
const mockConnect = jest.fn<(...args: unknown[]) => Promise<unknown>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string, options?: { method?: string; body?: string }) => mockApi(path, options) }));
jest.mock("@/src/utils/storage", () => ({ storage: {
  getItem: async (key: string, fallback: string) => mockStore.get(key) ?? fallback,
  setItem: async (key: string, value: string) => { mockStore.set(key, value); return true; },
} }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: mockUser } }) }));
jest.mock("@/src/utils/appConfig", () => ({ readAppConfig: () => mockConfig() }));
jest.mock("@/src/features/submit/inspectionVoice", () => ({
  ...jest.requireActual<typeof import("@/src/features/submit/inspectionVoice")>("@/src/features/submit/inspectionVoice"),
  connectInspectionVoice: (...args: Parameters<typeof connectInspectionVoice>) => mockConnect(...args),
}));

const os = Platform.OS;
let documentBefore: PropertyDescriptor | undefined;
const account: Record<string, unknown> = {};
beforeEach(() => {
  mockConfig.mockReset().mockResolvedValue({ features: { guided_inspection: true } });
  mockStore.clear(); mockApi.mockReset(); mockConnect.mockReset();
  for (const key of Object.keys(account)) delete account[key];
  Object.assign(account, { mode: null, address: "first", nickname: "", language: "auto", pace: "normal", detail: "brief" });
  mockApi.mockImplementation(async (_path, options) => {
    if (options?.method === "PATCH") Object.assign(account, JSON.parse(options.body!));
    return { ...account };
  });
  mockConnect.mockImplementation(async (...args) => {
    (args[3] as (status: string) => void)("listening");
    return { stop: jest.fn(), close: jest.fn(), isClosed: () => false, resumeAudio: async () => true, photoUpdate: jest.fn(),
      pauseForPhoto: () => true, resumeAfterPhoto: async () => true };
  });
  documentBefore = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: { visibilityState: "visible",
    addEventListener: () => undefined, removeEventListener: () => undefined } });
});
afterEach(() => {
  Object.defineProperty(Platform, "OS", { configurable: true, value: os });
  if (documentBefore) Object.defineProperty(globalThis, "document", documentBefore);
  else Reflect.deleteProperty(globalThis, "document");
});
const epoch = { current: 0 };
function Form() {
  const [marks, setMarks] = useState<MarkedPanel[]>([]);
  const [kept] = useState(notesHolder);
  return <GuidedInspection vm={{ formEpoch: epoch, inspectionNotes: kept, inspectionAudio: { capture: jest.fn(), setFilling: jest.fn(),
    recording: true, saving: false, error: "" }, markedPanels: marks, setMarkedPanels: setMarks, panelPhotos: {} } as unknown as SubmitVehicleVM} />;
}
const checked = (mode: string) => screen.getByTestId("inspection-mode-" + mode).props.accessibilityState?.checked;

it("tapping Note-Taker on the Recon card selects it and starts it", async () => {
  mockUser = "tap";
  await render(<Form />);
  await fireEvent.press(screen.getByTestId("inspection-mode-notes"));
  expect(checked("notes")).toBe(true);
  await fireEvent.press(screen.getByTestId("inspection-open"));
  await fireEvent.press(screen.getByTestId("inspection-start-voice"));
  expect(mockConnect.mock.calls[0][6]).toBe("notes");
});

it("the Recon card shows the dealer's saved Note-Taker choice", async () => {
  mockUser = "saved";
  account.mode = "notes";
  await render(<Form />);
  expect(checked("notes")).toBe(true);
});

it("a settings read that gets no answer does not keep the dealer from starting", async () => {
  mockUser = "slow";
  mockStore.set("tradeapp.inspection.mode.v1:slow", "notes");
  mockApi.mockImplementation(() => new Promise(() => undefined));
  await render(<Form />);
  await fireEvent.press(screen.getByTestId("inspection-open"));
  await fireEvent.press(screen.getByTestId("inspection-start-voice"));
  expect(mockConnect.mock.calls[0][6]).toBe("notes");
});

it("Profile retains a mode choice and retry when the account read fails", async () => {
  mockUser = "group";
  Object.defineProperty(Platform, "OS", { configurable: true, value: "web" });
  mockApi.mockRejectedValue(new Error("offline"));
  await render(<InspectionAssistantSetting userId="group" />);
  expect(screen.getByText("Retry loading greeting and voice settings")).toBeTruthy();
  await fireEvent.press(screen.getByTestId("profile-inspection-mode-notes"));
  expect(screen.getByTestId("profile-inspection-mode-notes").props.accessibilityState.checked).toBe(true);
});

it("a choice that could not be saved survives going to another step and back", async () => {
  mockUser = "step";
  const first = await render(<Form />);
  mockApi.mockImplementation(async (_path, options) => {
    if (options?.method === "PATCH") throw new Error("offline");
    return { ...account };
  });
  await fireEvent.press(screen.getByTestId("inspection-mode-notes"));
  expect(checked("notes")).toBe(true);
  await first.unmount();
  await render(<Form />);
  await fireEvent.press(screen.getByTestId("inspection-open"));
  await fireEvent.press(screen.getByTestId("inspection-start-voice"));
  expect(mockConnect.mock.calls[0][6]).toBe("notes");
});
it("uses the mode shown at opening even if another device's preference arrives before consent", async () => {
  mockUser = "notice";
  let resolve!: (value: unknown) => void;
  mockApi.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  await render(<Form />);
  expect(checked("guided")).toBe(true);
  await fireEvent.press(screen.getByTestId("inspection-open"));
  await act(async () => { resolve({ ...account, mode: "notes" }); });
  await fireEvent.press(screen.getByTestId("inspection-start-voice"));
  expect(mockConnect.mock.calls[0][6]).toBe("guided");
});

it("a slow read cannot undo a more recent mode selection", async () => {
  mockUser = "race";
  let resolve!: (value: unknown) => void;
  mockApi.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  await render(<Form />);
  await fireEvent.press(screen.getByTestId("inspection-mode-notes"));
  await act(async () => { resolve({ ...account, mode: "guided" }); });
  expect(checked("notes")).toBe(true);
  expect(account.mode).toBe("notes");
  expect(mockStore.get("tradeapp.inspection.mode.v1:race")).toBe("notes");
});

it("explains the pending availability check before opening the assistant", async () => {
  mockUser = "config-slow";
  let finish!: () => void;
  mockConfig.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ features: { guided_inspection: true } });
  }));
  await render(<Form />);
  expect(screen.getByText("Checking availability…")).toBeTruthy();
  await act(async () => { finish(); });
  expect(screen.queryByText("Checking availability…")).toBeNull();
});

it("starts the selected mode before the account save finishes", async () => {
  mockUser = "save-slow";
  await render(<Form />);
  let finish!: (value: unknown) => void;
  mockApi.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await fireEvent.press(screen.getByTestId("inspection-mode-notes"));
  try {
    await fireEvent.press(screen.getByTestId("inspection-open"));
    await fireEvent.press(screen.getByTestId("inspection-start-voice"));
    expect(mockConnect.mock.calls[0][6]).toBe("notes");
  } finally {
    await act(async () => { finish({ ...account, mode: "notes" }); });
  }
});

it("keeps the first available mode on a notice opened during an availability retry", async () => {
  mockUser = "config-retry";
  mockConfig.mockRejectedValueOnce(new Error("offline"));
  let finish!: (value: unknown) => void;
  mockApi.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await render(<Form />);
  await fireEvent.press(screen.getByTestId("inspection-open"));
  expect(screen.getByText("AVA · GUIDED INSPECTION")).toBeTruthy();
  await act(async () => { finish({ ...account, mode: "notes" }); });
  expect(screen.getByText("AVA · GUIDED INSPECTION")).toBeTruthy();
  await fireEvent.press(screen.getByTestId("inspection-start-voice"));
  expect(mockConnect.mock.calls[0][6]).toBe("guided");
});

it("skips repeat taps on the saved mode before and after a change", async () => {
  mockUser = "saved-taps";
  account.mode = "notes";
  await render(<Form />);
  const patches = () => mockApi.mock.calls.filter(([, options]) => options?.method === "PATCH");
  await fireEvent.press(screen.getByTestId("inspection-mode-notes"));
  await fireEvent.press(screen.getByTestId("inspection-mode-notes"));
  expect(patches()).toHaveLength(0);
  await fireEvent.press(screen.getByTestId("inspection-mode-guided"));
  await fireEvent.press(screen.getByTestId("inspection-mode-guided"));
  expect(patches()).toHaveLength(1);
});
