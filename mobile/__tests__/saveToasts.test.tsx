/**
 * #725 (owner, 9 Dec 2026: "a toast on every save and result"): saves that confirmed nothing now say so, once. A failed
 * save says nothing of the sort, and an answer that arrives after the person signed out is not told to the next one.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react-native";
import React from "react";
import { Linking } from "react-native";
import { bumpAuthGeneration } from "@/src/context/authGeneration";

const mockApi = jest.fn<any>();
const mockToast = { success: jest.fn(), warning: jest.fn(), error: jest.fn(), info: jest.fn() };
jest.mock("@/src/api", () => ({ apiFetch: (...a: unknown[]) => mockApi(...a), listImageUri: (u: string) => u }));
jest.mock("@/src/components/feedback/toast", () => ({ toast: {
  success: (...a: unknown[]) => mockToast.success(...a), warning: (...a: unknown[]) => mockToast.warning(...a),
  error: (...a: unknown[]) => mockToast.error(...a), info: (...a: unknown[]) => mockToast.info(...a),
} }));
jest.mock("@/src/components/feedback/ToastHost", () => ({ ToastHost: () => null }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "adm", role: "admin" } }) }));

/** Answers by "METHOD path"; anything else is an empty object. Returns the writes made. */
function server(routes: Record<string, () => unknown>) {
  mockApi.mockImplementation(async (path: string, options: { method?: string } = {}) => routes[`${options.method ?? "GET"} ${path}`]?.() ?? {});
}
const writes = () => mockApi.mock.calls.filter(([, o]: any[]) => o?.method && o.method !== "GET").map(([path, o]: any[]) => `${o.method} ${path}`);
const refuse = () => { throw Object.assign(new Error("The server said no."), { status: 500 }); };
const signedOutMeanwhile = (answer: unknown) => () => { bumpAuthGeneration(); return answer; };
const refusedAfterSigningOut = () => { bumpAuthGeneration(); throw Object.assign(new Error("Already handled."), { status: 409 }); };
const nothingSaid = () => { for (const say of Object.values(mockToast)) expect(say).not.toHaveBeenCalled(); };

beforeEach(() => { jest.clearAllMocks(); });

describe("an advert", () => {
  const slot = { slot_number: 3, dealership_id: "d1", dealership_name: "Test Motors", active: true, has_image: true, image_base64: "data:image/png;base64,AA", duration_months: 2 };
  const open = async (routes: Record<string, () => unknown>) => {
    server({ "GET /api/admin/ads?light=1": () => ({ slots: [slot] }), "GET /api/admin/dealerships": () => ({ dealerships: [{ id: "d1", name: "Test Motors" }] }),
      "GET /api/admin/ads/3": () => ({ slot }), ...routes });
    const Screen = require("@/src/components/AdminAdvertisingScreen").default;
    await render(<Screen />);
    await fireEvent.press((await screen.findAllByText("Test Motors"))[0]);
    await screen.findByText("Edit advertising placement");
  };

  test("saved and cleared: each says so once", async () => {
    await open({});
    await fireEvent.press(screen.getByText(/^(Extend|Save) placement$/));
    await waitFor(() => expect(mockToast.success.mock.calls).toEqual([["Ad saved", "Slot 3 is updated."]]));
    await fireEvent.press((await screen.findAllByText("Test Motors"))[0]);
    await fireEvent.press(await screen.findByText("Clear slot"));
    await waitFor(() => expect(mockToast.success).toHaveBeenLastCalledWith("Ad cleared", "Slot 3 is empty."));
    expect(writes()).toEqual(["PUT /api/admin/ads/3", "DELETE /api/admin/ads/3"]);
  });

  test("a refused save shows the reason and no success", async () => {
    await open({ "PUT /api/admin/ads/3": refuse });
    await fireEvent.press(screen.getByText(/^(Extend|Save) placement$/));
    expect(await screen.findByText("The server said no.")).toBeTruthy();
    expect(mockToast.success).not.toHaveBeenCalled();
  });

  test("answered after signing out: nothing is said and the list is not read again", async () => {
    await open({ "PUT /api/admin/ads/3": signedOutMeanwhile({}) });
    const before = mockApi.mock.calls.length;
    await fireEvent.press(screen.getByText(/^(Extend|Save) placement$/));
    await act(async () => {});
    nothingSaid();
    expect(mockApi.mock.calls.length).toBe(before + 1); // the save only
  });
});

describe("a voucher request", () => {
  const open = async (routes: Record<string, () => unknown>) => {
    const request = { id: "r1", status: "pending", user_name: "Sam Dealer", user_email: "sam@test.co.za", requested_email: "sam@test.co.za", voucher_value_zar: 500, voucher_provider: "Takealot" };
    server({ "GET /api/admin/reward-redemptions?status=pending": () => ({ redemptions: [request] }), ...routes });
    const Screen = require("@/src/components/AdminRewardsScreen").default;
    await render(<Screen />);
    await fireEvent.press(await screen.findByTestId("reject-r1"));
    await fireEvent.press(screen.getByTestId("modal-submit"));
  };
  const path = "POST /api/admin/reward-redemptions/r1/reject";

  test("rejected: says so once", async () => {
    await open({});
    await waitFor(() => expect(mockToast.success.mock.calls).toEqual([["Request rejected", "The points go back to the dealer."]]));
    expect(writes()).toEqual([path]);
  });

  test("refused: only the error", async () => {
    await open({ [path]: refuse });
    await waitFor(() => expect(mockToast.error).toHaveBeenCalledTimes(1));
    expect(mockToast.success).not.toHaveBeenCalled();
  });

  test.each([["answered", signedOutMeanwhile({})], ["refused", refusedAfterSigningOut]])("%s after signing out: nothing is said", async (_how, answer) => {
    await open({ [path]: answer });
    await waitFor(() => expect(writes()).toEqual([path]));
    await act(async () => {});
    nothingSaid();
  });
});

describe("a voucher sent on a phone, with WhatsApp opened for the message (the 13 Dec review of PR #729)", () => {
  const request = { id: "r1", status: "pending", user_name: "Sam Dealer", user_email: "sam@test.co.za", user_phone: "0820000000", voucher_value_zar: 500, voucher_provider: "Takealot" };
  const canOpen = jest.spyOn(Linking, "canOpenURL");
  const openUrl = jest.spyOn(Linking, "openURL");
  const SENT = [["Voucher marked as sent", "The dealer's request is fulfilled."]];
  const reads = () => mockApi.mock.calls.filter(([, o]: any[]) => !o?.method).length;
  /** Presses Send and returns how many reads there were before it. */
  const send = async () => {
    server({ "GET /api/admin/reward-redemptions?status=pending": () => ({ redemptions: [request] }) });
    const Screen = require("@/src/components/AdminRewardsScreen").default;
    await render(<Screen />);
    await fireEvent.press(await screen.findByTestId("fulfill-r1"));
    await fireEvent.changeText(screen.getByTestId("voucher-code-input"), "TAKE-123");
    const before = reads();
    await fireEvent.press(screen.getByTestId("modal-submit"));
    await waitFor(() => expect(canOpen).toHaveBeenCalledTimes(1));
    await act(async () => {});
    return before;
  };
  beforeEach(() => { canOpen.mockReset().mockResolvedValue(true); openUrl.mockReset().mockResolvedValue(true); });

  test("sent: says so once, opens the message and reads the list again", async () => {
    const before = await send();
    expect(openUrl).toHaveBeenCalledTimes(1);
    expect(mockToast.success.mock.calls).toEqual(SENT);
    expect(reads()).toBe(before + 2); // the requests and the leaderboard
  });

  test("no WhatsApp: still saved, with a warning beside it", async () => {
    canOpen.mockResolvedValue(false);
    await send();
    expect(mockToast.success.mock.calls).toEqual(SENT);
    expect(mockToast.warning).toHaveBeenCalledTimes(1);
  });

  test.each([["with WhatsApp", true], ["without it", false]])("signed out while looking for WhatsApp, %s: the code is never opened, no warning, nothing read", async (_how, there) => {
    canOpen.mockImplementation(async () => { bumpAuthGeneration(); return there; });
    const before = await send();
    expect(openUrl).not.toHaveBeenCalled();
    expect(mockToast.success.mock.calls).toEqual(SENT); // said before that, to the person who sent it
    expect(mockToast.warning).not.toHaveBeenCalled();
    expect(reads()).toBe(before);
  });

  test.each([["opened", true], ["failed", false]])("signed out while WhatsApp was opening (%s): nothing more is said or read", async (_how, works) => {
    openUrl.mockImplementation(async () => { bumpAuthGeneration(); if (!works) throw new Error("no"); return true; });
    const before = await send();
    expect(mockToast.success.mock.calls).toEqual(SENT);
    expect(mockToast.warning).not.toHaveBeenCalled();
    expect(mockToast.error).not.toHaveBeenCalled();
    expect(reads()).toBe(before);
  });
});

describe("a person's access", () => {
  const change = async (answer: () => unknown) => {
    server({ "PATCH /api/admin/users/u1/permissions": answer });
    const { useDealerActions } = require("@/src/features/dealers/hooks/useDealerActions");
    const showError = jest.fn();
    const { result } = await renderHook(() => useDealerActions({
      dealers: [], setDealers: jest.fn(), allDealerships: [], setSavingActiveId: jest.fn(), setResettingId: jest.fn(), showError,
    } as any)) as any;
    await act(async () => { await result.current.setPermission({ id: "u1", email: "a@test.co.za" }, "is_manager", true); });
    return showError;
  };

  test("granted: says which access", async () => {
    await change(() => ({ is_manager: true }));
    expect(mockToast.success.mock.calls).toEqual([["Access updated", "Manager access granted."]]);
  });

  test("refused: the reason, no success", async () => {
    expect(await change(refuse)).toHaveBeenCalledWith("The server said no.");
    expect(mockToast.success).not.toHaveBeenCalled();
  });

  test.each([["answered", signedOutMeanwhile({ is_manager: true })], ["refused", refusedAfterSigningOut]])("%s after signing out: nothing is said", async (_how, answer) => {
    expect(await change(answer)).not.toHaveBeenCalled();
    nothingSaid();
  });
});

describe("a car's VIN", () => {
  const VIN = "WVWZZZ6RZHY123456";
  const save = async (answer: () => unknown, reread: unknown = null, field = "vin", value = VIN) => {
    server({ "PATCH /api/submissions/s1/identity": answer });
    const { useVehicleIdentity } = require("@/src/features/vehicle/hooks/useVehicleIdentity");
    const core = { id: "s1", user: { role: "admin" }, sub: null, setSub: jest.fn(), isOwningDealer: false, tuValues: { kind: "idle" },
      setTuValues: jest.fn(), _tuFromSub: () => null, refetchSub: jest.fn(async () => reread), fetchTuValues: jest.fn() };
    const { result } = await renderHook(() => useVehicleIdentity(core as any)) as any;
    await act(async () => { result.current.setIdentityDraft({ vin: "", engine_number: "", license_number: "", [field]: value }); });
    await act(async () => { await result.current.saveIdentityField(field); });
    return { result, core };
  };

  test("saved: says so once", async () => {
    const { core } = await save(() => ({ submission: { id: "s1", vin: VIN } }));
    expect(core.setSub).toHaveBeenCalledWith({ id: "s1", vin: VIN });
    expect(mockToast.success.mock.calls).toEqual([["VIN saved"]]);
  });

  test("saved without the car in the answer: the car is read again", async () => {
    await save(() => ({ ok: true }), { id: "s1", vin: VIN });
    expect(mockToast.success.mock.calls).toEqual([["VIN saved"]]);
    expect(mockToast.warning).not.toHaveBeenCalled();
  });

  test("saved, but the car can't be read again: a warning, never a plain success or a failure", async () => {
    const { result } = await save(() => ({ ok: true }));
    expect(mockToast.success).not.toHaveBeenCalled();
    expect(mockToast.warning.mock.calls).toEqual([["VIN saved", "This page may be out of date. Reload it to see the change."]]);
    expect(result.current.identityError.vin).toBeNull();
    expect(writes()).toHaveLength(1);
  });

  test("refused: the reason at the field, no toast", async () => {
    const { result } = await save(refuse);
    expect(result.current.identityError.vin).toBe("The server said no.");
    expect(mockToast.success).not.toHaveBeenCalled();
  });

  test("a plate saved in this session looks up the value once", async () => {
    const { core } = await save(() => ({ submission: { id: "s1" } }), null, "license_number", "JX52LLGP");
    expect(core.fetchTuValues).toHaveBeenCalledTimes(1);
    expect(mockToast.success.mock.calls).toEqual([["Licence number saved"]]);
  });

  test.each([
    ["with the car", signedOutMeanwhile({ submission: { id: "s1" } })],
    ["without the car", signedOutMeanwhile({ ok: true })],
    ["with a refusal", refusedAfterSigningOut],
  ])("a plate answered %s after switching dealership: no car data, no paid lookup, no second request, nothing said", async (_how, answer) => {
    const { result, core } = await save(answer, { id: "s1" }, "license_number", "JX52LLGP");
    expect(core.setSub).not.toHaveBeenCalled();
    expect(core.fetchTuValues).not.toHaveBeenCalled();
    expect(core.refetchSub).not.toHaveBeenCalled();
    expect(mockApi).toHaveBeenCalledTimes(1);
    expect(result.current.identityError.license_number).toBeNull();
    expect(result.current.identitySaving.license_number).toBe(false);
    nothingSaid();
  });

  test("switched while the car is read again: nothing is said", async () => {
    server({ "PATCH /api/submissions/s1/identity": () => ({ ok: true }) });
    const { useVehicleIdentity } = require("@/src/features/vehicle/hooks/useVehicleIdentity");
    const core = { id: "s1", user: { role: "admin" }, sub: null, setSub: jest.fn(), isOwningDealer: false, tuValues: { kind: "idle" },
      setTuValues: jest.fn(), _tuFromSub: () => null, refetchSub: jest.fn(async () => { bumpAuthGeneration(); return null; }), fetchTuValues: jest.fn() };
    const { result } = await renderHook(() => useVehicleIdentity(core as any)) as any;
    await act(async () => { result.current.setIdentityDraft({ vin: VIN, engine_number: "", license_number: "" }); });
    await act(async () => { await result.current.saveIdentityField("vin"); });
    nothingSaid();
  });
});
