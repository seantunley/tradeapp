/** #1386: the dealer Profile shows whether this device gets push, and can turn it on. */
import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";

let mockState = "default";
const mockEnable = jest.fn();
const mockSuccess = jest.fn();
const mockError = jest.fn();
const mockReport = jest.fn();
jest.mock("@/src/utils/reportError", () => ({ reportCaught: (_a: string, fallback?: unknown) => (e: unknown) => { mockReport(e); return fallback; } }));
jest.mock("@/src/pwa/webPush", () => ({
  webPushState: () => Promise.resolve(mockState),
  enableWebPush: () => mockEnable(),
}));
jest.mock("@/src/components/feedback/toast", () => ({ toast: { success: (...a: unknown[]) => mockSuccess(...a), error: (...a: unknown[]) => mockError(...a) } }));

import { DevicePush } from "@/src/redesign/profile/DevicePush";

beforeEach(() => { mockEnable.mockReset(); mockSuccess.mockReset(); mockError.mockReset(); mockReport.mockReset(); });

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
