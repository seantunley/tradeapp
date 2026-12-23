import { beforeEach, expect, jest, test } from "@jest/globals";
import { render, screen } from "@testing-library/react-native";
import { navGroupsWith } from "@/src/features/admin-shell/nav";
import { supportsNocLayout } from "@/src/features/admin-shell/nocLayout";
import Backups from "@/app/backups";
import Operations from "@/app/operations";

let mockAllowed = false;
let mockFocused = true;
let mockRole = "admin";
const mockPoll = jest.fn();
const mockBackup = jest.fn(() => null);

jest.mock("@/src/features/admin-shell/nocLayout", () => ({
  ...jest.requireActual<typeof import("@/src/features/admin-shell/nocLayout")>("@/src/features/admin-shell/nocLayout"),
  useNocLayout: () => mockAllowed,
}));
jest.mock("@/src/context/AuthContext", () => ({
  useAuth: () => ({ user: { id: "admin1", role: mockRole } }),
}));
jest.mock("expo-router", () => {
  const { Text } = require("react-native");
  return {
    useRouter: () => ({}),
    useLocalSearchParams: () => ({}),
    useIsFocused: () => mockFocused,
    Redirect: ({ href }: { href: string }) => <Text>{href}</Text>,
  };
});
jest.mock("@/src/features/operations/useOperationsData", () => ({ useOperationsData: () => mockPoll() }));
jest.mock("@/src/features/admin-shell/OperationsPanel", () => ({ OperationsScreen: () => null }));
jest.mock("@/src/features/backups/BackupHost", () => ({ __esModule: true, default: mockBackup }));

beforeEach(() => {
  mockFocused = true;
  mockRole = "admin";
  mockAllowed = false;
  jest.clearAllMocks();
});

test("phone screens stay excluded after rotation and in a desktop browser mode", () => {
  expect(supportsNocLayout(390, 844)).toBe(false);
  expect(supportsNocLayout(932, 430, "Desktop")).toBe(false);
  expect(supportsNocLayout(1024, 768, "iPhone")).toBe(false);
  expect(supportsNocLayout(1200, 780, "Android 16 Mobile")).toBe(false);
  expect(supportsNocLayout(1440, 900, "", true)).toBe(false);
  expect(supportsNocLayout(600, 1024, "Android")).toBe(true);
  expect(supportsNocLayout(1440, 900)).toBe(true);
});

test("the sidebar removes both consoles independently of Rewards and keeps ordinary Billing", () => {
  for (const rewards of [false, true]) {
    const keys = navGroupsWith({ rewards }, false).flatMap((group) => group.items.map((item) => item.key));
    expect(keys).not.toContain("operations");
    expect(keys).not.toContain("backups");
    expect(keys).toContain("status"); // the overview works on a phone
    expect(keys).toContain("billing");
    expect(keys.includes("rewards")).toBe(rewards);
  }
  const desktop = navGroupsWith({ rewards: false }, true).flatMap((group) => group.items.map((item) => item.key));
  expect(desktop).toEqual(expect.arrayContaining(["status", "backups", "operations"]));
});

test("direct phone visits redirect before either host mounts", async () => {
  await render(<><Operations /><Backups /></>);
  expect(screen.getAllByText("/(app)")).toHaveLength(2);
  expect(mockPoll).not.toHaveBeenCalled();
  expect(mockBackup).not.toHaveBeenCalled();
});

test("unfocused routes and non-admins defer to the existing navigation guard", async () => {
  mockFocused = false;
  await render(<><Operations /><Backups /></>);
  expect(screen.queryByText("/(app)")).toBeNull();
  mockFocused = true;
  mockRole = "dealer";
  await screen.rerender(<><Operations /><Backups /></>);
  expect(screen.queryByText("/(app)")).toBeNull();
  expect(mockPoll).not.toHaveBeenCalled();
  expect(mockBackup).not.toHaveBeenCalled();
});

test("a supported screen mounts Operations and drops it if the layout becomes restricted", async () => {
  mockAllowed = true;
  await render(<Operations />);
  expect(mockPoll).toHaveBeenCalled();
  mockAllowed = false;
  await screen.rerender(<Operations />);
  expect(screen.getByText("/(app)")).toBeTruthy();
});
