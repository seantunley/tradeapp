/** Sign-in and public pages in the Car Feed look (#484): the access request's check, the forgot-password request and
 * the policy's sections. */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";

const mockApi = jest.fn<any>();
const mockRouter = { push: jest.fn(), replace: jest.fn() };
jest.mock("@/src/api", () => ({ apiFetch: (...a: unknown[]) => mockApi(...a) }));
jest.mock("expo-router", () => ({ useRouter: () => mockRouter, useLocalSearchParams: () => ({}) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: null }) }));
jest.mock("@/src/redesign/fonts", () => ({ ...jest.requireActual<object>("@/src/redesign/fonts"), useRedesignAssets: () => true }));
jest.mock("@/src/redesign/TopBar", () => ({ Logo: () => null, TopBar: () => null, HeaderActions: () => null }));

// eslint-disable-next-line import/first
import { requestProblem } from "@/src/redesign/auth/RequestAccessRedesign";
// eslint-disable-next-line import/first
import { ForgotRedesign } from "@/src/redesign/auth/ForgotRedesign";
// eslint-disable-next-line import/first
import { SECTIONS } from "@/src/redesign/support/PrivacyRedesign";

const ok = { first_name: "Thabo", surname: "Nkosi", dealership: "Nkosi Motors", email: "thabo@nkosi.co.za", mobile: "082 555 0142" };

beforeEach(() => { jest.clearAllMocks(); });

describe("Request dealer access", () => {
  it("needs a name, a dealership, a work email and a mobile number", () => {
    expect(requestProblem(ok)).toBeNull();
    for (const bad of [{ first_name: " " }, { surname: "" }, { dealership: "" }, { email: "thabo@" }, { mobile: "082 555" }]) {
      expect(requestProblem({ ...ok, ...bad })).toBe("Fill in your name, dealership, a work email and your mobile number.");
    }
  });
});

describe("Reset your password", () => {
  it("asks for a valid email, sends it trimmed and lower case, and says the same whatever the answer", async () => {
    mockApi.mockResolvedValue({ ok: true });
    await render(<ForgotRedesign />);
    await act(async () => { fireEvent.press(screen.getByTestId("forgot-submit")); });
    expect(screen.getByTestId("forgot-error")).toBeTruthy();
    expect(mockApi).not.toHaveBeenCalled();
    await fireEvent.changeText(screen.getByTestId("forgot-email"), "  Dealer@Test.co.za ");
    await act(async () => { fireEvent.press(screen.getByTestId("forgot-submit")); });
    expect(mockApi).toHaveBeenCalledWith("/api/auth/forgot-password", expect.objectContaining({ body: JSON.stringify({ email: "dealer@test.co.za" }) }));
    expect(screen.getByTestId("forgot-success")).toBeTruthy();
    expect(screen.getByText(/works for 30 minutes, once/)).toBeTruthy();
  });
});

describe("Privacy policy", () => {
  it("is cut into named sections, numbers dropped", () => {
    expect(SECTIONS.length).toBeGreaterThan(5);
    for (const s of SECTIONS) expect(s.title).not.toMatch(/^\d/);
  });
});
