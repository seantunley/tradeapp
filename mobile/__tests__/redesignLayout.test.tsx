/**
 * The real app layout (app/(app)/_layout.tsx) (#476 review, #622): a dealer always gets the Car Feed (the
 * only dealer UI). On the web that puts Skip to content first, makes the content area `main` and
 * focusable from a script (the skip link's target), shows the dealer sidebar and gives the toasts its look. An admin on
 * a narrow screen keeps the classic layout: no skip link, no main area of its own, the classic toasts.
 */
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react-native";

let mockRole = "dealer";
let mockLoading = false;
let mockSignedOut = false;
let mockWidth = 1280;
let mockCanGive = false;
let mockPath = "/";
let mockView: string | undefined;
const mockSetParams = jest.fn();
const mockChoose = jest.fn();
const mockLogout = jest.fn(async () => {});
const mockReplace = jest.fn();
jest.mock("@/src/pwa/pwa", () => ({ isIos: () => false, isStandalone: () => false })); // it listens to a real browser as it loads
jest.mock("expo-router", () => {
  const { Text } = require("react-native");
  return {
    useRouter: () => ({ push: jest.fn(), replace: mockReplace, back: jest.fn(), setParams: mockSetParams }),
    usePathname: () => mockPath,
    useGlobalSearchParams: () => ({ view: mockView }),
    useLocalSearchParams: () => ({}),
    Slot: () => null,
    Link: ({ children, ...props }: { children: React.ReactNode }) => <Text {...props}>{children}</Text>,
    Tabs: Object.assign(() => <Text>screen</Text>, { Screen: () => null }),
  };
});
jest.mock("@/src/context/AuthContext", () => ({
  useAuth: () => ({
    user: mockLoading || mockSignedOut ? null : { id: "u1", role: mockRole, name: "Test User", is_cover_agent: mockCanGive },
    loading: mockLoading,
    logout: mockLogout,
  }),
}));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({
  DealershipSwitcher: () => null, useActingDealership: () => null, useRestoreActing: () => {}, chooseDealership: (id: string) => mockChoose(id),
}));
jest.mock("@/src/utils/features", () => ({ useFeatures: () => ({ rewards: false, loaded: true }) }));
// The flag off, as in every hosted build: it no longer decides anything for these screens.
jest.mock("@/src/redesign/fonts", () => ({ ...jest.requireActual<object>("@/src/redesign/fonts"), useRedesignAssets: () => true }));
jest.mock("react-native/Libraries/Utilities/useWindowDimensions", () => ({
  __esModule: true,
  default: () => ({ width: mockWidth, height: 800, scale: 1, fontScale: 1 }),
}));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
  SafeAreaView: ({ children }: { children: unknown }) => children,
}));
jest.mock("react-native-screens", () => ({ FullWindowOverlay: ({ children }: { children: unknown }) => children }));

const { Platform } = require("react-native");
const { toast, subscribeToasts } = require("@/src/components/feedback/toast");
const { ToastHost } = require("@/src/components/feedback/ToastHost");

const realOS = Platform.OS;
beforeEach(() => { Platform.OS = "web"; });
afterEach(async () => {
  Platform.OS = realOS;
  mockRole = "dealer";
  mockLoading = false;
  mockSignedOut = false;
  mockWidth = 1280;
  mockCanGive = false;
  mockPath = "/";
  mockView = undefined;
  await act(async () => {
    let list: { id: number }[] = [];
    subscribeToasts((l: { id: number }[]) => { list = l; })();
    list.forEach((t) => toast.dismiss(t.id));
  });
});

describe("app layout", () => {
  test("the sidebar lists the same links on Home as on every other page", async () => {
    const { DealerSidebar } = require("@/src/redesign/DealerSidebar");
    const links = () => screen.getAllByTestId(/^web-nav-/).map((link) => link.props.testID);
    const page = await render(<DealerSidebar />);
    expect(screen.queryByText("My Covers")).toBeNull();
    expect(screen.getByTestId("dad-joke")).toBeTruthy();
    expect(screen.getByText("Signed in as")).toBeTruthy();
    expect(screen.getByText("Valuation History")).toBeTruthy();
    for (const label of ["Reports", "Recon suppliers", "External dealers"]) expect(screen.queryByText(label)).toBeNull(); // in Settings
    expect(screen.getByText("Help & support")).toBeTruthy();
    expect(screen.getByText("Test User")).toBeTruthy();
    mockCanGive = true;
    await page.rerender(<DealerSidebar />);
    expect(screen.getByText("My Covers")).toBeTruthy();
    const onHome = links();
    expect(onHome).toEqual(expect.arrayContaining(["web-nav-getCover", "web-nav-giveCover", "web-nav-myCovers"]));
    for (const path of ["/submissions", "/get-cover", "/cover", "/history", "/vehicle/v1"]) {
      mockPath = path;
      await page.rerender(<DealerSidebar />);
      expect(links()).toEqual(onHome);
    }
    mockPath = "/my-covers";
    await page.rerender(<DealerSidebar />);
    expect(screen.getByTestId("web-nav-myCovers").props["aria-current"]).toBe("page");
    expect(screen.getByTestId("web-nav-home").props["aria-current"]).toBeUndefined();
    expect(screen.getByTestId("web-nav-myCovers").props.href).toBe("/my-covers");
    mockCanGive = false;
    await page.rerender(<DealerSidebar />);
    expect(screen.queryByTestId("web-nav-myCovers")).toBeNull();
  });

  test("collapsed, the menu keeps every line, each named by its icon's label, and opens again (#1551)", async () => {
    const { DealerSidebar } = require("@/src/redesign/DealerSidebar");
    const lines = () => screen.getAllByTestId(/^web-nav-/).map((line) => line.props.testID);
    const width = () => Object.assign({}, ...[screen.getByTestId("dealer-sidebar").props.style].flat(9)).width;
    mockCanGive = true;
    await render(<DealerSidebar />);
    const open = lines();
    expect(width()).toBe(200);
    await fireEvent.press(screen.getByLabelText("Collapse menu"));
    expect(width()).toBe(56);
    expect(lines()).toEqual(open);
    for (const name of ["Valuation History", "My Covers", "Alerts", "Help & support"]) {
      expect(screen.queryByText(name)).toBeNull();
      expect(screen.getByLabelText(name)).toBeTruthy();
    }
    expect(screen.getByLabelText("Profile: Test User")).toHaveTextContent("TU");
    expect(screen.queryByTestId("dad-joke")).toBeNull();
    await fireEvent.press(screen.getByLabelText("Expand menu"));
    expect(width()).toBe(200);
    expect(screen.getByText("Valuation History")).toBeTruthy();
  });

  test("choosing another dealership drops My Covers from the address first, and keeps the Worklist (#978)", async () => {
    const { useChooseDealership } = require("@/src/features/groups/useChooseDealership");
    mockView = "covers";
    const order: string[] = [];
    mockSetParams.mockImplementation(() => { order.push("address"); });
    mockChoose.mockImplementation(() => { order.push("dealership"); });
    const page = await renderHook(() => useChooseDealership() as (id: string) => void);
    page.result.current("DB");
    expect(mockSetParams).toHaveBeenCalledWith({ view: undefined });
    expect(mockChoose).toHaveBeenCalledWith("DB");
    expect(order).toEqual(["address", "dealership"]);
    mockView = "worklist";
    await page.rerender({});
    page.result.current("DB");
    expect(order).toEqual(["address", "dealership", "dealership"]);
  });

  test("the red icon beside Settings signs the dealer out (#974)", async () => {
    const Layout = require("@/app/(app)/_layout").default;
    await render(<Layout />);
    expect(screen.getByTestId("web-nav-settings")).toBeTruthy();
    await fireEvent.press(screen.getByLabelText("Sign out"));
    expect(mockLogout).toHaveBeenCalledTimes(1);
    expect(mockReplace).toHaveBeenCalledWith("/(auth)/login");
  });

  test("mounts the tab navigator only after the signed-in shell is known", async () => {
    const Layout = require("@/app/(app)/_layout").default;
    mockLoading = true;
    const { rerender } = await render(<Layout />);
    expect(screen.queryByText("screen")).toBeNull();
    mockLoading = false;
    await rerender(<Layout />);
    expect(screen.getByText("screen")).toBeTruthy();
    expect(screen.getByTestId("dealer-sidebar")).toBeTruthy();
    // A failed restoration or sign-out must unmount private screens before the login redirect.
    mockSignedOut = true;
    await rerender(<Layout />);
    expect(screen.queryByText("screen")).toBeNull();
    expect(screen.queryByTestId("dealer-sidebar")).toBeNull();
  });

  test("dealer, flag off: Skip to content first, the content area is main and takes focus without being a Tab stop", async () => {
    const Layout = require("@/app/(app)/_layout").default;
    await render(<><ToastHost /><Layout /></>);
    expect(screen.getByTestId("skip-to-content")).toBeTruthy();
    expect(screen.getByLabelText("Skip to content")).toBeTruthy();
    const main = screen.getByTestId("main-content");
    expect(main.props.nativeID).toBe("main");
    expect(main.props.role).toBe("main");
    expect(main.props.tabIndex).toBe(-1);
    expect(screen.getByTestId("dealer-sidebar")).toBeTruthy(); // the dealer sidebar
    await act(async () => { toast.success("Cover placed"); });
    expect(screen.getByTestId("toast-pills")).toBeTruthy(); // the redesign's look
  });

  test("admin on a narrow screen: no skip link or main area of its own, and the classic toasts", async () => {
    mockRole = "admin";
    mockWidth = 800;
    const Layout = require("@/app/(app)/_layout").default;
    await render(<><ToastHost /><Layout /></>);
    expect(screen.queryByTestId("skip-to-content")).toBeNull();
    expect(screen.queryByTestId("main-content")).toBeNull();
    expect(screen.queryByTestId("dealer-sidebar")).toBeNull();
    await act(async () => { toast.success("Saved"); });
    expect(screen.queryByTestId("toast-pills")).toBeNull();
    expect(screen.getByText("Saved")).toBeTruthy();
  });
});
