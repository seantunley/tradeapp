/**
 * The wide-screen web admin layout: a left sidebar reaches every section, Data Governance (audit log, system log,
 * trash) included. At this width every admin route used to render the dashboard, so governance was unreachable.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";

let mockPath = "/";
let mockParams: { view?: string } = {};
const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };

jest.mock("expo-router", () => {
  const { Text } = require("react-native");
  return {
    useRouter: () => mockRouter,
    usePathname: () => mockPath,
    useLocalSearchParams: () => mockParams,
    Slot: () => <Text>governance screen</Text>,
    Tabs: Object.assign(() => null, { Screen: () => null }),
  };
});
jest.mock("@/src/context/AuthContext", () => ({
  useAuth: () => ({ user: { id: "adm", role: "admin" }, logout: jest.fn() }),
}));
jest.mock("@/src/components/WebAdminDashboard", () => {
  const { Text } = require("react-native");
  return function WebAdminDashboard() {
    return <Text>admin dashboard</Text>;
  };
});
jest.mock("@/src/components/AgreementModal", () => () => null);
jest.mock("@/src/components/billing/WalletCard", () => ({ WalletSuspendBanner: () => null }));
jest.mock("react-native/Libraries/Utilities/useWindowDimensions", () => ({
  __esModule: true,
  default: () => ({ width: 1280, height: 800, scale: 1, fontScale: 1 }),
}));

describe("wide web admin layout", () => {
  beforeEach(() => {
    require("react-native").Platform.OS = "web";
    mockRouter.push.mockClear();
    mockRouter.replace.mockClear();
    mockParams = {};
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
    expect(screen.queryByText("admin dashboard")).toBeNull();
    expect(screen.getByTestId("web-admin-governance-link").props.accessibilityState).toMatchObject({ selected: true });
    await fireEvent.press(screen.getByTestId("cockpit-view-billing"));
    expect(mockRouter.push).toHaveBeenCalledWith({ pathname: "/(app)", params: { view: "billing" } });
  });

  test("the sidebar lists every section and marks the one showing", async () => {
    mockPath = "/";
    const Layout = require("@/app/(app)/_layout").default;
    await render(<Layout />);
    for (const label of [
      "Overview",
      "Submissions",
      "Dealers",
      "Billing",
      "Rewards",
      "Advertising",
      "Make catalogue",
      "Partner API",
      "Data governance",
      "Sign out",
    ]) {
      expect(screen.getByText(label)).toBeTruthy();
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
    expect(screen.queryByText("Billing")).toBeNull();
    expect(screen.getByLabelText("Billing")).toBeTruthy();
  });

  test("a link to a section opens it; an unknown section falls back to the overview", async () => {
    mockPath = "/";
    mockParams = { view: "billing" };
    const Layout = require("@/app/(app)/_layout").default;
    const { unmount } = await render(<Layout />);
    expect(screen.getByTestId("cockpit-view-billing").props.accessibilityState).toMatchObject({ selected: true });
    unmount();
    mockParams = { view: "../../etc" };
    await render(<Layout />);
    expect(screen.getByTestId("cockpit-view-home").props.accessibilityState).toMatchObject({ selected: true });
  });
});
