/**
 * Trade-flow redesign, step 8a: the web top nav's items and active item, the request-access form's checks and
 * WhatsApp message, and the redesigned sign-in (password, then home or the second step). Backend mocked.
 */
import React from "react";
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { activeNav, initials, navItems } from "@/src/features/shell/navModel";
import { missingField, whatsappUrl, type AccessRequest } from "@/src/features/auth/requestAccess";
import { TradeSignIn } from "@/src/features/auth/TradeSignIn";

const mockReplace = jest.fn();
const mockLogin = jest.fn<(e: string, p: string) => Promise<any>>();
jest.mock("expo-router", () => ({ useRouter: () => ({ replace: mockReplace, push: jest.fn() }) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ login: mockLogin, passkeyLogin: jest.fn(), notice: null }) }));
jest.mock("@/src/utils/webauthn", () => ({ passkeysAvailable: () => false, passkeyCancelled: () => false }));
jest.mock("@/src/features/auth/SecondStepForm", () => {
  const { Text } = require("react-native");
  return { __esModule: true, default: () => <Text testID="second-step">code</Text> };
});

beforeEach(() => { mockReplace.mockClear(); mockLogin.mockReset(); });

describe("web top nav", () => {
  test("items in order; Give cover only for cover dealers", () => {
    expect(navItems(true).map((i) => i.label)).toEqual(["Home", "Get cover", "Give cover", "Submissions", "History", "VIN reports", "Rewards", "Billing"]);
    expect(navItems(false).map((i) => i.key)).not.toContain("give");
  });

  test("the active item follows the path", () => {
    expect(activeNav("/")).toBe("home");
    expect(activeNav("/(app)")).toBe("home");
    expect(activeNav("/submit")).toBe("get");
    expect(activeNav("/cover/abc")).toBe("give");
    expect(activeNav("/vehicle/abc")).toBe("submissions");
    expect(activeNav("/vin-reports/new")).toBe("vin");
    expect(activeNav("/profile")).toBe("");
    expect(activeNav("/coverage")).toBe("");
  });

  test("initials", () => {
    expect(initials("Dave Naidoo")).toBe("DN");
    expect(initials("  cher ")).toBe("C");
    expect(initials(undefined)).toBe("?");
  });
});

describe("request access", () => {
  const full: AccessRequest = { firstName: "Dave", surname: "Naidoo", dealership: "Northcliff Motors", email: "dave@nm.co.za", mobile: "082 555 0142", province: "Gauteng", role: "Used car manager", referral: "north-4471" };

  test("names the first missing field, and checks the email", () => {
    expect(missingField(full)).toBeNull();
    expect(missingField({ ...full, dealership: " " })).toBe("Please enter your dealership name.");
    expect(missingField({ ...full, email: "dave" })).toBe("Please enter a valid work email.");
  });

  test("the WhatsApp message carries every field", () => {
    const text = decodeURIComponent(whatsappUrl(full).split("?text=")[1]);
    for (const part of ["Dave Naidoo", "Northcliff Motors", "dave@nm.co.za", "082 555 0142", "Gauteng", "Used car manager", "NORTH-4471"]) expect(text).toContain(part);
  });
});

describe("sign in (1a / 1c)", () => {
  async function open() {
    await render(<TradeSignIn />);
  }

  test("asks for both fields, then signs in and goes home", async () => {
    mockLogin.mockResolvedValue(null);
    await open();
    await fireEvent.press(screen.getByTestId("login-submit-button"));
    expect(screen.getByTestId("login-error")).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId("login-email-input"), "dave@nm.co.za");
    await fireEvent.changeText(screen.getByTestId("login-password-input"), "Trade1234");
    await fireEvent.press(screen.getByTestId("login-submit-button"));
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/(app)"));
    expect(mockLogin).toHaveBeenCalledWith("dave@nm.co.za", "Trade1234");
  });

  test("a second step shows the code form instead of going home", async () => {
    mockLogin.mockResolvedValue({ kind: "totp", ticket: "t" });
    await open();
    await fireEvent.changeText(screen.getByTestId("login-email-input"), "dave@nm.co.za");
    await fireEvent.changeText(screen.getByTestId("login-password-input"), "Trade1234");
    await fireEvent.press(screen.getByTestId("login-submit-button"));
    expect(await screen.findByTestId("second-step")).toBeTruthy();
    expect(mockReplace).not.toHaveBeenCalled();
  });
});
