/**
 * #622: the Car Feed is the only dealer UI (there is no switch any more). Every
 * dealer route and every signed-out page renders its Car Feed screen; Since and Submit go home for anyone but a dealer.
 * Admins keep their own screens on a phone or narrow web (covered by screens.test.tsx).
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { render, screen } from "@testing-library/react-native";
import React from "react";

let mockRole = "dealer";
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1", role: mockRole } }) }));
jest.mock("@/src/utils/features", () => ({ useFeatures: () => ({ rewards: true, loaded: true }) }));
jest.mock("expo-router", () => {
  const { Text } = require("react-native");
  return { useLocalSearchParams: () => ({}), Redirect: ({ href }: { href: string }) => <Text>{`redirect ${href}`}</Text> };
});

// Each Car Feed screen stands in as its name, so the test reads which one a route chose.
const stub = (name: string) => {
  const Stub = () => {
    const { Text } = require("react-native");
    return <Text>{name}</Text>;
  };
  Stub.displayName = name;
  return Stub;
};
jest.mock("@/src/redesign/home/HomeRedesign", () => ({ HomeRedesign: stub("HomeRedesign") }));
jest.mock("@/src/redesign/home/SinceRedesign", () => ({ SinceRedesign: stub("SinceRedesign") }));
jest.mock("@/src/redesign/scan/ScanRedesign", () => ({ ScanRedesign: stub("ScanRedesign"), sendable: () => true, useCameraRelease: () => {} }));
jest.mock("@/src/redesign/getcover/GetCoverApp", () => ({ GetCoverApp: stub("GetCoverApp") }));
jest.mock("@/src/redesign/getcover/GetCoverDesktop", () => ({ GetCoverDesktop: stub("GetCoverDesktop") }));
jest.mock("@/src/redesign/submit/SubmitRedesign", () => ({ SubmitRedesign: stub("SubmitRedesign") }));
jest.mock("@/src/redesign/submissions/SubmissionsRedesign", () => ({ SubmissionsRedesign: stub("SubmissionsRedesign") }));
jest.mock("@/src/redesign/history/HistoryRedesign", () => ({ HistoryRedesign: stub("HistoryRedesign") }));
jest.mock("@/src/redesign/profile/ProfileRedesign", () => ({ ProfileRedesign: stub("ProfileRedesign") }));
jest.mock("@/src/redesign/rewards/RewardsRedesign", () => ({ RewardsRedesign: stub("RewardsRedesign") }));
jest.mock("@/src/redesign/give/GiveRedesign", () => ({ GiveRedesign: stub("GiveRedesign") }));
jest.mock("@/src/redesign/auth/SignInRedesign", () => ({ SignInRedesign: stub("SignInRedesign") }));
jest.mock("@/src/redesign/auth/RequestAccessRedesign", () => ({ RequestAccessRedesign: stub("RequestAccessRedesign") }));
jest.mock("@/src/redesign/auth/ForgotRedesign", () => ({ ForgotRedesign: stub("ForgotRedesign") }));
jest.mock("@/src/redesign/auth/WhyRedesign", () => ({ WhyRedesign: stub("WhyRedesign") }));
jest.mock("@/src/redesign/support/SupportRedesign", () => ({ SupportRedesign: stub("SupportRedesign") }));
jest.mock("@/src/redesign/support/PrivacyRedesign", () => ({ PrivacyRedesign: stub("PrivacyRedesign") }));

const ROUTES: [string, () => React.ComponentType, string][] = [
  ["home", () => require("@/app/(app)/index").default, "HomeRedesign"],
  ["since", () => require("@/app/(app)/since").default, "SinceRedesign"],
  ["scan", () => require("@/app/(app)/scan").default, "ScanRedesign"],
  ["submit", () => require("@/app/(app)/submit").default, "SubmitRedesign"],
  ["submissions", () => require("@/app/(app)/submissions").default, "SubmissionsRedesign"],
  ["history", () => require("@/app/(app)/history").default, "HistoryRedesign"],
  ["profile", () => require("@/app/(app)/profile").default, "ProfileRedesign"],
  ["rewards", () => require("@/app/(app)/rewards").default, "RewardsRedesign"],
  ["give cover", () => require("@/app/(app)/cover").default, "GiveRedesign"],
  ["sign in", () => require("@/app/(auth)/login").default, "SignInRedesign"],
  ["request access", () => require("@/app/(auth)/register").default, "RequestAccessRedesign"],
  ["forgot password", () => require("@/app/(auth)/forgot-password").default, "ForgotRedesign"],
  ["why", () => require("@/app/why").default, "WhyRedesign"],
  ["support", () => require("@/app/support").default, "SupportRedesign"],
  ["privacy", () => require("@/app/privacy").default, "PrivacyRedesign"],
];

describe("dealer routes with the flag off", () => {
  beforeEach(() => { mockRole = "dealer"; });

  test.each(ROUTES)("%s renders the Car Feed screen", async (_name, load, expected) => {
    const Route = load();
    await render(<Route />);
    expect(screen.getByText(expected)).toBeTruthy();
  });

  test("get cover shows the phone hub in the PWA and browser below the desktop breakpoint", async () => {
    const { Platform } = require("react-native");
    const dims = jest.spyOn(require("react-native"), "useWindowDimensions");
    const os = Platform.OS;
    try {
      Platform.OS = "web";
      dims.mockReturnValue({ width: 1440, height: 900, scale: 1, fontScale: 1 });
      const GetCover = require("@/app/(app)/get-cover").default;
      await render(<GetCover />);
      expect(screen.getByText("GetCoverDesktop")).toBeTruthy();
      for (const width of [390, 959, 960, 1280]) {
        dims.mockReturnValue({ width, height: 844, scale: 1, fontScale: 1 });
        await screen.rerender(<GetCover />);
        expect(screen.getByText(width < 960 ? "GetCoverApp" : "GetCoverDesktop")).toBeTruthy();
      }
    } finally {
      Platform.OS = os;
      dims.mockRestore();
    }
  });
});

test.each([
  ["Since", () => require("@/app/(app)/since").default],
  ["Submit", () => require("@/app/(app)/submit").default], // the server takes a car from a dealer only (#1499)
])("%s goes home for an admin", async (_name, load) => {
  mockRole = "admin";
  const Route = load();
  await render(<Route />);
  expect(screen.getByText("redirect /")).toBeTruthy();
});
