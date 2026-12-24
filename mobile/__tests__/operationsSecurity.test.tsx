/**
 * Operations console → Security: findings from threat detection are listed with who, what and the action taken.
 * Every action on a user, an address or a finding is confirmed for that target with a reason, shows whether it
 * happened, and is off while the reading may be out of date. There is no password step-up: when the server wants a
 * passkey or authenticator code, the console takes it in place and sends the action once more. Older findings load
 * a page at a time. Late or stale readings never replace newer ones, and a change of signed-in user clears the screen.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";

const mockApiFetch = jest.fn<(path: string, options?: any) => Promise<any>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string, options?: any) => mockApiFetch(path, options) }));
let mockUser = { id: "adm" };
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser }) }));
let mockFresh = false; // has this session just used its passkey or code?
jest.mock("@/src/features/profile/StepUpPrompt", () => {
  const { Pressable } = require("react-native");
  return function MockStepUpPrompt({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
    return <>
      <Pressable testID="check-done" onPress={() => { mockFresh = true; require("@/src/context/authGeneration").bumpAuthGeneration(); onDone(); }} />
      <Pressable testID="check-cancel" onPress={onCancel} />
    </>;
  };
});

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

async function closeE1() {
  await fireEvent.press(screen.getByTestId("sec-close-e1"));
  await fireEvent.changeText(screen.getByLabelText("Reason, for the audit record"), "Looked at");
  await fireEvent.press(screen.getByTestId("sec-confirm"));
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

  describe("when the server wants a passkey or authenticator code first", () => {
    beforeEach(() => {
      mockFresh = false;
      mockApiFetch.mockImplementation(async (path: string) => {
        if (isOverview(path)) return DATA;
        if (path === "/api/auth/mfa") return { totp: true, passkeys: 0, recent: mockFresh };
        if (!mockFresh) throw httpError(403, "Confirm with your passkey or authenticator code", { step_up: "mfa" });
        return { ok: true };
      });
    });

    test("it is taken in place, then the action goes out once more under the session it made", async () => {
      const { authGeneration } = require("@/src/context/authGeneration");
      const before = authGeneration();
      await openDialog("sec-address-198.51.100.66");
      expect(screen.getByText("Release address 198.51.100.66?")).toBeTruthy();
      await fireEvent.changeText(screen.getByLabelText("Reason, for the audit record"), "False alarm");
      await fireEvent.press(screen.getByTestId("sec-confirm"));
      await fireEvent.press(await screen.findByTestId("check-done"));
      expect(await screen.findByText("Done: Release address 198.51.100.66.")).toBeTruthy();
      expect(posts().map(([path, o]) => [path, JSON.parse(o.body), o.generation])).toEqual([
        ["/api/operations/security/addresses/198.51.100.66/release", { reason: "False alarm" }, before],
        ["/api/operations/security/addresses/198.51.100.66/release", { reason: "False alarm" }, before + 1],
      ]);
      expect(screen.queryByText("Release address 198.51.100.66?")).toBeNull();
      expect(screen.queryByText(/password/i)).toBeNull(); // no password step-up
    });

    test("cancelling it sends nothing more", async () => {
      await openDialog("sec-lock-e1");
      await fireEvent.changeText(screen.getByLabelText("Reason, for the audit record"), "Suspicious");
      await fireEvent.press(screen.getByTestId("sec-confirm"));
      await fireEvent.press(await screen.findByTestId("check-cancel"));
      expect(posts()).toHaveLength(1); // the refused one
      expect(screen.queryByText(/^Done:/)).toBeNull();
    });

    test("blocking an address asks too, and keeps what was typed when it is cancelled", async () => {
      await openDialog("sec-block-open");
      await fireEvent.changeText(screen.getByTestId("sec-block-ip"), "203.0.113.10");
      await fireEvent.changeText(screen.getByTestId("sec-block-reason"), "Tripwire hits every few minutes");
      await fireEvent.press(screen.getByTestId("sec-block-go-0"));
      await fireEvent.press(await screen.findByTestId("check-cancel"));
      await waitFor(() => expect(screen.queryByTestId("check-cancel")).toBeNull());
      expect(posts()).toHaveLength(1);
      expect(screen.getByTestId("sec-block-reason").props.value).toBe("Tripwire hits every few minutes");
      await fireEvent.press(screen.getByTestId("sec-block-go-0"));
      await fireEvent.press(await screen.findByTestId("check-done"));
      await waitFor(() => expect(screen.queryByTestId("sec-block-reason")).toBeNull()); // done, so the form closed
      expect(posts()).toHaveLength(3);
      expect(posts()[2][0]).toBe("/api/operations/security/addresses/203.0.113.10/block");
      expect(JSON.parse(posts()[2][1].body)).toEqual({ reason: "Tripwire hits every few minutes", hours: 1 });
    });
  });

  test("another admin's account needs a second operator's approval, so nothing is sent from here", async () => {
    await openDialog("sec-lock-e3");
    expect(screen.getByText("Lock admin account ops@tradeapp.example?")).toBeTruthy();
    expect(screen.getByText(/needs a second security operator's approval/)).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText("Reason, for the audit record"), "Suspicious");
    expect(screen.getByTestId("sec-confirm")).toBeDisabled();
    await fireEvent.press(screen.getByTestId("sec-confirm"));
    expect(posts()).toHaveLength(0);
  });

  test("a refused action says it was not done, with the server's reason", async () => {
    mockApiFetch.mockImplementation(async (path: string) => {
      if (isOverview(path)) return DATA;
      throw httpError(403, "Security operator permission is needed for this.");
    });
    await openDialog("sec-lock-e1");
    await fireEvent.changeText(screen.getByLabelText("Reason, for the audit record"), "Suspicious");
    await fireEvent.press(screen.getByTestId("sec-confirm"));
    expect(await screen.findByText("Not done: Lock bot@dealer.example. Security operator permission is needed for this.")).toBeTruthy();
  });

  test("closing a finding is confirmed with a reason, like every other action", async () => {
    await openDialog("sec-close-e1");
    expect(screen.getByText("Close finding Tripwire hit?")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("sec-confirm"));
    expect(posts()).toHaveLength(0);
    await fireEvent.changeText(screen.getByLabelText("Reason, for the audit record"), "Pen test, agreed");
    await fireEvent.press(screen.getByTestId("sec-confirm"));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0][0]).toBe("/api/operations/security/events/e1/close");
    expect(JSON.parse(posts()[0][1].body)).toEqual({ reason: "Pen test, agreed" });
    expect(await screen.findByText("Done: Close finding Tripwire hit.")).toBeTruthy();
  });

  test("older findings load a page at a time with the server's cursor", async () => {
    const page2 = { ...DATA, events: [{ ...DATA.events[0], id: "e4", ip: "192.0.2.44", action: "older one" }], next_cursor: null };
    mockApiFetch.mockImplementation(async (path: string) =>
      path.includes("cursor=") ? page2 : isOverview(path) ? { ...DATA, summary: { ...DATA.summary, events: 4 }, next_cursor: "2026-12-01T06:00:00+00:00|e3" } : { ok: true },
    );
    await render(<SecurityView />);
    await screen.findByText(/Tripwire hit/);
    expect(screen.getByText("Showing the latest 3 of 4.")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("sec-load-more"));
    expect(await screen.findByText(/192\.0\.2\.44/)).toBeTruthy();
    const more = mockApiFetch.mock.calls.find(([p]) => p.includes("cursor="))!;
    expect(more[0]).toContain(`cursor=${encodeURIComponent("2026-12-01T06:00:00+00:00|e3")}`);
    expect(screen.queryByText(/Showing the latest/)).toBeNull();
    expect(screen.queryByTestId("sec-load-more")).toBeNull(); // no more pages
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
    await waitFor(() => expect(mockApiFetch.mock.calls.filter(([p]) => isOverview(p)).length).toBe(2)); // reconciled
  });

  test("when the findings can't be loaded it says unavailable, not zero, and actions are off", async () => {
    await render(<SecurityView />);
    await screen.findByText(/Tripwire hit/);
    mockApiFetch.mockImplementation(async (path: string) => {
      if (isOverview(path)) throw new Error("Network request failed");
      return { ok: true };
    });
    await closeE1(); // succeeds, then the refresh fails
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
      await closeE1(); // done, so the view refreshes
      expect(await screen.findByText(/192\.0\.2\.9/)).toBeTruthy();
      await act(async () => slow.resolve(DATA)); // the hung poll answers last, with the older reading
      expect(screen.queryByText(/Tripwire hit · critical/)).toBeNull();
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
