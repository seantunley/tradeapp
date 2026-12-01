/**
 * Operations console → Security: findings from threat detection are listed with who, what and the action taken.
 * Every action on a user or address is confirmed for that target with a reason (and the password when the server
 * asks), shows whether it happened, and is off while the reading may be out of date. Late or stale readings never
 * replace newer ones, and a change of signed-in user clears the screen.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";

const mockApiFetch = jest.fn<(path: string, options?: any) => Promise<any>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string, options?: any) => mockApiFetch(path, options) }));
let mockUser = { id: "adm" };
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser }) }));

const { SecurityView } = require("@/src/features/operations/views/SecurityView");

const DATA = {
  summary: { events: 2, open: 1, locked_users: 1, held_users: 0, blocked_addresses: 1 },
  events: [
    { id: "e1", at: "2026-12-01T08:00:00+00:00", signal: "honeypot", severity: "critical", action: "locked",
      path: "/api/internal/users", method: "GET", ip: "203.0.113.10", user_agent: "GPTBot/1.2",
      user_id: "u1", email: "bot@dealer.example", role: "dealer", status: "open" },
    { id: "e2", at: "2026-12-01T07:00:00+00:00", signal: "probing", severity: "high", action: "signed out",
      path: "/api/submissions/x", ip: "198.51.100.1", status: "closed" },
    { id: "e3", at: "2026-12-01T06:00:00+00:00", signal: "probing", severity: "high", action: "recorded",
      path: "/api/submissions/y", ip: "198.51.100.2", user_id: "a2", email: "ops@tradeapp.example", role: "admin", status: "open" },
  ],
  restricted_users: [{ id: "u1", email: "bot@dealer.example", security_locked_at: "2026-12-01T08:00:00+00:00" }],
  blocked_addresses: [{ ip: "198.51.100.66", until: "2026-12-02T08:00:00+00:00" }],
};
const isOverview = (path: string) => path.startsWith("/api/operations/security?");
const posts = () => mockApiFetch.mock.calls.filter(([, o]) => o?.method === "POST");
const httpError = (status: number, detail: string, data: object = {}) =>
  Object.assign(new Error(detail), { status, data: { detail, ...data } });

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

async function openDialog(testID: string) {
  await render(<SecurityView />);
  await screen.findByText(/Tripwire hit/);
  await fireEvent.press(screen.getByTestId(testID));
}

describe("Security view", () => {
  beforeEach(() => {
    mockUser = { id: "adm" };
    mockApiFetch.mockReset();
    mockApiFetch.mockImplementation(async (path: string) => (isOverview(path) ? DATA : { ok: true }));
  });

  test("lists open findings with who, where and what was done, and when it was read", async () => {
    await render(<SecurityView />);
    expect(await screen.findByText(/Tripwire hit · critical/)).toBeTruthy();
    expect(screen.getByText(/bot@dealer.example \(dealer\)/)).toBeTruthy();
    expect(screen.getByText(/GET \/api\/internal\/users/)).toBeTruthy();
    expect(screen.getByText(/^Last updated \d\d:\d\d:\d\d$/)).toBeTruthy();
    expect(screen.queryByText(/Probing other records · high/)).toBeTruthy(); // e3 is open
    expect(screen.queryByText(/198\.51\.100\.1$/)).toBeNull(); // closed findings only under "All"
    await fireEvent.press(screen.getByText("All"));
    expect(await screen.findByText(/198\.51\.100\.1$/)).toBeTruthy();
  });

  test("an action names its target and is sent only with a reason", async () => {
    await openDialog("sec-unlock-u1");
    expect(screen.getByText("Unlock bot@dealer.example?")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("sec-confirm"));
    expect(posts()).toHaveLength(0); // no reason, no request
    await fireEvent.changeText(screen.getByLabelText("Reason, for the audit record"), "  Confirmed with the dealer  ");
    await fireEvent.press(screen.getByTestId("sec-confirm"));
    await waitFor(() => expect(posts()).toHaveLength(1));
    const [path, options] = posts()[0];
    expect(path).toBe("/api/operations/security/users/u1/unlock");
    expect(JSON.parse(options.body)).toEqual({ reason: "Confirmed with the dealer" });
    expect(await screen.findByText("Done: Unlock bot@dealer.example.")).toBeTruthy();
    expect(screen.queryByText("Unlock bot@dealer.example?")).toBeNull();
  });

  test("asks for the password when the server wants a fresh sign-in, then sends it", async () => {
    let asked = false;
    mockApiFetch.mockImplementation(async (path: string, o?: any) => {
      if (isOverview(path)) return DATA;
      if (!JSON.parse(o.body).password) {
        asked = true;
        throw httpError(403, "Enter your password to confirm this action.", { step_up: "password" });
      }
      return { ok: true };
    });
    await openDialog("sec-address-198.51.100.66");
    expect(screen.getByText("Release address 198.51.100.66?")).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText("Reason, for the audit record"), "False alarm");
    await fireEvent.press(screen.getByTestId("sec-confirm"));
    expect(await screen.findByText("Enter your password to confirm this action.")).toBeTruthy();
    expect(asked).toBe(true);
    await fireEvent.changeText(screen.getByLabelText("Your password"), "Correct-Horse-1");
    await fireEvent.press(screen.getByTestId("sec-confirm"));
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(posts()[1][0]).toBe("/api/operations/security/addresses/198.51.100.66/release");
    expect(JSON.parse(posts()[1][1].body)).toEqual({ reason: "False alarm", password: "Correct-Horse-1" });
    expect(await screen.findByText("Done: Release address 198.51.100.66.")).toBeTruthy();
  });

  test("a refused action on a protected admin says it was not done", async () => {
    mockApiFetch.mockImplementation(async (path: string) => {
      if (isOverview(path)) return DATA;
      throw httpError(409, "That is the last admin who can sign in, so it can't be locked.");
    });
    await openDialog("sec-lock-e3");
    expect(screen.getByText("Lock admin account ops@tradeapp.example?")).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText("Reason, for the audit record"), "Suspicious");
    await fireEvent.press(screen.getByTestId("sec-confirm"));
    expect(await screen.findByText(/^Not done: Lock ops@tradeapp.example\. That is the last admin/)).toBeTruthy();
    expect(JSON.parse(posts()[0][1].body)).toEqual({ reason: "Suspicious", force: true });
  });

  test("no answer from the server is reported as unknown, not as done or failed", async () => {
    mockApiFetch.mockImplementation(async (path: string) => {
      if (isOverview(path)) return DATA;
      throw new Error("Aborted");
    });
    await openDialog("sec-signout-e1");
    await fireEvent.changeText(screen.getByLabelText("Reason, for the audit record"), "Stolen phone");
    await fireEvent.press(screen.getByTestId("sec-confirm"));
    expect(await screen.findByText(/No answer from the server\. Sign out everywhere bot@dealer.example may or may not/)).toBeTruthy();
  });

  test("when the findings can't be loaded it says unavailable, not zero, and actions are off", async () => {
    await render(<SecurityView />);
    await screen.findByText(/Tripwire hit/);
    mockApiFetch.mockImplementation(async (path: string) => {
      if (isOverview(path)) throw new Error("Network request failed");
      return { ok: true };
    });
    await fireEvent.press(screen.getByTestId("sec-close-e1")); // succeeds, then the refresh fails
    expect(await screen.findByText(/Security findings are unavailable\. Showing what was known at/)).toBeTruthy();
    expect(screen.getAllByText("Unavailable")).toHaveLength(5);
    expect(screen.queryByText("0")).toBeNull();
    for (const id of ["sec-unlock-u1", "sec-lock-e1", "sec-close-e1", "sec-address-198.51.100.66"]) {
      expect(screen.getByTestId(id)).toBeDisabled();
    }
  });

  test("nothing loaded at all says unavailable", async () => {
    mockApiFetch.mockImplementation(async () => {
      throw new Error("Network request failed");
    });
    await render(<SecurityView />);
    expect(await screen.findByText("Security findings are unavailable. Retrying.")).toBeTruthy();
  });

  test("a slow reading overtaken by the refresh after an action is dropped", async () => {
    jest.useFakeTimers();
    try {
      const slow = deferred<any>();
      const newer = { ...DATA, events: [{ ...DATA.events[1], id: "e9", status: "open", ip: "192.0.2.9" }] };
      let polls = 0;
      mockApiFetch.mockImplementation(async (path: string) => {
        if (!isOverview(path)) return { ok: true };
        polls += 1;
        return polls === 1 ? DATA : polls === 2 ? slow.promise : newer;
      });
      await render(<SecurityView />);
      await screen.findByText(/Tripwire hit/);
      await act(async () => jest.advanceTimersByTime(15000)); // the next poll starts, and hangs
      expect(polls).toBe(2);
      await fireEvent.press(screen.getByTestId("sec-close-e1")); // done, so the view refreshes
      expect(await screen.findByText(/192\.0\.2\.9/)).toBeTruthy();
      await act(async () => slow.resolve(DATA)); // the hung poll answers last, with the older reading
      expect(screen.queryByText(/Tripwire hit/)).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  test("a late reading from before a change of user is dropped, and the screen is cleared on the change", async () => {
    const late = deferred<any>();
    const next = deferred<any>();
    mockApiFetch.mockImplementationOnce(() => late.promise).mockImplementationOnce(() => next.promise);
    const view = await render(<SecurityView />);
    mockUser = { id: "adm2" };
    await view.rerender(<SecurityView />);
    expect(screen.getByText("Loading security findings")).toBeTruthy();
    const other = { ...DATA, events: [{ ...DATA.events[1], id: "e9", status: "open", ip: "192.0.2.9" }], restricted_users: [] };
    await act(async () => next.resolve(other));
    expect(await screen.findByText(/192\.0\.2\.9/)).toBeTruthy();
    await act(async () => late.resolve(DATA)); // the first user's reading arrives last
    expect(screen.queryByText(/Tripwire hit/)).toBeNull();
    expect(screen.getByText(/192\.0\.2\.9/)).toBeTruthy();
  });

  test("an account's data is gone as soon as a different user signs in", async () => {
    const view = await render(<SecurityView />);
    await screen.findByText(/Tripwire hit/);
    mockApiFetch.mockImplementation(() => new Promise(() => {}));
    mockUser = { id: "someone-else" };
    await view.rerender(<SecurityView />);
    expect(screen.queryByText(/Tripwire hit/)).toBeNull();
    expect(screen.getByText("Loading security findings")).toBeTruthy();
  });
});
