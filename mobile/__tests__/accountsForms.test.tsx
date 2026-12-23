/** Accounts > Edit dealership details and a person's Photos: what they send, and what they keep (#1499). */
import { beforeEach, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";

const mockCalls: { path: string; method: string; body?: any }[] = [];
let mockDetails: any;
jest.mock("expo-router", () => ({ useFocusEffect: jest.fn(), useRouter: jest.fn() }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "adm" } }) }));
jest.mock("@/src/api", () => ({
  apiFetch: jest.fn(async (path: string, o: any = {}) => {
    mockCalls.push({ path, method: o.method || "GET", body: o.body ? JSON.parse(o.body) : undefined });
    if (path === "/api/admin/dealer-groups") return { groups: [] };
    if (path.startsWith("/api/admin/access-network?")) return { items: [{ id: "a", name: "A Motors", kind: "independent", size: 1 }] };
    if (path.startsWith("/api/admin/people?")) return { total: 0, sites: [{ id: "a", name: "A Motors", province: "Gauteng" }], people: [] };
    if (path === "/api/admin/dealerships/a") {
      if (!mockDetails) throw new Error("offline");
      return { dealership: mockDetails };
    }
    throw new Error("unexpected " + path);
  }),
}));

const saved = () => mockCalls.filter((c) => c.method === "PATCH").map((c) => c.body);
const wait = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const openDetails = async () => {
  const Screen = require("@/src/features/admin-users/AdminUsersScreen").default;
  const view = await render(<Screen />);
  await fireEvent.press(await screen.findByText("A Motors"));
  await fireEvent.press(await screen.findByTestId("accounts-site-edit"));
  await screen.findByTestId("edit-dealership-name");
  await wait();
  return { view, Screen };
};

beforeEach(() => {
  mockCalls.length = 0;
  mockDetails = { id: "a", name: "A Motors", address: "1 Main Road", province: "Gauteng", vat_no: "4520123456", company_reg_no: "2020/1",
    accounts_contact: { name: "Jane", phone: "082", email: "jane@old.example" } };
});

test("an emptied VAT number and accounts email are sent as cleared, with nothing else", async () => {
  await openDetails();
  await fireEvent.changeText(screen.getByDisplayValue("4520123456"), "");
  await fireEvent.changeText(screen.getByDisplayValue("jane@old.example"), " ");
  await fireEvent.press(screen.getByTestId("edit-dealership-submit"));
  expect(saved()).toEqual([{ vat_no: "", accounts_contact_email: "" }]);
});

test("after a failed read, saving clears none of the boxes it left blank", async () => {
  mockDetails = null;
  await openDetails();
  await fireEvent.changeText(screen.getByTestId("edit-dealership-name"), "A Motors Sandton");
  await fireEvent.press(screen.getByTestId("edit-dealership-submit"));
  expect(saved()).toEqual([{ name: "A Motors Sandton" }]);
});
