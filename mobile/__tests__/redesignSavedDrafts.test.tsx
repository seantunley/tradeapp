/**
 * Saved drafts (#1098): a dealer can delete a draft from the phone list and the desktop table, only after confirming,
 * and the list is read again afterwards.
 */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";

const mockApi = jest.fn<(path: string, init?: any) => Promise<any>>();
const mockConfirm = jest.fn<(options: any) => Promise<boolean>>();
let mockDesk = false;
const mockPush = jest.fn();
jest.mock("@/src/api", () => ({ apiFetch: (path: string, init?: unknown) => mockApi(path, init) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1", role: "dealer" } }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => null }));
jest.mock("@/src/redesign/useChangeWatch", () => ({ useChangeWatch: () => {} }));
jest.mock("@/src/redesign/TopBar", () => ({ HeaderActions: () => null, Logo: () => null }));
jest.mock("@/src/components/feedback/dialog", () => ({ useDialog: () => ({ confirm: mockConfirm }) }));
jest.mock("@/src/components/feedback/toast", () => ({ ...jest.requireActual<object>("@/src/components/feedback/toast"), toast: { success: jest.fn(), error: jest.fn(), warning: jest.fn() } }));
jest.mock("@/src/redesign/tokens", () => ({ ...jest.requireActual<object>("@/src/redesign/tokens"), useDesk: () => mockDesk }));
jest.mock("react-native-safe-area-context", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  return { SafeAreaView: View, useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) };
});
jest.mock("expo-router", () => {
  const { useEffect } = jest.requireActual<typeof import("react")>("react");
  return {
    useRouter: () => ({ push: mockPush, replace: jest.fn() }),
    useFocusEffect: (fn: () => void | (() => void)) => { useEffect(fn, [fn]); },
  };
});

const { SavedDrafts } = require("@/src/redesign/getcover/SavedDrafts");

let server: any[];
beforeEach(() => {
  mockApi.mockReset();
  mockConfirm.mockReset();
  server = [{ id: "d1", label: "Toyota Hilux", data: { wizard_step: 2 }, updated_at: "2026-12-14T08:00:00Z" }];
  mockApi.mockImplementation(async (path, init) => {
    if (path === "/api/drafts" && !init?.method) return { drafts: server };
    if (path === "/api/drafts/d1?revision=2026-12-14T08%3A00%3A00Z" && init?.method === "DELETE") { server = []; return { status: "deleted" }; }
    throw new Error(`unexpected ${path}`);
  });
});

const deletes = () => mockApi.mock.calls.filter(([, init]) => init?.method === "DELETE");

it("shows the phone step and resumes that draft without opening delete", async () => {
  mockDesk = false;
  await render(<SavedDrafts />);
  await screen.findByText("Step 2 of 4 · Service history & plans");
  await fireEvent.press(screen.getByTestId("resume-d1"));
  expect(mockPush).toHaveBeenCalledWith({ pathname: "/submit", params: { draft: "d1" } });
  expect(mockConfirm).not.toHaveBeenCalled();
});

describe.each([["phone", false], ["desktop", true]])("Saved drafts on %s", (_name, desk) => {
  beforeEach(() => { mockDesk = desk; });

  it("pages older and newer by the last revision and ID", async () => {
    mockApi.mockImplementation(async path => {
      if (path === "/api/drafts") return { drafts: server, has_more: true };
      if (path === "/api/drafts?before=2026-12-14T08%3A00%3A00Z&before_id=d1") {
        return { drafts: [{ ...server[0], id: "d2", label: "CA123456" }] };
      }
      throw new Error(path);
    });
    await render(<SavedDrafts />);
    await fireEvent.press(await screen.findByText("Older drafts"));
    expect(await screen.findByTestId("delete-draft-d2")).toBeTruthy();
    await fireEvent.press(await screen.findByText("Newer drafts"));
    expect(await screen.findByTestId("delete-draft-d1")).toBeTruthy();
  });

  it("keeps the draft when the dealer cancels", async () => {
    mockConfirm.mockResolvedValue(false);
    await render(<SavedDrafts />);
    await act(async () => { fireEvent.press(await screen.findByTestId("delete-draft-d1")); });
    expect(mockConfirm).toHaveBeenCalledWith(expect.objectContaining({ title: "Delete draft?", destructive: true }));
    expect(deletes()).toHaveLength(0);
    expect(screen.getByTestId("delete-draft-d1")).toBeTruthy();
  });

  it("deletes after confirming and reloads the list", async () => {
    mockConfirm.mockResolvedValue(true);
    await render(<SavedDrafts />);
    await act(async () => { fireEvent.press(await screen.findByTestId("delete-draft-d1")); });
    expect(deletes()).toHaveLength(1);
    expect(await screen.findByText("You have no saved drafts.")).toBeTruthy();
  });
});
