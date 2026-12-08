/**
 * Sign-in (the route, the Car Feed screen for dealers and admins alike since #622): the passkey button shows on web (when the browser supports passkeys) and not on native, and an admin's
 * or manager's code step and forced authenticator set-up finish the sign-in (recovery codes shown before entering).
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
const mockAuth = { login: jest.fn<any>(), passkeyLogin: jest.fn<any>(), finishSignIn: jest.fn<any>() };
const mockApi = jest.fn<any>();

jest.mock("expo-router", () => ({ useRouter: () => mockRouter }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => mockAuth }));
jest.mock("@/src/api", () => ({ apiFetch: (...a: unknown[]) => mockApi(...a) }));

const Login = () => require("@/app/(auth)/login").default;

async function signInWithPassword() {
  const Screen = Login();
  await render(<Screen />);
  await fireEvent.changeText(screen.getByTestId("login-email-input"), "admin@example.com");
  await fireEvent.changeText(screen.getByTestId("login-password-input"), "Correct-Horse-1");
  await fireEvent.press(screen.getByTestId("login-submit-button"));
  return screen.findByTestId("second-step");
}

describe("sign-in screen", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    require("react-native").Platform.OS = "web";
    (globalThis as any).window = globalThis;
    (globalThis as any).PublicKeyCredential = function PublicKeyCredential() {};
  });

  test("shows the passkey button on web", async () => {
    const Screen = Login();
    await render(<Screen />);
    expect(screen.getByTestId("login-passkey-button")).toBeTruthy();
  });

  test("says why the app was signed out", async () => {
    (mockAuth as any).notice = "Sign in again with your passkey or authenticator code.";
    const Screen = Login();
    await render(<Screen />);
    expect(screen.getByText("Sign in again with your passkey or authenticator code.")).toBeTruthy();
    (mockAuth as any).notice = null;
  });

  test("hides the passkey button on native", async () => {
    require("react-native").Platform.OS = "ios";
    const Screen = Login();
    await render(<Screen />);
    expect(screen.queryByTestId("login-passkey-button")).toBeNull();
  });

  test("code step exchanges the ticket for a session", async () => {
    mockAuth.login.mockResolvedValue({ method: "totp", ticket: "t1" });
    mockApi.mockResolvedValue({ token: "s1", user: { id: "adm" } });
    await signInWithPassword();
    expect(mockRouter.replace).not.toHaveBeenCalled(); // the password alone didn't sign in
    await fireEvent.changeText(screen.getByTestId("mfa-code-input"), "123456");
    await fireEvent.press(screen.getByTestId("mfa-submit"));
    await waitFor(() => expect(mockAuth.finishSignIn).toHaveBeenCalledWith({ token: "s1", user: { id: "adm" } }));
    expect(mockApi).toHaveBeenCalledWith("/api/auth/mfa/verify", {
      method: "POST", body: JSON.stringify({ ticket: "t1", code: "123456" }),
    });
    expect(mockRouter.replace).not.toHaveBeenCalled(); // signed in: the root layout navigates (#337)
  });

  test("forced set-up shows recovery codes before signing in", async () => {
    mockAuth.login.mockResolvedValue({ method: "enrol", ticket: "e1" });
    mockApi.mockImplementation(async (path: string) =>
      path.endsWith("/enrol/start")
        ? { secret: "ABCDEFGHIJKLMNOP", otpauth_uri: "otpauth://totp/x" }
        : { token: "s2", user: { id: "adm" }, recovery_codes: ["aaaa-bbbb-cccc-dddd"] });
    await signInWithPassword();
    expect(await screen.findByText("ABCD EFGH IJKL MNOP")).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId("mfa-code-input"), "654321");
    await fireEvent.press(screen.getByTestId("mfa-submit"));
    expect(await screen.findByText("aaaa-bbbb-cccc-dddd")).toBeTruthy();
    expect(mockAuth.finishSignIn).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId("recovery-codes-done"));
    await waitFor(() => expect(mockAuth.finishSignIn).toHaveBeenCalled());
  });
});
