/** #621: Since your last visit waits for the session before deciding, so a link opened cold lands on it, not Home. */
import { describe, expect, it, jest } from "@jest/globals";
import { render, screen } from "@testing-library/react-native";
import React from "react";

let mockAuth: { user: Record<string, unknown> | null; loading: boolean } = { user: null, loading: true };
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => mockAuth }));
jest.mock("@/src/redesign/tokens", () => ({ ...jest.requireActual<object>("@/src/redesign/tokens"), REDESIGN: true }));
jest.mock("@/src/redesign/home/SinceRedesign", () => {
  const { Text } = jest.requireActual<typeof import("react-native")>("react-native");
  return { SinceRedesign: () => <Text testID="since-page">since</Text> };
});
jest.mock("expo-router", () => {
  const { Text } = jest.requireActual<typeof import("react-native")>("react-native");
  return { Redirect: ({ href }: { href: string }) => <Text testID="redirect">{href}</Text> };
});

const Since = require("@/app/(app)/since").default;

describe("/since", () => {
  it("shows nothing while the session loads, then the page for a dealer", async () => {
    const view = await render(<Since />);
    expect(screen.queryByTestId("redirect")).toBeNull();
    mockAuth = { user: { id: "u1", role: "dealer" }, loading: false };
    await view.rerender(<Since />);
    expect(screen.getByTestId("since-page")).toBeTruthy();
  });

  it("sends anyone else Home", async () => {
    mockAuth = { user: { id: "adm", role: "admin" }, loading: false };
    await render(<Since />);
    expect(screen.getByTestId("redirect").props.children).toBe("/");
  });
});
