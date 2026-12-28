/**
 * The wide-screen web admin layout: a left sidebar reaches every section, Data Governance (audit log, system log,
 * trash) included. At this width every admin route used to render the dashboard, so governance was unreachable.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react-native";

let mockPath = "/";
let mockSegments: string[] | null = null;
let mockParams: { view?: string } = {};
const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
const mockNavigatorMounts = jest.fn();
let mockWidth = 1280;

jest.mock("@/src/pwa/pwa", () => ({ isIos: () => false, isStandalone: () => false })); // it listens to a real browser as it loads
jest.mock("expo-router", () => {
  const { Text } = require("react-native");
  const { useEffect } = require("react");
  return {
    useRouter: () => mockRouter,
    usePathname: () => mockPath,
    useSegments: () => mockSegments ?? ["(app)", ...mockPath.split("/").filter(Boolean)],
    useLocalSearchParams: () => ({}), // the shell sits outside the route that holds ?view=
    useGlobalSearchParams: () => mockParams,
    Navigator: Object.assign(function Navigator({ children }: any) {
      useEffect(() => { mockNavigatorMounts(); }, []);
      return children;
    }, { useContext: () => ({ state: { index: 0, routes: [{ name: mockPath.slice(1) || "index" }] } }) }),
    Slot: () => <Text>{mockPath === "/governance" ? "governance screen" : "another screen"}</Text>,
    Tabs: Object.assign(() => <Text>phone tabs</Text>, { Screen: () => null }),
  };
});
jest.mock("@/src/api", () => ({
  ...jest.requireActual<typeof import("@/src/api")>("@/src/api"),
  apiFetch: async () => ({ open: 0 }),
}));
jest.mock("@/src/context/AuthContext", () => ({
  useAuth: () => ({ user: { id: "adm", role: "admin" }, logout: jest.fn() }),
}));
jest.mock("@/src/features/home/HomePanel", () => {
  const { Text } = require("react-native");
  return { HomeScreen: () => <Text>phone admin home</Text> };
});
jest.mock("@/src/components/WebAdminDashboard", () => {
  const { Text } = require("react-native");
  return function WebAdminDashboard() {
    return <Text>admin dashboard</Text>;
  };
});
let mockFeatures = { rewards: true, loaded: true }; // the rewards module (#440): on here unless a test turns it off
jest.mock("@/src/utils/features", () => ({ useFeatures: () => mockFeatures }));
jest.mock("react-native/Libraries/Utilities/useWindowDimensions", () => ({
  __esModule: true,
  default: () => ({ width: mockWidth, height: 800, scale: 1, fontScale: 1 }),
}));

describe("wide web admin layout", () => {
  beforeEach(() => {
    require("react-native").Platform.OS = "web";
    mockRouter.push.mockClear();
    mockRouter.replace.mockClear();
    mockNavigatorMounts.mockClear();
    mockParams = {};
    mockSegments = null;
  });

  test("the dashboard offers Data Governance", async () => {
    mockPath = "/";
    const Layout = require("@/app/(app)/_layout").default;
    await render(<Layout />);
    expect(screen.getByText("admin dashboard")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("web-admin-governance-link"));
    expect(mockRouter.push).toHaveBeenCalledWith("/(app)/governance");
  });

  test("the Operations Control Centre link sits beside Data Governance and opens it", async () => {
    mockPath = "/";
    const Layout = require("@/app/(app)/_layout").default;
    await render(<Layout />);
    expect(screen.getByTestId("web-admin-governance-link")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("web-admin-operations-link"));
    expect(mockRouter.push).toHaveBeenCalledWith("/operations");
  });

  test("on /governance the governance screen replaces the dashboard, with a way back", async () => {
    mockPath = "/governance";
    const Layout = require("@/app/(app)/_layout").default;
    await render(<Layout />);
    expect(screen.getByText("governance screen")).toBeTruthy();
    expect(screen.getByTestId("admin-current-page").props.children).toBe("Audit and logs");
    expect(screen.queryByText("admin dashboard")).toBeNull();
    expect(screen.getByTestId("web-admin-governance-link").props.accessibilityState).toMatchObject({ selected: true });
    await fireEvent.press(screen.getByTestId("cockpit-view-dealers"));
    expect(mockRouter.push).toHaveBeenCalledWith({ pathname: "/(app)", params: { view: "dealers" } });
  });

  test("one navigator stays mounted through every section, and draws nothing under the dashboard (#1505)", async () => {
    const Layout = require("@/app/(app)/_layout").default;
    mockPath = "/";
    const { rerender } = await render(<Layout />);
    expect(screen.queryByText("another screen", { includeHiddenElements: true })).toBeNull();
    mockPath = "/governance";
    await rerender(<Layout />);
    expect(screen.getByText("governance screen")).toBeTruthy();
    mockPath = "/";
    mockParams = { view: "billing" };
    await rerender(<Layout />);
    expect(screen.getByText("admin dashboard")).toBeTruthy();
    expect(mockNavigatorMounts).toHaveBeenCalledTimes(1);
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  test("an address the shell has no screen for goes to the Overview", async () => {
    mockPath = "/profile";
    const Layout = require("@/app/(app)/_layout").default;
    await render(<Layout />);
    expect(screen.getByText("admin dashboard")).toBeTruthy();
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith("/(app)"));
  });

  test("a narrowed window closes the shell a moment before the tabs open, so neither reads the other's history", async () => {
    mockPath = "/";
    const Layout = require("@/app/(app)/_layout").default;
    const { rerender } = await render(<Layout />);
    jest.useFakeTimers();
    try {
      mockWidth = 800;
      await rerender(<Layout />);
      expect(screen.queryByText("admin dashboard")).toBeNull();
      expect(screen.queryByText("phone tabs")).toBeNull();
      await act(async () => { jest.runOnlyPendingTimers(); });
      expect(screen.getByText("phone tabs")).toBeTruthy();
    } finally {
      mockWidth = 1280;
      jest.useRealTimers();
    }
  });

  test("a full-screen page opened over the shell stays open", async () => {
    mockPath = "/operations";
    mockSegments = ["operations"];
    const Layout = require("@/app/(app)/_layout").default;
    await render(<Layout />);
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  test("the sidebar lists every section and marks the one showing", async () => {
    mockPath = "/";
    const Layout = require("@/app/(app)/_layout").default;
    await render(<Layout />);
    for (const label of [
      "Overview",
      "Submissions",
      "Accounts",
      "Rewards",
      "Advertising",
      "Make catalogue",
      "Partner API",
      "Audit and logs",
      "Sign out",
    ]) {
      expect(within(screen.getByTestId("admin-sidebar")).getByText(label)).toBeTruthy();
    }
    expect(screen.getByTestId("cockpit-view-home").props.accessibilityState).toMatchObject({ selected: true });
    await fireEvent.press(screen.getByTestId("cockpit-view-rewards"));
    // The section goes into the address, so back, forward and refresh return to it.
    expect(mockRouter.push).toHaveBeenCalledWith({ pathname: "/(app)", params: { view: "rewards" } });
  });

  test("the sidebar collapses to icons", async () => {
    mockPath = "/";
    const Layout = require("@/app/(app)/_layout").default;
    await render(<Layout />);
    await fireEvent.press(screen.getByTestId("admin-sidebar-toggle"));
    expect(screen.queryByText("Rewards")).toBeNull();
    expect(screen.getByLabelText("Rewards")).toBeTruthy();
    expect(screen.getByLabelText("Dealer rating · Beta")).toBeTruthy();
    expect(screen.getByLabelText("Advertising · Beta")).toBeTruthy();
    expect(screen.getByTestId("admin-theme-toggle")).toBeTruthy();
    await fireEvent.press(screen.getByLabelText("Expand menu"));
  });

  test("Labs keeps both Beta sections when Rewards is off (#440, #1193)", async () => {
    mockPath = "/";
    mockFeatures = { rewards: false, loaded: true };
    mockParams = { view: "rewards" };
    try {
      const Layout = require("@/app/(app)/_layout").default;
      await render(<Layout />);
      expect(screen.getByTestId("admin-current-page").props.children).toBe("Overview");
      expect(screen.queryByTestId("cockpit-view-rewards")).toBeNull();
      expect(screen.getByText("Labs")).toBeTruthy();
      expect(screen.getAllByText("Beta")).toHaveLength(2);
      expect(screen.getByText("Dealer rating")).toBeTruthy();
      await fireEvent.press(screen.getByTestId("cockpit-view-rating"));
      expect(mockRouter.push).toHaveBeenCalledWith({ pathname: "/(app)", params: { view: "rating" } });
      expect(screen.getByTestId("cockpit-view-ads")).toBeTruthy();
    } finally {
      mockFeatures = { rewards: true, loaded: true };
    }
  });

  test("a link to a section opens it; an unknown section falls back to the overview", async () => {
    mockPath = "/";
    mockParams = { view: "rewards" };
    const Layout = require("@/app/(app)/_layout").default;
    const { unmount } = await render(<Layout />);
    expect(screen.getByTestId("cockpit-view-rewards").props.accessibilityState).toMatchObject({ selected: true });
    await unmount();
    mockParams = {};
    mockPath = "/rewards"; // what a voucher alert opens (#1499)
    const alert = await render(<Layout />);
    expect(screen.getByTestId("cockpit-view-rewards").props.accessibilityState).toMatchObject({ selected: true });
    await alert.unmount();
    mockPath = "/";
    mockParams = { view: "../../etc" };
    await render(<Layout />);
    expect(screen.getByTestId("cockpit-view-home").props.accessibilityState).toMatchObject({ selected: true });
  });

  test("the findings count is re-read each minute, and in economy mode only on navigation, so an open tab doesn't keep the database awake", () => {
    const { findingsRefreshMs } = require("@/src/features/admin-shell/CockpitMenu");
    const flag = process.env.EXPO_PUBLIC_APP_ECONOMY_MODE;
    try {
      delete process.env.EXPO_PUBLIC_APP_ECONOMY_MODE;
      expect(findingsRefreshMs()).toBe(60000);
      process.env.EXPO_PUBLIC_APP_ECONOMY_MODE = "true";
      expect(findingsRefreshMs()).toBeNull();
    } finally {
      if (flag === undefined) delete process.env.EXPO_PUBLIC_APP_ECONOMY_MODE; else process.env.EXPO_PUBLIC_APP_ECONOMY_MODE = flag;
    }
  });
});
