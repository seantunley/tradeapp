/**
 * The wide admin shell with the real router and the real scan screen (#1505). An address the shell has no screen for
 * goes to the Overview, and that screen must never start on the way: opening /scan clears the kept scan and asks for
 * the camera as soon as it mounts.
 */
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { act, screen } from "@testing-library/react-native";

const mockClearScan = jest.fn();
const mockRequestPermission = jest.fn();
let mockWidth = 1280;

jest.mock("@/src/pwa/pwa", () => ({ isIos: () => false, isStandalone: () => false })); // it listens to a real browser as it loads
jest.mock("@/src/features/scan/discScan", () => ({
  ...jest.requireActual<typeof import("@/src/features/scan/discScan")>("@/src/features/scan/discScan"),
  clearScan: () => mockClearScan(),
}));
jest.mock("expo-camera", () => ({
  CameraView: () => null,
  useCameraPermissions: () => [{ granted: false, canAskAgain: true }, mockRequestPermission],
}));
jest.mock("@/src/api", () => ({
  ...jest.requireActual<typeof import("@/src/api")>("@/src/api"),
  apiFetch: async () => ({ open: 0 }),
}));
jest.mock("@/src/context/AuthContext", () => ({
  useAuth: () => ({ user: { id: "adm", role: "admin" }, logout: jest.fn() }),
}));
jest.mock("@/src/components/WebAdminDashboard", () => {
  const { Text } = require("react-native");
  return function WebAdminDashboard() { return <Text>admin dashboard</Text>; };
});
jest.mock("@/src/utils/features", () => ({ useFeatures: () => ({ rewards: true, loaded: true }) }));
jest.mock("react-native/Libraries/Utilities/useWindowDimensions", () => ({
  __esModule: true,
  default: () => ({ width: mockWidth, height: 800, scale: 1, fontScale: 1 }),
}));

const { renderRouter } = require("expo-router/testing-library");
const { router } = require("expo-router");
const { Text } = require("react-native");

/** The group's real layout and scan screen; the other screens are names, since only their opening matters here. */
async function open(initialUrl: string) {
  const result = renderRouter({
    "(app)/_layout": require("@/app/(app)/_layout").default,
    "(app)/index": () => <Text>phone home</Text>,
    "(app)/scan": require("@/app/(app)/scan").default,
    "(app)/governance": () => <Text>governance screen</Text>,
  }, { initialUrl });
  await result;
  await act(async () => { jest.runOnlyPendingTimers(); });
  return { path: () => result.getPathname() };
}

beforeEach(() => {
  require("react-native").Platform.OS = "web";
  mockWidth = 1280;
  mockClearScan.mockClear();
  mockRequestPermission.mockClear();
});
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

test("opening /scan in the wide admin area goes to the Overview without starting the scan", async () => {
  const app = await open("/scan");
  expect(app.path()).toBe("/");
  expect(screen.getByText("admin dashboard")).toBeTruthy();
  expect(mockClearScan).not.toHaveBeenCalled();
  expect(mockRequestPermission).not.toHaveBeenCalled();
});

test("moving to /scan from inside the wide admin area doesn't start it either, and the menu still works after", async () => {
  const app = await open("/governance");
  expect(screen.getByText("governance screen")).toBeTruthy();
  await act(async () => { router.push("/scan"); });
  await act(async () => { jest.runOnlyPendingTimers(); });
  expect(app.path()).toBe("/");
  expect(mockClearScan).not.toHaveBeenCalled();
  expect(mockRequestPermission).not.toHaveBeenCalled();
  await act(async () => { router.push("/governance"); });
  expect(screen.getByText("governance screen")).toBeTruthy();
  await act(async () => { router.push({ pathname: "/", params: { view: "billing" } }); });
  expect(screen.getByText("admin dashboard")).toBeTruthy();
  expect(screen.queryByText("phone home", { includeHiddenElements: true })).toBeNull();
});

test("on a phone-width window an admin's scan opens as before", async () => {
  require("react-native").Platform.OS = "ios"; // the tab bar measures itself in a real browser only
  jest.spyOn(console, "warn").mockImplementation(() => {}); // the tabs name every screen; this test has three
  mockWidth = 800;
  const app = await open("/scan");
  expect(app.path()).toBe("/scan");
  expect(mockClearScan).toHaveBeenCalled();
  expect(mockRequestPermission).toHaveBeenCalled();
});
