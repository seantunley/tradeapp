import { beforeEach, expect, jest, test } from "@jest/globals";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { apiFetch } from "@/src/api";
import { DealerList } from "@/src/features/dealers/sections/DealerList";
import AdminDealersScreen from "@/src/features/admin-dealers/AdminDealersScreen";

let mockRole = "admin";
jest.mock("@/src/api", () => ({ apiFetch: jest.fn() }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u", role: mockRole }, logout: jest.fn() }) }));
jest.mock("expo-router", () => ({ useFocusEffect: (run: () => void) => require("react").useEffect(run, [run]), useRouter: jest.fn() }));

const request = jest.mocked(apiFetch);
const A = { id: "a", name: "A Motors", users: 1, active_users: 1, archived_users: 0, groups: [] };
const NEW = { id: "n", name: "New Motors", users: 0, active_users: 0, archived_users: 0, groups: [] };
const paths = () => request.mock.calls.map(([path]) => String(path));
let dealerships: object[];

beforeEach(() => {
  mockRole = "admin";
  dealerships = [A];
  request.mockReset();
  request.mockImplementation(async (path: string, options?: any) => {
    if (options?.method === "POST") { dealerships = [A, NEW]; return { dealership: { id: "n", name: "New Motors" } }; }
    return { dealerships };
  });
});

test("New dealer creates a dealership from the directory, offers its first user and then lists it (#1049)", async () => {
  await render(<AdminDealersScreen />);
  expect(await screen.findByText("A Motors")).toBeTruthy();
  await fireEvent.press(screen.getByTestId("dealers-new-dealership-btn"));
  await fireEvent.press(screen.getByTestId("new-dealership-submit"));
  expect(screen.getByText("Dealership name is required")).toBeTruthy();
  await fireEvent.changeText(screen.getByTestId("new-dealership-name"), "New Motors");
  await fireEvent.press(screen.getByTestId("new-dealership-submit"));
  expect(await screen.findByText("Add User to New Motors")).toBeTruthy();
  expect(screen.queryByTestId("new-dealership-name")).toBeNull();
  await fireEvent.press(screen.getAllByLabelText("Close").at(-1)!);
  expect(await screen.findByText("New Motors")).toBeTruthy();
  // The older page's full account list is never read.
  expect(paths().filter(path => path.startsWith("/api/admin/dealers?"))).toEqual([]);
});

test("cancelling New dealer keeps the directory", async () => {
  await render(<AdminDealersScreen />);
  await screen.findByText("A Motors");
  await fireEvent.press(screen.getByTestId("dealers-new-dealership-btn"));
  await fireEvent.press(screen.getByTestId("new-dealership-close"));
  await waitFor(() => expect(screen.queryByTestId("new-dealership-name")).toBeNull());
  expect(screen.getByText("A Motors")).toBeTruthy();
  expect(request.mock.calls.some(([, options]: any) => options?.method === "POST")).toBe(false);
});

test("a regional manager stays read-only", async () => {
  mockRole = "regional_manager";
  await render(<AdminDealersScreen />);
  await screen.findByText("A Motors");
  expect(screen.queryByTestId("dealers-new-dealership-btn")).toBeNull();
});

test("an empty dealership still has account and dealership actions", async () => {
  const view = { loading: false, colors: {}, styles: {}, dealers: [], expandedGroups: {}, tabBarHeight: 0,
    refreshing: false, groups: [{ dealership_id: "D", dealership_name: "A Motors", dealership_active: true, users: [] }] };
  await render(<DealerList view={view as any} />);
  for (const id of ["group-add-user-D", "group-edit-details-D", "group-toggle-D"]) expect(screen.getByTestId(id)).toBeTruthy();
});
