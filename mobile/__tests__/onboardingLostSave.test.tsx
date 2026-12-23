/** #1499 (M21): the dealership application goes on saving after a save whose answer was lost, and still stops for a change
 *  made in another window. */
import { beforeEach, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";

const mockApi = jest.fn<(path: string, init?: any) => Promise<any>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string, init?: any) => mockApi(path, init) }));
jest.mock("expo-router", () => ({ useRouter: () => ({ replace: () => {}, push: () => {} }), useLocalSearchParams: () => ({}) }));
jest.mock("@/src/redesign/auth/securityCheck", () => ({ useSecurityCheck: () => ({ ready: true, headers: {}, widget: null, reset: () => {} }) }));
jest.mock("@/src/redesign/auth/parts", () => ({ FontGate: ({ children }: any) => children, useWide: () => false }));
jest.mock("@/src/redesign/onboarding/Showroom", () => {
  const { Pressable, Text } = require("react-native");
  return { s: {}, ApplicationBar: () => null, Showroom: () => null,
    Progress: ({ status }: any) => <Text testID="status">{status}</Text>,
    ContinueButton: ({ label, onPress }: any) => <Pressable onPress={onPress}><Text>{label}</Text></Pressable> };
});
jest.mock("@/src/redesign/onboarding/draft", () => ({ ...jest.requireActual<object>("@/src/redesign/onboarding/draft"), loadCapability: async () => "a".repeat(64) }));
jest.mock("@/src/redesign/onboarding/EmailTools", () => ({ ContinueElsewhere: () => null, EmailConfirm: () => null }));
let mockSet: (key: string, value: string) => void = () => {};
jest.mock("@/src/redesign/onboarding/steps", () => ({ OnboardingStep: ({ set }: any) => { mockSet = set; return null; } }));

/* eslint-disable import/first */
import { DealerOnboarding } from "@/src/redesign/onboarding/DealerOnboarding";
import { emptyForm } from "@/src/redesign/onboarding/model";
/* eslint-enable import/first */

/** The server's rule (backend test_onboarding_api.py): a revision, and the mark of the draft's last save. */
let row: { revision: number; mark: string; data: any };
let lose: number;
beforeEach(() => {
  row = { revision: 4, mark: "", data: { ...emptyForm, regions: [], additional_sites: [] } };
  lose = 0;
  mockApi.mockReset().mockImplementation(async (_path, init) => {
    const command = JSON.parse(init.body), mark = String(init.headers?.["Idempotency-Key"] ?? "");
    if (command.action === "read") return { revision: row.revision, step: 0, data: row.data, documents: [] };
    const [run, no] = mark.split("."), [last, lastNo] = row.mark.split(".");
    if (command.revision !== row.revision && !(run === last && +no > +lastNo)) {
      throw Object.assign(new Error("This draft changed in another window."), { status: 409 });
    }
    row = { revision: row.revision + 1, mark, data: command.data };
    if (lose-- > 0) throw new Error("Network request failed");
    return { revision: row.revision };
  });
});
const type = async (value: string) => {
  await act(async () => { mockSet("first_name", value); });
  await act(async () => { await jest.advanceTimersByTimeAsync(5100); });
};
const status = () => screen.getByTestId("status").props.children;

it("saves again after two lost answers; another window's change still stops it", async () => {
  jest.useFakeTimers();
  try {
    await render(<DealerOnboarding />);
    await act(async () => { await jest.advanceTimersByTimeAsync(10); });
    await fireEvent.press(screen.getByText("Continue your application"));
    lose = 2;
    await type("An");
    expect(status()).toBe("Save failed");
    await type("Ann");
    expect(status()).toBe("Save failed");
    await type("Anna");
    expect(status()).toBe("Draft saved");
    expect(row).toMatchObject({ revision: 7, data: { first_name: "Anna" } });
    await type("Anna B");
    expect(row).toMatchObject({ revision: 8, data: { first_name: "Anna B" } });

    row = { revision: 9, mark: "elsewhere.1", data: { ...row.data, first_name: "Zoe" } };
    await type("Anna C");
    expect(status()).toBe("Draft changed");
    expect(row.data.first_name).toBe("Zoe");
  } finally { jest.useRealTimers(); }
});
