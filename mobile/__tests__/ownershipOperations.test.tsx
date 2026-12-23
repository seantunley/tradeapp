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
beforeEach(() => { mockApiFetch.mockReset().mockResolvedValue(reading); });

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
  expect(mockApiFetch).toHaveBeenCalledTimes(1);
  await fireEvent.changeText(screen.getByLabelText("Reason for change"), "Holiday hours");
  await fireEvent.press(screen.getByText("Save schedule"));
  expect(await screen.findByText("Service hours saved.")).toBeTruthy();
  expect(mockApiFetch.mock.calls[1][0]).toBe("/api/operations/ownership");
  expect(mockApiFetch.mock.calls[1][1]?.method).toBe("PATCH");
  expect(JSON.parse(String(mockApiFetch.mock.calls[1][1]?.body))).toEqual({
    calendar: { ...reading.calendar, saturday: { start: "08:00", end: "12:00" }, closed_dates: ["2026-12-25"] },
    revision: 2, reason: "Holiday hours",
  });
  expect(mockApiFetch).toHaveBeenCalledTimes(3);
});

test("refreshes a conflicting revision and prevents stale edits from overwriting it", async () => {
  await render(<OwnershipView />);
  await fireEvent.press(await screen.findByText("Edit schedule"));
  await fireEvent.press(screen.getByText("Open day"));
  await fireEvent.changeText(screen.getByLabelText("Reason for change"), "Open Sundays");
  mockApiFetch.mockRejectedValueOnce({ status: 409 }).mockResolvedValue({ ...reading, revision: 3 });
  await fireEvent.press(screen.getByText("Save schedule"));
  expect(await screen.findByText(/Schedule updated elsewhere/)).toBeTruthy();
  await fireEvent.press(screen.getByText("Save schedule"));
  expect(mockApiFetch).toHaveBeenCalledTimes(3);
  await fireEvent.press(screen.getByText("Discard edits"));
  expect(screen.getByText("Closed")).toBeTruthy();
});
