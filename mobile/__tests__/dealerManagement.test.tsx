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
const paths = () => request.mock.calls.map(([path]) => String(path));
const site = (id: string, name: string) => ({ ...A, id, name });
let dealerships: { id: string; name: string }[]; // in the server's order: by name, then ID

beforeEach(() => {
  mockRole = "admin";
  dealerships = [A];
  request.mockReset();
  request.mockImplementation(async (path: string, options?: any) => {
    if (options?.method === "POST") {
      const made = site(`n${dealerships.length}`, JSON.parse(options.body).name);
      dealerships = [...dealerships, made];
      return { dealership: { id: made.id, name: made.name } };
    }
    const only = new URLSearchParams(path.split("?")[1]).get("dealership_id");
    const found = dealerships.filter(d => !only || d.id === only);
    return { dealerships: found.slice(0, 50), next_after: found.length > 50 ? "page 2" : null };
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

const create = async (name: string) => {
  await fireEvent.press(screen.getByTestId("dealers-new-dealership-btn"));
  await fireEvent.changeText(screen.getByTestId("new-dealership-name"), name);
  await fireEvent.press(screen.getByTestId("new-dealership-submit"));
  expect(await screen.findByText(`Add User to ${name}`)).toBeTruthy();
};
const dismiss: Record<string, () => Promise<unknown>> = {
  "the X": async () => fireEvent.press(screen.getAllByLabelText("Close").at(-1)!),
  Cancel: async () => fireEvent.press(screen.getByTestId("invite-cancel")),
  "the phone's own back": async () => {
    let node: any = screen.getByTestId("invite-email");
    while (node && !node.props.onRequestClose) node = node.parent;
    return fireEvent(node, "requestClose");
  },
};

test.each(Object.keys(dismiss))("a first user's draft never reaches the next dealership: closed with %s", async (how) => {
  await render(<AdminDealersScreen />);
  await screen.findByText("A Motors");
  await create("First Motors");
  await fireEvent.changeText(screen.getByTestId("invite-email"), "first@example.com");
  await fireEvent.changeText(screen.getByTestId("invite-password"), "not-a-real-one");
  await dismiss[how]();
  await waitFor(() => expect(screen.queryByTestId("invite-email")).toBeNull());
  await create("Second Motors");
  for (const key of ["email", "password"]) expect(screen.getByTestId(`invite-${key}`).props.value).toBe("");
});

test("the new dealership is shown when it is pages away, also among others of the same name", async () => {
  dealerships = [...Array.from({ length: 50 }, (_, i) => site(`a${i}`, "A Motors")), site("other", "New Motors")];
  await render(<AdminDealersScreen />);
  expect((await screen.findAllByText("A Motors")).length).toBeGreaterThan(0);
  await create("New Motors");
  await dismiss.Cancel();
  await waitFor(() => expect(screen.getAllByText("New Motors")).toHaveLength(1));
  expect(screen.queryByText("A Motors")).toBeNull();
  const last = new URLSearchParams(paths().at(-1)!.split("?")[1]);
  expect([last.get("dealership_id"), last.get("limit")]).toEqual(["n51", "50"]);
  await fireEvent.press(screen.getByTestId("dealers-show-all"));
  expect((await screen.findAllByText("A Motors")).length).toBeGreaterThan(0);
  expect(screen.queryByTestId("dealers-show-all")).toBeNull();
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

test("a regional manager gets no dealer directory and no New dealer (#972: their own screens)", async () => {
  mockRole = "regional_manager";
  await render(<AdminDealersScreen />);
  expect(await screen.findByText("Access restricted.")).toBeTruthy();
  expect(screen.queryByTestId("dealers-new-dealership-btn")).toBeNull();
  expect(paths().some(path => path.startsWith("/api/admin/dealer-directory"))).toBe(false);
});

test("an empty dealership still has account and dealership actions", async () => {
  const view = { loading: false, colors: {}, styles: {}, dealers: [], expandedGroups: {}, tabBarHeight: 0,
    refreshing: false, groups: [{ dealership_id: "D", dealership_name: "A Motors", dealership_active: true, users: [] }] };
  await render(<DealerList view={view as any} />);
  for (const id of ["group-add-user-D", "group-edit-details-D", "group-toggle-D"]) expect(screen.getByTestId(id)).toBeTruthy();
});
