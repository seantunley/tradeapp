/** Choose a new password (#627): the emailed link's page in the Car Feed look, with the classic screen's checks. */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";

const mockApi = jest.fn<any>();
const mockRouter = { push: jest.fn(), replace: jest.fn() };
let mockParams: Record<string, string> = {};
jest.mock("@/src/api", () => ({ apiFetch: (...a: unknown[]) => mockApi(...a) }));
jest.mock("expo-router", () => ({ useRouter: () => mockRouter, useLocalSearchParams: () => mockParams }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: null }) }));
jest.mock("@/src/redesign/fonts", () => ({ ...jest.requireActual<object>("@/src/redesign/fonts"), useRedesignAssets: () => true }));
jest.mock("@/src/redesign/TopBar", () => ({ Logo: () => null, TopBar: () => null, HeaderActions: () => null }));

// eslint-disable-next-line import/first
import { resetProblem, ResetRedesign } from "@/src/redesign/auth/ResetRedesign";
// eslint-disable-next-line import/first
import ResetRoute from "@/app/(auth)/reset-password";

const GOOD = "Long-enough-pw-1";

beforeEach(() => { jest.clearAllMocks(); mockParams = { token: "tok" }; });

describe("resetProblem", () => {
  it("needs the token, 12 characters and a match", () => {
    expect(resetProblem("", GOOD, GOOD)).toMatch(/missing its token/);
    expect(resetProblem("t", "short", "short")).toBe("Password must be at least 12 characters.");
    expect(resetProblem("t", GOOD, GOOD + "x")).toBe("Passwords do not match.");
    expect(resetProblem("t", GOOD, GOOD)).toBeNull();
  });
});

describe("Choose a new password", () => {
  it("the route draws the Car Feed screen", async () => {
    await render(<ResetRoute />);
    expect(screen.getByTestId("reset-submit")).toBeTruthy();
    expect(screen.getByText("Choose a new password")).toBeTruthy();
  });

  it("without a token says so and can't send", async () => {
    mockParams = {};
    await render(<ResetRedesign />);
    expect(screen.getByTestId("reset-missing-token")).toBeTruthy();
    expect(screen.getByTestId("reset-submit").props.accessibilityState.disabled).toBe(true);
  });

  it("checks before sending, then sends the token and the password once and shows Password updated", async () => {
    let answer!: (v: unknown) => void;
    mockApi.mockImplementationOnce(() => new Promise((r) => { answer = r; }));
    await render(<ResetRedesign />);
    await fireEvent.changeText(screen.getByTestId("reset-password-input"), "short");
    await act(async () => { fireEvent.press(screen.getByTestId("reset-submit")); });
    expect(screen.getByTestId("reset-error").props.children).toBe("Password must be at least 12 characters.");
    await fireEvent.changeText(screen.getByTestId("reset-password-input"), GOOD);
    await fireEvent.changeText(screen.getByTestId("reset-confirm-input"), "Different-pw-12");
    await act(async () => { fireEvent.press(screen.getByTestId("reset-submit")); });
    expect(screen.getByTestId("reset-error").props.children).toBe("Passwords do not match.");
    expect(mockApi).not.toHaveBeenCalled();
    await fireEvent.changeText(screen.getByTestId("reset-confirm-input"), GOOD);
    await act(async () => {
      screen.getByTestId("reset-confirm-input").props.onSubmitEditing(); // Enter and a press together
      fireEvent.press(screen.getByTestId("reset-submit"));
    });
    expect(mockApi).toHaveBeenCalledTimes(1);
    expect(mockApi).toHaveBeenCalledWith("/api/auth/reset-password", expect.objectContaining({
      method: "POST", body: JSON.stringify({ token: "tok", new_password: GOOD }) }));
    await act(async () => { answer({ ok: true }); });
    expect(screen.getByTestId("reset-success")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("reset-goto-login"));
    expect(mockRouter.replace).toHaveBeenCalledWith("/(auth)/login");
  });

  it("shows the server's reason when it refuses", async () => {
    mockApi.mockRejectedValueOnce(new Error("This reset link has expired. Please request a new one."));
    await render(<ResetRedesign />);
    await fireEvent.changeText(screen.getByTestId("reset-password-input"), GOOD);
    await fireEvent.changeText(screen.getByTestId("reset-confirm-input"), GOOD);
    await act(async () => { fireEvent.press(screen.getByTestId("reset-submit")); });
    expect(screen.getByTestId("reset-error").props.children).toBe("This reset link has expired. Please request a new one.");
    expect(screen.queryByTestId("reset-success")).toBeNull();
  });
});
