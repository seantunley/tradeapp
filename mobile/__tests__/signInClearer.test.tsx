/** Sign-in says what went wrong (owner, 4 December 2026), and passwords can be shown while typing. */
import { describe, expect, test } from "@jest/globals";
import { fireEvent, render } from "@testing-library/react-native";

import { signInError } from "@/src/features/auth/signInError";
import { PasswordField } from "@/src/redesign/ui";

const failed = (status: number, message: string) => Object.assign(new Error(message), { status });

describe("what a failed sign-in says", () => {
  test("the server's reason when it gave one: wrong details, locked, suspended, a security hold", () => {
    const wrong = "That email and password don't match. Check both, or reset your password.";
    expect(signInError(failed(401, wrong))).toBe(wrong);
    expect(signInError(failed(429, "Too many sign-in attempts. Try again in 15 minutes, or reset your password.")))
      .toMatch(/15 minutes/);
    expect(signInError(failed(403, "Your account has been suspended. Please contact TradeAPP to settle any outstanding balance.")))
      .toMatch(/suspended/);
  });

  test("no connection, or the server failing, is said as such: never a bare failure or a session message", () => {
    expect(signInError(new TypeError("Failed to fetch"))).toMatch(/couldn't be reached.*internet connection/);
    expect(signInError(failed(502, "HTTP 502"))).toMatch(/isn't answering properly/);
    expect(signInError(failed(500, "Internal Server Error"))).toMatch(/isn't answering properly/);
    expect(signInError(failed(401, "HTTP 401"))).toBe("Sign-in didn't work. Try again.");
    expect(signInError(failed(401, "x"))).not.toMatch(/session/i);
  });
});

describe("show password", () => {
  test("hidden until chosen, then shown, then hidden again", async () => {
    const screen = await render(<PasswordField value="Trade1234" onChangeText={() => {}} testID="pw" />);
    expect(screen.getByTestId("pw").props.secureTextEntry).toBe(true);
    expect(screen.getByLabelText("Show password")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("pw-toggle"));
    expect(screen.getByTestId("pw").props.secureTextEntry).toBe(false);
    expect(screen.getByLabelText("Hide password")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("pw-toggle"));
    expect(screen.getByTestId("pw").props.secureTextEntry).toBe(true);
  });
});
