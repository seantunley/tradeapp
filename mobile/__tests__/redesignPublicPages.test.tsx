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

describe("Reset your password, one request at a time (review of #505)", () => {
  it("sends once for a press and Enter together, and shows a failed Send it again on the sent page", async () => {
    let answer!: (v: unknown) => void;
    mockApi.mockImplementationOnce(() => new Promise((r) => { answer = r; }));
    await render(<ForgotRedesign />);
    await fireEvent.changeText(screen.getByTestId("forgot-email"), "dealer@test.co.za");
    await act(async () => {
      screen.getByTestId("forgot-email").props.onSubmitEditing(); // Enter
      fireEvent.press(screen.getByTestId("forgot-submit"));
    });
    expect(mockApi).toHaveBeenCalledTimes(1);
    await act(async () => { answer({ ok: true }); });
    expect(screen.getByTestId("forgot-success")).toBeTruthy();
    mockApi.mockRejectedValueOnce(new Error("Too many requests. Try again in an hour."));
    await act(async () => { fireEvent.press(screen.getByTestId("forgot-resend")); });
    expect(screen.getByTestId("forgot-success")).toBeTruthy();
    expect(screen.getByTestId("forgot-error").props.children).toBe("Too many requests. Try again in an hour.");
  });
});

describe("Privacy policy", () => {
  it("is cut into named sections, numbers dropped", () => {
    expect(SECTIONS.length).toBeGreaterThan(5);
    for (const s of SECTIONS) expect(s.title).not.toMatch(/^\d/);
  });
});

describe("An address the app doesn't have (#415)", () => {
  it("is a branded page with the way back, and no list of the app's pages", async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const NotFound = require("../app/+not-found").default;
    await render(<NotFound />);
    expect(screen.getByText("Page not found")).toBeTruthy();
    expect(screen.queryByText(/Sitemap/)).toBeNull();
    await fireEvent.press(screen.getByTestId("not-found-home"));
    expect(mockRouter.replace).toHaveBeenCalledWith("/");
    await fireEvent.press(screen.getByTestId("not-found-help"));
    expect(mockRouter.push).toHaveBeenCalledWith("/support");
  });

  it("the route list (expo-router's sitemap) is switched off in the app's settings", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const plugins: unknown[] = require("../app.json").expo.plugins;
    expect(plugins).toContainEqual(["expo-router", { sitemap: false }]);
  });
});
