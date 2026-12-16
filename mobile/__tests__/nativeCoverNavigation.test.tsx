/** Exercise the real dealer tabs, including the cached Submit screen and its draft loader. */
import { afterEach, expect, it, jest } from "@jest/globals";
import React from "react";
import { Pressable, Text } from "react-native";
import { router } from "expo-router";
import { useSubmitFormState } from "@/src/features/submit/hooks/useSubmitFormState";
import { advanceCapture } from "@/src/redesign/nav";

jest.mock("decode-uri-component", () => ({ __esModule: true, default: decodeURIComponent }));
jest.mock("@/src/context/AuthContext", () => ({
  useAuth: () => ({ user: { id: "u1", role: "dealer", dealership_id: "A" }, loading: false }),
}));
jest.mock("@/src/utils/features", () => ({ useFeatures: () => ({ rewards: false, loaded: true }) }));
jest.mock("@/src/redesign/fonts", () => ({ ...jest.requireActual<object>("@/src/redesign/fonts"), useRedesignAssets: () => true }));
jest.mock("@/src/redesign/useChangeWatch", () => ({ useChangeWatch: () => {} }));
jest.mock("expo-linear-gradient", () => ({ LinearGradient: () => null }));
jest.mock("@/src/api", () => ({
  ...jest.requireActual<object>("@/src/api"),
  apiFetch: async (path: string) => path === "/api/drafts/X"
    ? { draft: { id: "X", data: { make_name: "Toyota", wizard_step: 3 } } }
    : { drafts: [] },
}));

const testing = require("expo-router/testing-library");
const { act, fireEvent, renderRouter } = testing;
const Blank = () => null;
function Submit() {
  const form = useSubmitFormState();
  return <Pressable testID="save" onPress={() => form.saveAsDraft(3)}>
    <Text>{form.make || "Empty"}</Text>
  </Pressable>;
}
afterEach(() => { jest.useRealTimers(); });

const visit = (action: () => void) => act(async () => {
  action();
  await jest.advanceTimersByTimeAsync(50);
});
function openDealerTabs() {
  return renderRouter({
    "(app)/_layout": require("@/app/(app)/_layout").default,
    "(app)/index": Blank,
    "(app)/get-cover": Blank,
    "(app)/saved-drafts": Blank,
    "(app)/submit": Submit,
    "(app)/scan": Blank,
    "(app)/vehicle/[id]": Blank,
  }, { initialUrl: "/" });
}

it("skips the camera on Back from the wizard and from the submitted car", async () => {
  const page = openDealerTabs();
  await page;
  await visit(() => router.push("/get-cover"));
  for (const submitted of [false, true]) {
    await visit(() => router.push("/scan"));
    expect(page.getPathname()).toBe("/scan");
    await visit(() => advanceCapture(router, "/submit"));
    expect(page.getPathname()).toBe("/submit");
    if (submitted) {
      await visit(() => advanceCapture(router, "/vehicle/car-1"));
      expect(page.getPathname()).toBe("/vehicle/car-1");
    }
    await visit(() => router.back());
    expect(page.getPathname()).toBe("/get-cover");
  }
  await visit(() => router.back());
  expect(page.getPathname()).toBe("/");
});

it("returns to Saved drafts and reloads the same draft after saving it", async () => {
  const page = openDealerTabs();
  await page;
  const draft = () => router.push({ pathname: "/submit", params: { draft: "X" } });
  await visit(() => router.push("/get-cover"));
  await visit(() => router.push("/scan"));
  await visit(() => router.back());
  expect(page.getPathname()).toBe("/get-cover");
  await visit(() => router.push("/saved-drafts" as never));
  await visit(draft);
  expect(testing.screen.getByText("Toyota")).toBeTruthy();
  await act(async () => { await fireEvent.press(testing.screen.getByTestId("save")); });
  expect(testing.screen.getByText("Empty")).toBeTruthy();
  expect(page.getSearchParams().draft).toBeUndefined();
  await visit(() => router.back());
  expect(page.getPathname()).toBe("/saved-drafts");
  await visit(draft);
  expect(testing.screen.getByText("Toyota")).toBeTruthy();
});
