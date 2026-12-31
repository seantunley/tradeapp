/**
 * Recon suppliers (#627) in the Car Feed look: who may edit (managerial users, never an admin here), the list, add,
 * edit and delete with the classic screen's API calls, and the route (dealers only; an admin goes Home).
 */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";

const mockApi = jest.fn<(path: string, init?: any) => Promise<any>>();
const mockConfirm = jest.fn<() => Promise<boolean>>();
let mockUser: Record<string, unknown> = {};
jest.mock("@/src/api", () => ({ apiFetch: (path: string, init?: unknown) => mockApi(path, init) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser }) }));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({ useActingDealership: () => null }));
jest.mock("@/src/redesign/useChangeWatch", () => ({ useChangeWatch: () => {} }));
let mockDesk = false;
jest.mock("@/src/redesign/tokens", () => ({ ...jest.requireActual<object>("@/src/redesign/tokens"), useDesk: () => mockDesk }));
jest.mock("@/src/redesign/TopBar", () => ({ HeaderActions: () => null, Logo: () => null }));
jest.mock("@/src/components/feedback/dialog", () => ({ useDialog: () => ({ confirm: mockConfirm }) }));
jest.mock("@/src/components/feedback/toast", () => ({ ...jest.requireActual<object>("@/src/components/feedback/toast"), toast: { success: jest.fn(), error: jest.fn(), warning: jest.fn() } }));
jest.mock("react-native-safe-area-context", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  return { SafeAreaView: View, useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) };
});
jest.mock("expo-router", () => {
  const { useEffect } = jest.requireActual<typeof import("react")>("react");
  const { Text } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    useRouter: () => ({ push: jest.fn() }),
    useFocusEffect: (fn: () => void | (() => void)) => { useEffect(fn, [fn]); },
    Redirect: ({ href }: { href: string }) => <Text>{`redirect ${href}`}</Text>,
  };
});

const { canEditSuppliers } = require("@/src/redesign/profile/Suppliers");
const Route = require("@/app/(app)/suppliers").default;

const MANAGER = { id: "u1", role: "dealer", is_manager: true };
const PANEL = { id: "s1", name: "Panel Pro", contact_name: "Sipho", contact_phone: "082 555 0142", categories: ["Bodywork"] };

beforeEach(() => {
  mockApi.mockReset();
  mockConfirm.mockReset();
  mockUser = MANAGER;
  mockDesk = false;
  let server: any[] = [PANEL]; // the server's list: the screen reloads it after each change
  const put = (s: any) => { server = [...server.filter((x) => x.id !== s.id), s]; return { supplier: s }; };
  mockApi.mockImplementation(async (path, init) => {
    if (path === "/api/suppliers" && !init?.method) return { suppliers: server, categories: ["Bodywork", "Tyres"] };
    if (path === "/api/suppliers" && init.method === "POST") return put({ id: "s2", ...JSON.parse(init.body) });
    if (path === "/api/suppliers/s1" && init.method === "PUT") return put({ id: "s1", ...JSON.parse(init.body) });
    if (path === "/api/suppliers/s1" && init.method === "DELETE") { server = server.filter((x) => x.id !== "s1"); return { ok: true }; }
    throw new Error(`unexpected ${path}`);
  });
});

async function open() {
  await render(<Route />);
  await act(async () => {});
}

describe("who may edit", () => {
  it("managerial users only, and never an admin (the classic rule)", () => {
    expect(canEditSuppliers({ role: "dealer", is_manager: true })).toBe(true);
    expect(canEditSuppliers({ role: "dealer", is_manager: false, is_pricing_agent: true })).toBe(false);
    expect(canEditSuppliers({ role: "dealer", is_pricing_agent: true })).toBe(true); // older accounts
    expect(canEditSuppliers({ role: "dealer" })).toBe(false);
    expect(canEditSuppliers({ role: "admin", is_manager: true })).toBe(false);
  });
});

describe("Recon suppliers", () => {
  it("filters the loaded phone list by service and contact and clears both without a new request", async () => {
    await open();
    const reads = mockApi.mock.calls.length;
    await fireEvent.press(screen.getByLabelText("Filter by Bodywork"));
    await fireEvent.changeText(screen.getByTestId("suppliers-search"), "sipho");
    expect(screen.getByTestId("supplier-row-s1")).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId("suppliers-search"), "missing");
    expect(screen.queryByTestId("supplier-row-s1")).toBeNull();
    await fireEvent.press(screen.getByText("Clear filters"));
    expect(screen.getByTestId("supplier-row-s1")).toBeTruthy();
    expect(screen.queryByLabelText("Clear service filter")).toBeNull();
    expect(mockApi.mock.calls.length).toBe(reads);
  });

  it("a manager sees the list with Add, Edit and Delete", async () => {
    await open();
    expect(screen.getByText("Recon suppliers")).toBeTruthy();
    expect(screen.getByTestId("supplier-row-s1")).toBeTruthy();
    expect(screen.getByText("Sipho · 082 555 0142")).toBeTruthy();
    expect(screen.getByTestId("add-supplier-btn")).toBeTruthy();
    expect(screen.getByTestId("supplier-edit-s1")).toBeTruthy();
    expect(screen.getByTestId("supplier-delete-s1")).toBeTruthy();
  });

  it.each([["phone", false], ["desktop", true]])("says only what a dealer can do with a supplier today, on the %s (#1499)", async (_name, desk) => {
    mockDesk = desk;
    await open();
    expect(screen.getByText(/quote under Recon costs, or record a repair invoice/)).toBeTruthy();
    expect(screen.queryByText(/Reconditioning Sheet|assign/i)).toBeNull(); // no dealer screen offers either
  });

  it.each([["phone", false], ["desktop", true]])("an empty list on the %s says what the suppliers are for", async (_name, desk) => {
    mockDesk = desk;
    mockApi.mockImplementation(async () => ({ suppliers: [], categories: [] }));
    await open();
    expect(screen.getByText(/Add your workshops to use them for quotes and repair invoices/)).toBeTruthy();
    expect(screen.queryByText(/Reconditioning Sheet|assign/i)).toBeNull();
  });

  it("anyone else reads it: no Add, Edit or Delete", async () => {
    mockUser = { id: "u2", role: "dealer", is_manager: false };
    await open();
    expect(screen.getByTestId("supplier-row-s1")).toBeTruthy();
    expect(screen.getByText(/Only managerial users can add, edit or remove them/)).toBeTruthy();
    expect(screen.queryByTestId("add-supplier-btn")).toBeNull();
    expect(screen.queryByTestId("supplier-edit-s1")).toBeNull();
    expect(screen.queryByTestId("supplier-delete-s1")).toBeNull();
    expect(screen.queryByTestId("suppliers-deleted")).toBeNull();
  });

  it("adds: the name is needed, then it is posted trimmed and listed", async () => {
    await open();
    await fireEvent.press(screen.getByTestId("add-supplier-btn"));
    await act(async () => { fireEvent.press(screen.getByTestId("supplier-save")); });
    expect(screen.getByText("Enter the supplier's name before saving.")).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId("supplier-name-input"), "  Tyre Town ");
    await fireEvent.press(screen.getByTestId("supplier-cat-Tyres"));
    await act(async () => { fireEvent.press(screen.getByTestId("supplier-save")); });
    const post = mockApi.mock.calls.find(([, i]) => i?.method === "POST")!;
    expect(JSON.parse(post[1].body)).toEqual({ name: "Tyre Town", contact_name: null, contact_phone: null, categories: ["Tyres"] });
    expect(screen.getByTestId("supplier-row-s2")).toBeTruthy();
  });

  it("edits with PUT, starting from the supplier's values", async () => {
    await open();
    await fireEvent.press(screen.getByTestId("supplier-edit-s1"));
    expect(screen.getByTestId("supplier-name-input").props.value).toBe("Panel Pro");
    await fireEvent.changeText(screen.getByTestId("supplier-name-input"), "Panel Pro Fourways");
    await act(async () => { fireEvent.press(screen.getByTestId("supplier-save")); });
    const put = mockApi.mock.calls.find(([, i]) => i?.method === "PUT")!;
    expect(put[0]).toBe("/api/suppliers/s1");
    expect(JSON.parse(put[1].body)).toMatchObject({ name: "Panel Pro Fourways", contact_name: "Sipho", categories: ["Bodywork"] });
  });

  it("deletes only after the confirmation", async () => {
    await open();
    mockConfirm.mockResolvedValueOnce(false);
    await act(async () => { fireEvent.press(screen.getByTestId("supplier-delete-s1")); });
    expect(mockApi.mock.calls.some(([, i]) => i?.method === "DELETE")).toBe(false);
    mockConfirm.mockResolvedValueOnce(true);
    await act(async () => { fireEvent.press(screen.getByTestId("supplier-delete-s1")); });
    expect(mockApi).toHaveBeenCalledWith("/api/suppliers/s1", { method: "DELETE" });
    expect(screen.queryByTestId("supplier-row-s1")).toBeNull();
  });

  it.each([["phone", false], ["desktop", true]])("a manager restores a deleted supplier on the %s (#1613)", async (_name, desk) => {
    mockDesk = desk;
    const GONE = { ...PANEL, id: "s9", name: "Tyre Town" };
    let back = false;
    mockApi.mockImplementation(async (path, init) => {
      if (path === "/api/suppliers/s9/restore" && init?.method === "POST") { back = true; return { supplier: GONE }; }
      if (path === "/api/suppliers?deleted=true") return { suppliers: back ? [] : [GONE], categories: [] };
      return { suppliers: back ? [PANEL, GONE] : [PANEL], categories: [] };
    });
    await open();
    expect(screen.queryByText("Tyre Town")).toBeNull();
    await act(async () => { fireEvent.press(screen.getByTestId("suppliers-deleted")); });
    expect(screen.getByText("Tyre Town")).toBeTruthy();
    expect(screen.queryByText("Panel Pro")).toBeNull();
    expect(screen.queryByTestId("supplier-edit-s9")).toBeNull();
    expect(screen.queryByTestId("add-supplier-btn")).toBeNull();
    await act(async () => { fireEvent.press(screen.getByTestId("supplier-restore-s9")); });
    expect(screen.queryByText("Tyre Town")).toBeNull();
    expect(screen.getByText(/No deleted suppliers/)).toBeTruthy();
    await act(async () => { fireEvent.press(screen.getByTestId("suppliers-deleted")); });
    expect(screen.getByText("Tyre Town")).toBeTruthy();
  });

  // Review of #635: an action belongs to the session and screen it began in.
  const deletes = () => mockApi.mock.calls.filter(([, i]) => i?.method === "DELETE").length;
  const held = () => {
    let answer!: (v: boolean) => void;
    mockConfirm.mockImplementationOnce(() => new Promise<boolean>((r) => { answer = r; }));
    return (v: boolean) => answer(v);
  };

  it("a yes given after the session changed deletes nothing", async () => {
    const { bumpAuthGeneration } = require("@/src/context/authGeneration");
    const { toast } = require("@/src/components/feedback/toast");
    toast.success.mockClear();
    await open();
    const answer = held();
    await act(async () => { fireEvent.press(screen.getByTestId("supplier-delete-s1")); });
    bumpAuthGeneration(); // another account, a sign-out, or a dealership switch while the question is open
    await act(async () => { answer(true); });
    expect(deletes()).toBe(0);
    expect(toast.success).not.toHaveBeenCalledWith("Supplier deleted", expect.anything());
  });

  it("pressing Delete again while it is asked or running sends one delete", async () => {
    await open();
    const answer = held();
    await act(async () => { fireEvent.press(screen.getByTestId("supplier-delete-s1")); });
    await act(async () => { fireEvent.press(screen.getByTestId("supplier-delete-s1")); });
    expect(mockConfirm).toHaveBeenCalledTimes(1);
    await act(async () => { answer(true); });
    expect(deletes()).toBe(1);
  });

  it("a delete answered after the screen closed shows and reloads nothing", async () => {
    const { toast } = require("@/src/components/feedback/toast");
    toast.success.mockClear();
    await open();
    mockConfirm.mockResolvedValueOnce(true);
    let finish!: () => void;
    const base = mockApi.getMockImplementation()!;
    mockApi.mockImplementation((path, init) => (init?.method === "DELETE"
      ? new Promise((r) => { finish = () => r({ ok: true }); }) : base(path, init)));
    await act(async () => { fireEvent.press(screen.getByTestId("supplier-delete-s1")); });
    const loads = mockApi.mock.calls.filter(([p, i]) => p === "/api/suppliers" && !i?.method).length;
    await act(async () => { screen.unmount(); });
    await act(async () => { finish(); });
    expect(toast.success).not.toHaveBeenCalledWith("Supplier deleted", expect.anything());
    expect(mockApi.mock.calls.filter(([p, i]) => p === "/api/suppliers" && !i?.method).length).toBe(loads);
  });

  it("a failed load offers Retry", async () => {
    mockApi.mockRejectedValueOnce(new Error("offline"));
    await open();
    expect(screen.getByTestId("suppliers-error")).toBeTruthy();
    await act(async () => { fireEvent.press(screen.getByTestId("suppliers-retry")); });
    expect(screen.getByTestId("supplier-row-s1")).toBeTruthy();
  });

  it("sends an admin Home", async () => {
    mockUser = { id: "a1", role: "admin" };
    await open();
    expect(screen.getByText("redirect /")).toBeTruthy();
    expect(mockApi).not.toHaveBeenCalled();
  });

  it("waits while the account is still loading after a reload: no redirect, no load", async () => {
    mockUser = null as any;
    await open();
    expect(screen.queryByText("redirect /")).toBeNull();
    expect(mockApi).not.toHaveBeenCalled();
  });
});
