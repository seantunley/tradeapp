/**
 * The real app layout (app/(app)/_layout.tsx) (#476 review, #622): a dealer always gets the Car Feed (the
 * only dealer UI). On the web that puts Skip to content first, makes the content area `main` and
 * focusable from a script (the skip link's target), shows the dealer sidebar and gives the toasts its look. An admin on
 * a narrow screen keeps the classic layout: no skip link, no main area of its own, the classic toasts.
 */
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";

let mockRole = "dealer";
let mockLoading = false;
let mockWidth = 1280;
let mockCanGive = false;
let mockPath = "/";
let mockView: string | undefined;
const mockPush = jest.fn();
jest.mock("expo-router", () => {
  const { Text } = require("react-native");
  return {
    useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn() }),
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
    user: mockLoading ? null : { id: "u1", role: mockRole, name: "Test User", is_cover_agent: mockCanGive },
    loading: mockLoading,
    logout: jest.fn(),
  }),
}));
jest.mock("@/src/features/groups/DealershipSwitcher", () => ({
  DealershipSwitcher: () => null, useActingDealership: () => null, useRestoreActing: () => {},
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
    expect(screen.queryByText("My covers")).toBeNull();
    expect(screen.getByTestId("dad-joke")).toBeTruthy();
    expect(screen.getAllByText("Test User")).toHaveLength(2); // no dealership here: the name welcomes and signs the foot
    mockCanGive = true;
    await page.rerender(<DealerSidebar />);
    expect(screen.getByText("My covers")).toBeTruthy();
    const onHome = links();
    expect(onHome).toEqual(expect.arrayContaining(["web-nav-getCover", "web-nav-giveCover", "web-nav-my-covers"]));
    for (const path of ["/submissions", "/get-cover", "/cover", "/history", "/vehicle/v1"]) {
      mockPath = path;
      await page.rerender(<DealerSidebar />);
      expect(links()).toEqual(onHome);
    }
    mockPath = "/";
    mockView = "covers";
    await page.rerender(<DealerSidebar />);
    expect(screen.getByTestId("web-nav-my-covers").props["aria-current"]).toBe("page");
    expect(screen.getByTestId("web-nav-home").props["aria-current"]).toBeUndefined();
    mockPath = "/submissions";
    await page.rerender(<DealerSidebar />);
    expect(screen.getByTestId("web-nav-my-covers").props["aria-current"]).toBeUndefined();
    expect(screen.getByTestId("web-nav-my-covers").props.href).toEqual({ pathname: "/", params: { view: "covers" } });
    mockCanGive = false;
    await page.rerender(<DealerSidebar />);
    expect(screen.queryByTestId("web-nav-my-covers")).toBeNull();
  });

  test("the sidebar welcomes the dealer, and the arrow at its foot opens the pages that are not in the menu (#974)", async () => {
    // The closing listeners are the browser's; there is no document in this test environment.
    const page = globalThis as { document?: unknown };
    const realDocument = page.document;
    page.document = { addEventListener: () => {}, removeEventListener: () => {} };
    try {
      const { DealerSidebar } = require("@/src/redesign/DealerSidebar");
      const view = await render(<DealerSidebar />);
      expect(screen.getByText("Welcome")).toBeTruthy();
      expect(screen.getByText("My valuations")).toBeTruthy();
      expect(screen.getByText("Valuation history")).toBeTruthy();
      expect(screen.queryByTestId("dealer-account-menu")).toBeNull();
      expect(screen.queryByTestId("web-nav-vinReports")).toBeNull();
      await fireEvent.press(screen.getByTestId("web-nav-account"));
      for (const key of ["profile", "vinReports", "help", "sign-out"]) expect(screen.getByTestId(`web-nav-${key}`)).toBeTruthy();
      await fireEvent.press(screen.getByTestId("web-nav-vinReports"));
      expect(mockPush).toHaveBeenCalledWith("/vin-reports");
      expect(screen.queryByTestId("dealer-account-menu")).toBeNull();
      await view.unmount();
    } finally {
      page.document = realDocument;
    }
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
