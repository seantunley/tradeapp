/**
 * Operations console → Security: findings from threat detection are listed with who, what and the action taken,
 * and the admin's responses call the right endpoints.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";

const mockApiFetch = jest.fn<(path: string, options?: any) => Promise<any>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string, options?: any) => mockApiFetch(path, options) }));

const { SecurityView } = require("@/src/features/operations/views/SecurityView");

const DATA = {
  summary: { events: 2, open: 1, locked_users: 1, held_users: 0, blocked_addresses: 1, by_signal: {} },
  events: [
    { id: "e1", at: "2026-12-01T08:00:00+00:00", signal: "honeypot", severity: "critical", action: "locked",
      path: "/api/internal/users", method: "GET", ip: "203.0.113.10", user_agent: "GPTBot/1.2",
      user_id: "u1", email: "bot@dealer.example", role: "dealer", status: "open" },
    { id: "e2", at: "2026-12-01T07:00:00+00:00", signal: "probing", severity: "high", action: "signed out",
      path: "/api/submissions/x", ip: "198.51.100.1", status: "closed" },
  ],
  restricted_users: [{ id: "u1", email: "bot@dealer.example", security_locked_at: "2026-12-01T08:00:00+00:00" }],
  blocked_addresses: [{ ip: "198.51.100.66", until: "2026-12-02T08:00:00+00:00" }],
};

describe("Security view", () => {
  beforeEach(() => {
    mockApiFetch.mockReset();
    mockApiFetch.mockImplementation(async (path: string) => (path.startsWith("/api/operations/security?") ? DATA : { ok: true }));
  });

  test("lists open findings with who, where and what was done", async () => {
    await render(<SecurityView />);
    expect(await screen.findByText(/Tripwire hit · critical/)).toBeTruthy();
    expect(screen.getByText(/bot@dealer.example \(dealer\)/)).toBeTruthy();
    expect(screen.getByText(/GET \/api\/internal\/users/)).toBeTruthy();
    expect(screen.queryByText(/Probing other records/)).toBeNull(); // closed findings only under "All"
    await fireEvent.press(screen.getByText("All"));
    expect(await screen.findByText(/Probing other records · high/)).toBeTruthy();
  });

  test("unlock, close and release call the security endpoints", async () => {
    await render(<SecurityView />);
    await screen.findByText(/Tripwire hit/);
    fireEvent.press(screen.getByTestId("sec-unlock-u1"));
    await waitFor(() => expect(mockApiFetch).toHaveBeenCalledWith("/api/operations/security/users/u1/unlock", { method: "POST" }));
    fireEvent.press(screen.getByTestId("sec-close-e1"));
    await waitFor(() => expect(mockApiFetch).toHaveBeenCalledWith("/api/operations/security/events/e1/close", { method: "POST" }));
    fireEvent.press(screen.getAllByText("Release")[0]);
    await waitFor(() =>
      expect(mockApiFetch).toHaveBeenCalledWith("/api/operations/security/addresses/198.51.100.66/release", { method: "POST" }));
  });
});
