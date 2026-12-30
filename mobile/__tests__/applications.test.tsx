/** Cockpit > Accounts > Applications (#1612): what an admin can do with each application, and what is sent. */
import { beforeEach, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Alert } from "react-native";

const mockCalls: { path: string; method: string; body?: any }[] = [];
const mockRow = { id: "11111111-aaaa", dealership: "A Motors", first_name: "Thandi", surname: "Nkosi", email: "t@example.com",
  mobile: "0820000000", province: "Gauteng", role: "Dealer principal", status: "new", created_at: "2026-12-01T08:00:00Z" };
let mockRows: any[] = [];
jest.mock("@/src/features/admin-shell/useStepUp", () => ({ useStepUp: () => ({ ready: async () => true, prompt: null }) }));
jest.mock("@/src/api", () => ({
  apiFetch: jest.fn(async (path: string, o: any = {}) => {
    mockCalls.push({ path, method: o.method || "GET", body: o.body ? JSON.parse(o.body) : undefined });
    if (path.startsWith("/api/admin/dealer-directory/applications")) return { applications: mockRows, next_after: null };
    if (path.endsWith("/reopen")) { mockRows = []; return { status: "new" }; }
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

test("a declined one shows its reason and is reopened after a confirmation", async () => {
  const asked = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  mockRows = [{ ...mockRow, full_application: true, status: "declined", decided_at: "2026-12-02T08:00:00Z", decline_reason: "No such dealer" }];
  await open();
  await fireEvent.press(screen.getByTestId("applications-declined"));
  await wait();
  expect(mockCalls[mockCalls.length - 1].path).toContain("&status=declined");
  expect(screen.getByText(/^Declined .*: No such dealer$/)).toBeTruthy();
  expect(screen.queryByTestId("application-review-" + mockRow.id)).toBeNull();
  await fireEvent.press(screen.getByTestId("application-reopen-" + mockRow.id));
  await wait();
  expect(mockCalls.filter((c) => c.method === "POST")).toEqual([]);
  const [, message, buttons] = asked.mock.calls[0] as any;
  expect(message).toContain("It is still deleted 180 days after they applied.");
  await act(async () => { buttons[1].onPress(); });
  await screen.findByText("No declined applications");
  expect(mockCalls.filter((c) => c.method === "POST").map((c) => c.path)).toEqual([`/api/admin/onboarding/${mockRow.id}/reopen`]);
});
