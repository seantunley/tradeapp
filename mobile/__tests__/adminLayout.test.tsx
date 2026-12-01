/**
 * The wide-screen web admin layout: Data Governance (audit log, system log, trash) is reachable. At this width every
 * admin route used to render the dashboard, so the governance screen could not be opened on a desktop browser.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";

let mockPath = "/";
const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };

jest.mock("expo-router", () => {
  const { Text } = require("react-native");
  return {
    useRouter: () => mockRouter,
    usePathname: () => mockPath,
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
    await fireEvent.press(screen.getByTestId("web-admin-governance-link"));
    expect(mockRouter.replace).toHaveBeenCalledWith("/(app)");
  });
});
