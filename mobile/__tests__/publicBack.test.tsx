/** #691: Support, Privacy and Why TradeAPP sit outside the signed-in layout, so on the phone they carry their own way
 *  back: back when there is a page to go back to, else More (signed in) or sign-in (signed out). None on the desktop. */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";
import React from "react";

import { PublicBar } from "@/src/redesign/support/PublicBar";

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => true) };
let mockUser: object | null = { id: "u1", role: "dealer" };
let mockWide = false;

jest.mock("expo-router", () => ({ useRouter: () => mockRouter }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser }) }));
jest.mock("@/src/redesign/auth/parts", () => ({ useWide: () => mockWide }));
jest.mock("@/src/redesign/Page", () => ({ PhoneHead: () => null }));
jest.mock("@/src/redesign/TopBar", () => ({ Logo: () => null, TopBar: () => null }));

beforeEach(() => {
  jest.clearAllMocks();
  mockRouter.canGoBack.mockReturnValue(true);
  mockUser = { id: "u1", role: "dealer" };
  mockWide = false;
});

describe("the phone's Back on the public pages", () => {
  it("signed in: goes back to the page before (More)", async () => {
    await render(<PublicBar />);
    await fireEvent.press(screen.getByTestId("public-back"));
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  it("signed in with nothing to go back to (a reload, a direct link): goes to More", async () => {
    mockRouter.canGoBack.mockReturnValue(false);
    await render(<PublicBar />);
    await fireEvent.press(screen.getByTestId("public-back"));
    expect(mockRouter.back).not.toHaveBeenCalled();
    expect(mockRouter.replace).toHaveBeenCalledWith("/(app)/more");
  });

  it("signed out with nothing to go back to: goes to sign-in", async () => {
    mockUser = null;
    mockRouter.canGoBack.mockReturnValue(false);
    await render(<PublicBar />);
    await fireEvent.press(screen.getByTestId("public-back"));
    expect(mockRouter.replace).toHaveBeenCalledWith("/(auth)/login");
  });

  it("a signed-in dealer on a page that shows the public bar (Why TradeAPP) with nothing to go back to goes to More, not sign-in", async () => {
    mockRouter.canGoBack.mockReturnValue(false);
    await render(<PublicBar signedOut />); // signedOut is how the page is presented; the user is still signed in
    await fireEvent.press(screen.getByTestId("public-back"));
    expect(mockRouter.replace).toHaveBeenCalledWith("/(app)/more");
    mockRouter.replace.mockClear();
    mockUser = null; // and a visitor really signed out still goes to sign-in
    await render(<PublicBar signedOut />);
    await fireEvent.press(screen.getAllByTestId("public-back").at(-1)!);
    expect(mockRouter.replace).toHaveBeenCalledWith("/(auth)/login");
  });

  it("a router that can't say whether it can go back still gets out", async () => {
    (mockRouter as { canGoBack?: unknown }).canGoBack = undefined;
    await render(<PublicBar />);
    await fireEvent.press(screen.getByTestId("public-back"));
    expect(mockRouter.replace).toHaveBeenCalledWith("/(app)/more");
    mockRouter.canGoBack = jest.fn(() => true);
  });

  it("has none on the desktop, where the top bar's menu is", async () => {
    mockWide = true;
    await render(<PublicBar />);
    expect(screen.queryByTestId("public-back")).toBeNull();
    mockUser = null;
    await render(<PublicBar />);
    expect(screen.queryByTestId("public-back")).toBeNull();
  });
});
