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
    if (path.startsWith("/api/admin/people?")) return { total: 1, sites: [{ id: "a", name: "A Motors", province: "Gauteng" }], people: [
      { id: "d1", email: "d@example.com", name: "Dealer User", status: "active", office: false, base: "A Motors", dealership_id: "a",
        manager: false, cover: false, mode: "none", direct: [], provinces: [], scope_version: 0 }] };
    if (path === "/api/admin/dealers/d1/summary") return { dealer: { id: "d1", email: "d@example.com", active: true, dealership_id: "a",
      dealer_info: { first_name: "Dealer", last_name: "User", phone: "082", job_title: "Buyer" }, company_info: { company_name: "A Motors" } } };
    if (path === "/api/admin/dealers/d1") return { dealer: { id: "d1", profile_pic: null, cover_photo: null } };
    if (path === "/api/admin/dealerships/a") {
      if (!mockDetails) throw new Error("offline");
      return { dealership: mockDetails };
    }
    throw new Error("unexpected " + path);
  }),
}));
jest.mock("expo-image-picker", () => ({
  requestMediaLibraryPermissionsAsync: async () => ({ granted: true }),
  launchImageLibraryAsync: async () => ({ canceled: false, assets: [{ uri: "file:///x.jpg", base64: "AAAA", width: 1600, height: 900 }] }),
  MediaTypeOptions: { Images: "Images" },
}));

const reads = (path: string) => mockCalls.filter((c) => c.method === "GET" && c.path === path).length;
const saved = () => mockCalls.filter((c) => c.method === "PATCH").map((c) => c.body);
const wait = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const openDetails = async () => {
  const Screen = require("@/src/features/admin-users/AdminUsersScreen").default;
  const view = await render(<Screen />);
  await fireEvent.press((await screen.findAllByText("A Motors"))[0]);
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

test("the cockpit redrawing itself neither wipes what is typed nor reads the dealership again", async () => {
  const { view, Screen } = await openDetails();
  await fireEvent.changeText(screen.getByTestId("edit-dealership-name"), "A Motors Sandton");
  await view.rerender(<Screen />); // what the shell's badge does each minute
  await wait();
  expect(screen.getByDisplayValue("A Motors Sandton")).toBeTruthy();
  expect(reads("/api/admin/dealerships/a")).toBe(1);
  // Closed and opened again: what is saved, read afresh.
  await fireEvent.press(screen.getByTestId("edit-dealership-modal-close"));
  await fireEvent.press(screen.getByTestId("accounts-site-edit"));
  await wait();
  expect(screen.queryByDisplayValue("A Motors Sandton")).toBeNull();
  expect(reads("/api/admin/dealerships/a")).toBe(2);
});

test("a picked photo survives the cockpit redrawing itself", async () => {
  const Screen = require("@/src/features/admin-users/AdminUsersScreen").default;
  const view = await render(<Screen />);
  await fireEvent.press(await screen.findByTestId("access-d1"));
  await screen.findByText("Buyer");
  await fireEvent.press(screen.getByTestId("person-photos"));
  await wait();
  await fireEvent.press(screen.getByTestId("dealer-cover-upload"));
  await wait();
  expect(screen.getByTestId("dealer-cover-clear")).toBeTruthy();
  await view.rerender(<Screen />);
  await wait();
  expect(screen.getByTestId("dealer-cover-clear")).toBeTruthy();
  expect(reads("/api/admin/dealers/d1")).toBe(1);
});

test("after a failed read, saving clears none of the boxes it left blank", async () => {
  mockDetails = null;
  await openDetails();
  await fireEvent.changeText(screen.getByTestId("edit-dealership-name"), "A Motors Sandton");
  await fireEvent.press(screen.getByTestId("edit-dealership-submit"));
  expect(saved()).toEqual([{ name: "A Motors Sandton" }]);
});

test("Edit person sends nothing about the dealership and says where that is changed (#1612)", async () => {
  const Screen = require("@/src/features/admin-users/AdminUsersScreen").default;
  await render(<Screen />);
  await fireEvent.press(await screen.findByTestId("access-d1"));
  await screen.findByText("Buyer");
  await fireEvent.press(screen.getByTestId("person-edit"));
  expect(screen.queryByText("Company name")).toBeNull();
  expect(screen.getByText(/choose Edit dealership details/)).toBeTruthy();
  await fireEvent.press(screen.getByTestId("edit-dealer-save"));
  await wait();
  // The boxes are blank here (this file mocks the focus event that fills them): which fields go is the point.
  expect(Object.keys(saved()[0]).sort()).toEqual(["email", "first_name", "job_title", "last_name", "phone"]);
});
