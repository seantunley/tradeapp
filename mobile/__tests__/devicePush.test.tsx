/** #1386: the dealer Profile shows whether this device gets push, and can turn it on. */
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import React from "react";
import { Platform } from "react-native";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import type { WebPushState } from "@/src/pwa/webPush";

let mockState: WebPushState = "default";
const mockEnable = jest.fn<() => Promise<WebPushState>>();
const mockSuccess = jest.fn<(...a: unknown[]) => void>();
const mockError = jest.fn<(...a: unknown[]) => void>();
const mockInfo = jest.fn<(...a: unknown[]) => void>();
const mockReport = jest.fn<(e: unknown) => void>();
// The screen re-reads its state when the page becomes visible again (back from the browser's site settings).
const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
(globalThis as unknown as { document: unknown }).document = doc;
jest.mock("@/src/utils/reportError", () => ({ reportCaught: (_a: string, fallback?: unknown) => (e: unknown) => { mockReport(e); return fallback; } }));
jest.mock("@/src/pwa/webPush", () => ({
  webPushState: () => Promise.resolve(mockState),
  enableWebPush: () => mockEnable(),
}));
jest.mock("@/src/components/feedback/toast", () => ({ toast: { success: (...a: unknown[]) => mockSuccess(...a), error: (...a: unknown[]) => mockError(...a),
  info: (...a: unknown[]) => mockInfo(...a) } }));
const mockUser = { id: "dealer" };
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser }) }));
jest.mock("expo-router", () => ({ usePathname: () => "/" }));
jest.mock("@/src/pwa/pwa", () => ({ useInstallState: () => "installed", useOnline: () => true, promptInstall: async () => false }));

import { PwaBanners } from "@/src/pwa/PwaBanners";
import { DevicePush } from "@/src/redesign/profile/DevicePush";

beforeEach(() => { mockEnable.mockReset(); mockSuccess.mockReset(); mockError.mockReset(); mockInfo.mockReset(); mockReport.mockReset(); });
afterEach(() => { jest.restoreAllMocks(); });

it("offers Turn on when this device isn't registered, and registers it on a tap", async () => {
  mockState = "default";
  mockEnable.mockResolvedValue("on");
  await render(<DevicePush />);
  expect(await screen.findByText("This device doesn't get push notifications yet.")).toBeTruthy();
  await fireEvent.press(screen.getByTestId("device-push-on"));
  await waitFor(() => expect(screen.getByText("Push notifications are on for this device.")).toBeTruthy());
  expect(mockEnable).toHaveBeenCalledTimes(1);
  expect(mockSuccess).toHaveBeenCalledWith("Notifications are on for this device");
  expect(screen.queryByTestId("device-push-on")).toBeNull();
});

it("says it's on, with no button, once registered", async () => {
  mockState = "on";
  await render(<DevicePush />);
  expect(await screen.findByText("Push notifications are on for this device.")).toBeTruthy();
  expect(screen.queryByTestId("device-push-on")).toBeNull();
});

it("explains how to unblock when the browser blocked notifications", async () => {
  mockState = "denied";
  await render(<DevicePush />);
  expect(await screen.findByText(/Allow them in this browser's site settings/)).toBeTruthy();
  expect(screen.queryByTestId("device-push-on")).toBeNull();
});

it("says what to do when this browser can't receive push", async () => {
  mockState = "unsupported";
  await render(<DevicePush />);
  expect(await screen.findByTestId("device-push-state")).toBeTruthy();
  expect(screen.queryByTestId("device-push-on")).toBeNull();
});

it("shows nothing when push is switched off on the server", async () => {
  mockState = "off-on-server";
  await render(<DevicePush />);
  await waitFor(() => expect(screen.queryByTestId("device-push")).toBeNull());
});

it("keeps Turn on when the dealer dismisses the browser's question", async () => {
  mockState = "default";
  mockEnable.mockResolvedValue("default");
  await render(<DevicePush />);
  await fireEvent.press(await screen.findByTestId("device-push-on"));
  await waitFor(() => expect(mockEnable).toHaveBeenCalled());
  expect(await screen.findByTestId("device-push-on")).toBeTruthy();
  expect(mockSuccess).not.toHaveBeenCalled();
});

it("a failed registration keeps Turn on, reports it and tells the dealer", async () => {
  mockState = "default";
  mockEnable.mockRejectedValue(new Error("subscribe failed"));
  await render(<DevicePush />);
  await fireEvent.press(await screen.findByTestId("device-push-on"));
  await waitFor(() => expect(mockError).toHaveBeenCalledWith("Couldn't turn on notifications", undefined, "Please try again in a moment."));
  expect(mockReport).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId("device-push-on")).toBeTruthy();
  expect(screen.getByText("This device doesn't get push notifications yet.")).toBeTruthy();
});

it("the Get notified banner says when turning on fails, and stays to try again (#1499)", async () => {
  jest.replaceProperty(Platform, "OS", "web" as never);
  mockState = "default";
  mockEnable.mockRejectedValueOnce(new Error("subscribe failed")).mockResolvedValue("on");
  await render(<PwaBanners />);
  await fireEvent.press(await screen.findByTestId("pwa-push-on"));
  await waitFor(() => expect(mockError).toHaveBeenCalledWith("Couldn't turn on notifications", undefined, "Please try again in a moment."));
  expect(mockReport).toHaveBeenCalledTimes(1);
  await fireEvent.press(await screen.findByText("Turn on"));
  await waitFor(() => expect(mockSuccess).toHaveBeenCalledWith("Notifications are on for this device"));
  await waitFor(() => expect(screen.queryByTestId("pwa-push")).toBeNull());
});

it("the banner explains itself when this browser turns out not to receive push (#1499)", async () => {
  jest.replaceProperty(Platform, "OS", "web" as never);
  mockState = "default";
  mockEnable.mockResolvedValue("unsupported");
  await render(<PwaBanners />);
  await fireEvent.press(await screen.findByTestId("pwa-push-on"));
  await waitFor(() => expect(mockInfo).toHaveBeenCalledWith("Notifications aren't on", expect.stringContaining("can't receive push notifications")));
  await waitFor(() => expect(screen.queryByTestId("pwa-push")).toBeNull());
});

it("reads again when the page comes back, so an unblock in site settings shows Turn on", async () => {
  mockState = "denied";
  await render(<DevicePush />);
  expect(await screen.findByText(/Allow them in this browser's site settings/)).toBeTruthy();
  mockState = "default";
  doc.dispatchEvent(new Event("visibilitychange"));
  expect(await screen.findByTestId("device-push-on")).toBeTruthy();
});
