/** Cockpit > Accounts > Applications (#1612): what an admin can do with each application, and what is sent. */
import { beforeEach, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";

const mockCalls: { path: string; method: string; body?: any }[] = [];
const mockRow = { id: "11111111-aaaa", dealership: "A Motors", first_name: "Thandi", surname: "Nkosi", email: "t@example.com",
  mobile: "0820000000", province: "Gauteng", role: "Dealer principal", status: "new", created_at: "2026-12-01T08:00:00Z" };
let mockRows: any[] = [];
jest.mock("@/src/features/admin-shell/useStepUp", () => ({ useStepUp: () => ({ ready: async () => true, prompt: null }) }));
jest.mock("@/src/api", () => ({
  apiFetch: jest.fn(async (path: string, o: any = {}) => {
    mockCalls.push({ path, method: o.method || "GET", body: o.body ? JSON.parse(o.body) : undefined });
    if (path.startsWith("/api/admin/dealer-directory/applications")) return { applications: mockRows, next_after: null };
    throw new Error("unexpected " + path);
  }),
}));

const open = async () => {
  const { Applications } = require("@/src/features/admin-users/Applications");
  const { DialogHost } = require("@/src/components/feedback/DialogHost");
  await render(<><Applications /><DialogHost /></>);
  await screen.findByText("Thandi Nkosi · Gauteng");
};
const wait = () => act(async () => { await new Promise((r) => setTimeout(r, 300)); });

beforeEach(() => { mockCalls.length = 0; mockRows = [mockRow]; });

test("one whose email has an account is marked, can be declined and not accepted", async () => {
  mockRows = [{ ...mockRow, has_account: true }];
  await open();
  expect(screen.getByText("Already has an account")).toBeTruthy();
  expect(screen.getByTestId("application-accept-" + mockRow.id).props.accessibilityState?.disabled).toBe(true);
  expect(screen.getByTestId("application-decline-" + mockRow.id).props.accessibilityState?.disabled ?? false).toBe(false);
});
