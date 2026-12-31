import { beforeEach, expect, jest, test } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { OwnershipView } from "@/src/features/operations/views/OwnershipView";

const mockApiFetch = jest.fn<(path: string, options?: RequestInit) => Promise<unknown>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string, options?: RequestInit) => mockApiFetch(path, options) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "operator" } }) }));

const reading = {
  calendar: { weekdays: { start: "08:00", end: "17:00" }, saturday: { start: "08:00", end: "13:00" },
    sunday: null, closed_dates: [] },
  revision: 2, can_change: true, change_needs: null,
  is_open: false, next_open: "2026-12-21T06:00:00Z", as_of: "2026-12-20T19:00:00Z",
  scheduled: 27, processing: 0, overdue: 0, reorders_today: 7, average_minutes: null, success_percent: 0,
};
const LIST = "/api/operations/ownership/unresolved";
const nothing = { orders: [], reports: [], can_change: true, change_needs: null };
// The page's two reads: the queue (what these tests queue answers for) and the orders and reports to sort out.
const mockQueue = jest.fn<(path: string, options?: RequestInit) => Promise<unknown>>();
let unresolved: unknown = nothing;
beforeEach(() => {
  unresolved = nothing;
  mockQueue.mockReset().mockResolvedValue(reading);
  mockApiFetch.mockReset().mockImplementation((path, options) =>
    path === LIST ? Promise.resolve(unresolved) : mockQueue(path, options));
});

test("shows SAST, distinguishes no sample from zero and limits edits to operators", async () => {
  mockApiFetch.mockResolvedValueOnce({ ...reading, can_change: false, change_needs: "operator" });
  await render(<OwnershipView />);
  expect(await screen.findByText("Service closed")).toBeTruthy();
  expect(screen.getByText("Next opening · 21 Dec, 08:00 SAST")).toBeTruthy();
  expect(screen.getByText("27")).toBeTruthy();
  expect(screen.getByText("—")).toBeTruthy();
  expect(screen.getByText("0%")).toBeTruthy();
  expect(screen.queryByText("Edit schedule")).toBeNull();
  expect(screen.getByText("Only operators can change the schedule.")).toBeTruthy();
});

test("validates hours and holidays and submits a reason against the original revision", async () => {
  await render(<OwnershipView />);
  await fireEvent.press(await screen.findByText("Edit schedule"));
  await fireEvent.changeText(screen.getByLabelText("Saturday end"), "08:15");
  expect(screen.getByText(/at least 30 minutes/)).toBeTruthy();
  await fireEvent.changeText(screen.getByLabelText("Saturday end"), "12:00");
  await fireEvent.changeText(screen.getByLabelText("Closed dates"), "2026-02-30");
  expect(screen.getByText(/Use valid/)).toBeTruthy();
  await fireEvent.changeText(screen.getByLabelText("Closed dates"), "2026-12-25");
  await fireEvent.press(screen.getByText("Save schedule"));
  expect(mockQueue).toHaveBeenCalledTimes(1);
  await fireEvent.changeText(screen.getByLabelText("Reason for change"), "Holiday hours");
  await fireEvent.press(screen.getByText("Save schedule"));
  expect(await screen.findByText("Service hours saved.")).toBeTruthy();
  expect(mockQueue.mock.calls[1][0]).toBe("/api/operations/ownership");
  expect(mockQueue.mock.calls[1][1]?.method).toBe("PATCH");
  expect(JSON.parse(String(mockQueue.mock.calls[1][1]?.body))).toEqual({
    calendar: { ...reading.calendar, saturday: { start: "08:00", end: "12:00" }, closed_dates: ["2026-12-25"] },
    revision: 2, reason: "Holiday hours",
  });
  expect(mockQueue).toHaveBeenCalledTimes(3);
});

test("refreshes a conflicting revision and prevents stale edits from overwriting it", async () => {
  await render(<OwnershipView />);
  await fireEvent.press(await screen.findByText("Edit schedule"));
  await fireEvent.press(screen.getByText("Open day"));
  await fireEvent.changeText(screen.getByLabelText("Reason for change"), "Open Sundays");
  mockQueue.mockRejectedValueOnce({ status: 409 }).mockResolvedValue({ ...reading, revision: 3 });
  await fireEvent.press(screen.getByText("Save schedule"));
  expect(await screen.findByText(/Schedule updated elsewhere/)).toBeTruthy();
  await fireEvent.press(screen.getByText("Save schedule"));
  expect(mockQueue).toHaveBeenCalledTimes(3);
  await fireEvent.press(screen.getByText("Discard edits"));
  expect(screen.getByText("Closed")).toBeTruthy();
});

test("lists unconfirmed orders and kept reports, and each action names what it does and carries its reason (#1499)", async () => {
  const lost = { kind: "car", id: "s1", reference: "TA-1", vin: "WVWZZZ6RZEY000321", dealership: "A Motors",
    status: "ordering", ordered_at: "2026-12-20T08:00:00Z", client_guid: "g-lost" };
  unresolved = { ...nothing, orders: [lost], reports: [
    { id: "r1", received_at: "2026-12-20T09:00:00Z", reason: "no order with this client_guid", vin: lost.vin,
      client_guid: "g-x", has_report: true, orders: [lost] },
    { id: "r2", received_at: "2026-12-20T09:00:00Z", reason: "no client_guid", vin: "", client_guid: null,
      has_report: false, orders: [] }] };
  await render(<OwnershipView />);
  expect(await screen.findByText("TA-1 · A Motors")).toBeTruthy();
  expect(screen.getByText("Order reference g-lost")).toBeTruthy();
  await fireEvent.press(screen.getByTestId("own-release-s1"));
  expect(screen.getByText(/Release it only when the supplier says it has no such order/)).toBeTruthy();
  await fireEvent.changeText(screen.getByTestId("own-release-s1-reason"), "Supplier has no such order");
  await fireEvent.press(screen.getByTestId("own-release-s1-go-0"));
  expect(mockQueue).toHaveBeenCalledWith("/api/operations/ownership/orders/release", expect.objectContaining({
    method: "POST", body: JSON.stringify({ kind: "car", order_id: "s1", reason: "Supplier has no such order" }) }));

  await fireEvent.press(screen.getByTestId("own-r1"));
  expect(screen.getByText("Attach to TA-1 · A Motors, 20 Dec, 10:00 SAST")).toBeTruthy();
  await fireEvent.changeText(screen.getByTestId("own-r1-reason"), "Same car, confirmed");
  await fireEvent.press(screen.getByTestId("own-r1-go-0"));
  expect(mockQueue).toHaveBeenCalledWith("/api/operations/ownership/reports/r1/attach", expect.objectContaining({
    body: JSON.stringify({ kind: "car", order_id: "s1", reason: "Same car, confirmed" }) }));
  expect(screen.getByText(/No copy of this report was kept/)).toBeTruthy();
});

test("a report dismissed by mistake is listed and put back with a reason (#1614)", async () => {
  unresolved = { ...nothing, dismissed: [{ id: "r9", received_at: "2026-12-20T09:00:00Z", resolved_at: "2026-12-21T09:00:00Z",
    reason: "no client_guid", vin: "WVWZZZ6RZEY000321", client_guid: null }] };
  await render(<OwnershipView />);
  await fireEvent.press(await screen.findByTestId("own-r9"));
  await fireEvent.changeText(screen.getByTestId("own-r9-reason"), "Dismissed the wrong one");
  unresolved = nothing;
  await fireEvent.press(screen.getByTestId("own-r9-go-0"));
  expect(mockQueue).toHaveBeenCalledWith("/api/operations/ownership/reports/r9/put-back", expect.objectContaining({
    method: "POST", body: JSON.stringify({ reason: "Dismissed the wrong one" }) }));
  expect(screen.queryByText("Recently dismissed reports")).toBeNull();
});

test("shows the list without actions to an admin who isn't a verified operator", async () => {
  unresolved = { orders: [{ kind: "vin", id: "v1", reference: null, vin: "X", dealership: null, status: "pending",
    ordered_at: null, client_guid: "g" }], reports: [], can_change: false, change_needs: "operator" };
  await render(<OwnershipView />);
  expect(await screen.findByText("VIN report")).toBeTruthy();
  expect(screen.queryByTestId("own-release-v1")).toBeNull();
  expect(screen.getByText(/Operator access required/)).toBeTruthy();
});
