/** Share this car (#1499): a copy or a WhatsApp tab the browser refuses after the wait for the link is said, never silent. */
import { beforeEach, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";
import { Platform } from "react-native";

const URL_SENT = "https://app.test/share?t=abc";
const mockApi = jest.fn(async (_path: string, _init?: object) => ({ url: URL_SENT, expires_at: "2026-12-24T10:00:00Z" }));
const mockCopy = jest.fn(async (_text: string): Promise<boolean> => true);
jest.mock("@/src/api", () => ({ apiFetch: (path: string, init?: object) => mockApi(path, init) }));
jest.mock("expo-clipboard", () => ({ setStringAsync: (text: string) => mockCopy(text) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: null }) }));

const { ShareCar } = require("@/src/redesign/vehicle/ShareCar");
const tab = { opener: {} as unknown };
const openTab = jest.fn((_url: string, _target: string): unknown => tab);
const system = Platform.OS;

beforeEach(() => {
  mockApi.mockClear();
  mockCopy.mockReset().mockResolvedValue(true);
  openTab.mockReset().mockReturnValue(tab);
  Object.defineProperty(Platform, "OS", { configurable: true, value: system });
});

const open = () => render(<ShareCar sub={{ id: "c1", make_name: "VW", model_name: "Polo", reference: "TA-1" }} sharer="Ann" open onClose={() => {}} />);
const browser = () => {
  Object.defineProperty(Platform, "OS", { configurable: true, value: "web" });
  (globalThis as any).window = globalThis;
  (globalThis as any).open = openTab;
};

it.each([["refused", () => mockCopy.mockResolvedValueOnce(false)], ["failed", () => mockCopy.mockRejectedValueOnce(new Error("NotAllowedError"))]])(
  "a %s copy shows the link and says to tap again; the second tap copies the same link", async (_name, refuse) => {
    refuse();
    await open();
    await fireEvent.press(screen.getByTestId("share-copy"));
    expect(screen.queryByText(/Link copied/)).toBeNull();
    expect(screen.getByText(/Tap Copy link again/)).toBeTruthy();
    expect(screen.getByTestId("share-link")).toHaveTextContent(URL_SENT);
    await fireEvent.press(screen.getByTestId("share-copy"));
    expect(screen.getByText("Link copied.")).toBeTruthy();
    expect(screen.queryByTestId("share-link")).toBeNull();
    expect(mockApi).toHaveBeenCalledTimes(1); // one link per opening
  });

it("a WhatsApp tab the browser blocks says to tap again, and the second tap opens it", async () => {
  await open();
  browser();
  openTab.mockReturnValueOnce(null);
  await fireEvent.press(screen.getByTestId("share-whatsapp"));
  expect(screen.getByText(/Tap WhatsApp again/)).toBeTruthy();
  expect(screen.getByTestId("share-link")).toHaveTextContent(URL_SENT);
  await fireEvent.press(screen.getByTestId("share-whatsapp"));
  expect(openTab.mock.calls[1][0]).toContain("https://wa.me/?text=");
  expect(tab.opener).toBeNull();
  expect(screen.queryByTestId("share-note")).toBeNull();
});
