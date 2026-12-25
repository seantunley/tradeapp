/**
 * New dealership and its first user, on Cockpit > Accounts (#1049, #1081). The old dealer management screen is gone:
 * the /dealers route is Accounts for admins and sends anyone else home. Backend mocked.
 */
import { beforeEach, expect, jest, test } from "@jest/globals";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { apiFetch } from "@/src/api";
import AdminUsersScreen from "@/src/features/admin-users/AdminUsersScreen";

let mockRole = "admin";
jest.mock("@/src/api", () => ({ apiFetch: jest.fn() }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u", role: mockRole }, logout: jest.fn() }) }));
jest.mock("expo-router", () => ({
  useFocusEffect: jest.fn(),
  useRouter: () => ({ back: jest.fn() }),
  Redirect: ({ href }: { href: string }) => { const { Text } = require("react-native"); return <Text>{"redirect " + href}</Text>; },
}));

const request = jest.mocked(apiFetch);
const paths = () => request.mock.calls.map(([path]) => String(path));
const posts = () => request.mock.calls.filter(([, options]: any) => options?.method === "POST");
let made: string[];

beforeEach(() => {
  mockRole = "admin";
  made = [];
  request.mockReset();
  request.mockImplementation(async (path: string, options?: any) => {
    if (options?.method === "POST") {
      const name = JSON.parse(options.body).name;
      made.push(name);
      return { dealership: { id: "n" + made.length, name } };
    }
    if (path.startsWith("/api/admin/access-network?"))
      return { items: [{ id: "a", name: "A Motors", kind: "independent" }, ...made.map((name, i) => ({ id: "n" + (i + 1), name, kind: "independent" }))] };
    if (path.startsWith("/api/admin/people?")) return { total: 0, sites: [{ id: "a", name: "A Motors" }], people: [] };
    throw new Error("unexpected " + path);
  });
});

const openAccounts = async () => {
  await render(<AdminUsersScreen />);
  expect((await screen.findAllByText("A Motors")).length).toBeGreaterThan(0);
  await fireEvent.press(screen.getByText("Choose group or dealership")); // the test screen is narrow: open the network panel
};
const create = async (name: string) => {
  await fireEvent.press(screen.getByTestId("accounts-new-dealership"));
  await fireEvent.changeText(screen.getByTestId("new-dealership-name"), name);
  await fireEvent.press(screen.getByTestId("new-dealership-submit"));
  expect(await screen.findByText(`Add a person to ${name}`)).toBeTruthy();
};

test("New dealership creates it from Accounts, offers its first user and then lists it", async () => {
  await openAccounts();
  await fireEvent.press(screen.getByTestId("accounts-new-dealership"));
  await fireEvent.press(screen.getByTestId("new-dealership-submit"));
  expect(screen.getByText("Dealership name is required")).toBeTruthy();
  await fireEvent.changeText(screen.getByTestId("new-dealership-name"), "New Motors");
  await fireEvent.press(screen.getByTestId("new-dealership-submit"));
  expect(await screen.findByText("Add a person to New Motors")).toBeTruthy();
  expect(screen.queryByTestId("new-dealership-name")).toBeNull();
  await fireEvent.press(screen.getAllByLabelText("Close").at(-1)!);
  expect(await screen.findByText("New Motors")).toBeTruthy();
  // The bounded network list is read again; the full dealer and dealership lists never are.
  expect(paths().filter(path => path.startsWith("/api/admin/access-network?")).length).toBeGreaterThan(1);
  expect(paths().filter(path => path.startsWith("/api/admin/dealers?") || path.includes("brief=true"))).toEqual([]);
});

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
  await openAccounts();
  await create("First Motors");
  await fireEvent.changeText(screen.getByTestId("invite-email"), "first@example.com");
  await fireEvent.changeText(screen.getByTestId("invite-password"), "not-a-real-one");
  await dismiss[how]();
  await waitFor(() => expect(screen.queryByTestId("invite-email")).toBeNull());
  await create("Second Motors");
  for (const key of ["email", "password"]) expect(screen.getByTestId(`invite-${key}`).props.value).toBe("");
});

test("closing New dealership keeps Accounts and creates nothing", async () => {
  await openAccounts();
  await fireEvent.press(screen.getByTestId("accounts-new-dealership"));
  await fireEvent.press(screen.getByTestId("new-dealership-close"));
  await waitFor(() => expect(screen.queryByTestId("new-dealership-name")).toBeNull());
  expect(screen.getAllByText("A Motors").length).toBeGreaterThan(0);
  expect(posts()).toEqual([]);
});

test.each(["regional_manager", "dealer"])("the old dealers address sends a %s home and reads nothing", async (role) => {
  mockRole = role;
  const Dealers = require("../app/(app)/dealers").default;
  await render(<Dealers />);
  expect(screen.getByText("redirect /")).toBeTruthy();
  expect(request).not.toHaveBeenCalled();
});
