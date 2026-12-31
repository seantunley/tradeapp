import { beforeEach, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { bumpAuthGeneration } from "@/src/context/authGeneration";
import { NAV_GROUPS } from "@/src/features/admin-shell/nav";
import ReconReview from "@/src/features/admin-recon/ReconReview";

let mockRole = "admin";
const mockFetch = jest.fn<(path: string, options?: RequestInit) => Promise<unknown>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string, options?: RequestInit) => mockFetch(path, options) }));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "staff", role: mockRole } }) }));
jest.mock("@/src/features/profile/StepUpPrompt", () => () => null);

const source = { url: "https://example.co.za/repair", as_of: "2026-12-18", low: 4000, high: 6000, check: null };
const row = {
  id: "one", revision: "b".repeat(32), operation: "body_spray", label: "Respray",
  submitted_at: "2026-12-18T09:00:00Z", expires_at: "2027-01-17T09:00:00Z", dealership_id: "store",
  vehicle: { year: 2022, make: "Renault", model: "Duster", province: "Gauteng", repairer: "approved" },
  low: 4000, high: 6000, checks: [], sources: [source],
};
const checks = {
  ...row, id: "two", label: "Inspection checks", operation: "checks", low: null, high: null,
  checks: ["Confirm the service interval."], sources: [{ ...source, low: null, high: null, check: "Confirm the service interval." }],
};
const empty = { rows: [], more: false };
const press = (id: string) => fireEvent.press(screen.getByTestId(id));

beforeEach(() => {
  mockRole = "admin";
  mockFetch.mockReset().mockResolvedValue(empty);
});

test("the review queue is in the staff workspace and never reads as a dealer", async () => {
  expect(NAV_GROUPS.find(g => g.label === "Workspace")?.items.some(item => item.key === "recon-review")).toBe(true);
  mockRole = "dealer";
  await render(<ReconReview />);
  expect(screen.queryByTestId("recon-review")).toBeNull();
  expect(mockFetch).not.toHaveBeenCalled();
});

test("shows the price with its source and sends only the explicitly confirmed revision", async () => {
  mockFetch.mockResolvedValueOnce({ rows: [row], more: false }).mockResolvedValueOnce({ status: "approved" });
  await render(<ReconReview />);
  await waitFor(() => expect(screen.getByText("2022 Renault Duster")).toBeTruthy());
  expect(screen.getByRole("link", { name: /example.co.za/ })).toBeTruthy();
  expect(mockFetch.mock.calls[0][0]).toBe("/api/admin/recon-research?limit=10&offset=0");
  await press("approve-one");
  expect(screen.getByText(/including VAT/)).toBeTruthy();
  expect(mockFetch).toHaveBeenCalledTimes(1);
  await press("recon-review-confirm");
  await waitFor(() => expect(screen.getByText("Respray approved.")).toBeTruthy());
  expect(mockFetch.mock.calls[1][0]).toBe("/api/admin/recon-research/one/review");
  expect(mockFetch.mock.calls[1][1]?.method).toBe("POST");
  expect(JSON.parse(mockFetch.mock.calls[1][1]?.body as string)).toEqual({ decision: "approve", revision: row.revision });
  expect(screen.getByText("No pending reviews")).toBeTruthy();
});

test("supports paging and a stale decision reloads rather than applying it to fresh research", async () => {
  mockFetch.mockResolvedValueOnce({ rows: [row], more: true }).mockResolvedValueOnce({ rows: [checks], more: false })
    .mockRejectedValueOnce({ status: 409 });
  await render(<ReconReview />);
  await fireEvent.press(await screen.findByText("Next"));
  expect(mockFetch.mock.calls[1][0]).toContain("offset=10");
  expect(await screen.findByText("Confirm the service interval.")).toBeTruthy();
  await press("reject-two");
  await press("recon-review-confirm");
  expect(await screen.findByText(/changed or expired/)).toBeTruthy();
  expect(JSON.parse(mockFetch.mock.calls[2][1]?.body as string)).toEqual({ decision: "reject", revision: checks.revision });
  expect(mockFetch.mock.calls[3][0]).toContain("offset=0");
  expect(screen.queryByTestId("reject-two")).toBeNull();
});

test("a recent decision can be withdrawn: it says what it does and names the decision it takes back (#1614)", async () => {
  const decided = { id: "one", revision: row.revision, status: "approved", reviewed_at: "2026-12-19T09:00:00Z",
    vehicle: row.vehicle, operation: row.operation, label: row.label, low: 4000, high: 6000 };
  mockFetch.mockResolvedValueOnce({ ...empty, decided: [decided] }).mockResolvedValueOnce({ status: "review" })
    .mockResolvedValueOnce({ rows: [row], more: false, decided: [] });
  await render(<ReconReview />);
  await fireEvent.press(await screen.findByTestId("withdraw-one"));
  expect(screen.getByText(/the copy shared with others included/)).toBeTruthy();
  await press("recon-review-confirm");
  expect(await screen.findByText("Respray is back for review.")).toBeTruthy();
  expect(mockFetch.mock.calls[1][0]).toBe("/api/admin/recon-research/one/withdraw");
  expect(JSON.parse(mockFetch.mock.calls[1][1]?.body as string)).toEqual({ decision: "approve", revision: row.revision, reviewed_at: "2026-12-19T09:00:00Z" });
  expect(screen.getByTestId("approve-one")).toBeTruthy();
  expect(screen.queryByTestId("recon-decided")).toBeNull();
});

test("shows which guide prices have no publication date", async () => {
  mockFetch.mockResolvedValueOnce({ rows: [{ ...row, sources: [{ ...source, guide: true, as_of: null }] }], more: false });
  await render(<ReconReview />);
  expect(await screen.findByText("Guide · Undated")).toBeTruthy();
});

test("a broken citation cannot be opened or approved, but can be rejected", async () => {
  mockFetch.mockResolvedValueOnce({ rows: [{ ...row, sources: [{ ...source, url: "javascript:void(0)" }] }], more: false });
  await render(<ReconReview />);
  expect(await screen.findByText("Source unavailable")).toBeTruthy();
  expect(screen.queryByRole("link")).toBeNull();
  expect(screen.getByTestId("approve-one")).toBeDisabled();
  expect(screen.getByTestId("reject-one")).toBeEnabled();
});

test("a sign-in change removes the earlier decision and evidence", async () => {
  mockFetch.mockResolvedValueOnce({ rows: [row], more: false });
  await render(<ReconReview />);
  await fireEvent.press(await screen.findByTestId("approve-one"));
  await act(async () => { bumpAuthGeneration(); });
  expect(screen.queryByTestId("recon-review-confirm")).toBeNull();
  expect(screen.queryByTestId("approve-one")).toBeNull();
  expect(mockFetch.mock.calls.every(([, init]) => !init?.method)).toBe(true);
});
