/**
 * Cockpit > Notifications (#866): the settings view never shows a secret; the mail server panel sends the right body
 * (port from the security choice, a blank password kept as null, the from field split into name and address); a
 * failed check shows the server's reason and keeps the panel open; a step-up request shows the identity prompt; a
 * channel switch goes through a confirmation with the settings revision; a test send carries one request id; and the
 * delivery log reads one page, filters on the server and opens one row's history. Backend mocked.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import AdminNotificationsScreen from "@/src/features/admin-notifications/AdminNotificationsScreen";
import { errorText, parseFrom } from "@/src/features/admin-notifications/api";
import { toast } from "@/src/components/feedback/toast";

const SETTINGS = () => ({
  revision: 4, dispatch_paused: false, updated_at: "2026-12-14T07:12:00Z",
  channels: { email: { enabled: false, provider: "smtp" }, sms: { enabled: false, provider: "bulksms" } },
  providers: {
    postmark: { channel: "email", source: "cockpit", state: "ok", secret_set: true, installed_at: "2026-12-15T07:00:00Z",
      environment_available: false, health: { state: "unknown" }, from_address: "notifications@tradeapp.example",
      from_name: "TradeApp", reply_to: null, message_stream: "outbound" },
    smtp: { channel: "email", source: "cockpit", state: "ok", secret_set: true, installed_at: "2026-12-14T07:00:00Z",
      checked_at: "2026-12-14T07:12:00Z", environment_available: false, health: { state: "ok", at: "2026-12-14T05:12:00Z" },
      host: "mail.tradeapp.example", port: 587, security: "starttls", username: "notifications@tradeapp.example",
      from_address: "notifications@tradeapp.example", from_name: "TradeApp", reply_to: null, bounce_address: null },
    bulksms: { channel: "sms", source: "none", state: "not_configured", secret_set: false, environment_available: false,
      health: { state: "unknown" } },
  },
});
const ROW = { id: "admin_test:email:1", event: "admin_test", channel: "email", provider: "smtp", destination: "a•••@example.com",
  status: "uncertain", reason: "no_final_reply", attempts: 1, created_at: "2026-12-14T07:40:37Z" };

let mockCheckError: unknown = null; // the answer of the next connection check
let mockPutError: unknown = null;
let mockPutErrorOnce = false;
let mockPatchError: unknown = null; // thrown once by the next PATCH
let mockPutHold: Promise<void> | null = null; // a credentials PUT that waits for the test to release it
let mockSaved: any = null; // what another admin saved meanwhile: the settings view a later GET returns
let mockGetFailures = 0; // settings re-reads (after the first) that fail before one works
let mockGetHold: Promise<void> | null = null; // a settings re-read that waits for the test to release it
let mockPageError: { cursor: string; release: Promise<void> } | null = null;
let mockRows: object[] | null = null;
const mockHeld: Record<string, Promise<void> | undefined> = {};
const mockCalls: { path: string; method: string; body?: any }[] = [];
jest.mock("@/src/api", () => ({
  apiFetch: jest.fn(async (path: string, opts: { method?: string; body?: string } = {}) => {
    const method = opts.method || "GET";
    const body = opts.body ? JSON.parse(opts.body) : undefined;
    mockCalls.push({ path, method, body });
    const p = path.replace("/api/admin/notifications", "");
    if (p === "/settings" && method === "GET") {
      if (mockGetFailures > 0 && mockCalls.filter((c) => c.path.endsWith("/settings") && c.method === "GET").length > 1) {
        mockGetFailures -= 1;
        throw Object.assign(new Error("Network error"), { status: 503, data: { detail: "Try again shortly." } });
      }
      if (mockGetHold) {
        const hold = mockGetHold;
        mockGetHold = null;
        await hold;
      }
      return mockSaved || SETTINGS();
    }
    if (p === "/settings" && method === "PATCH" && mockPatchError) {
      const e = mockPatchError;
      mockPatchError = null;
      throw e;
    }
    if (p === "/settings" && method === "PATCH") return { ...SETTINGS(), revision: 5, channels: { email: { enabled: true }, sms: { enabled: false } } };
    if (p === "/providers/smtp/credentials" && method === "PUT") {
      if (mockPutHold) await mockPutHold;
      if (mockPutError) {
        const e = mockPutError;
        if (mockPutErrorOnce) mockPutError = null;
        throw e;
      }
      return { ...SETTINGS(), revision: 5 };
    }
    if (p === "/providers/smtp/check") {
      if (mockCheckError) throw mockCheckError;
      return mockSaved || SETTINGS();
    }
    if (p === "/providers/smtp/test" || p === "/providers/postmark/test") return { delivery_id: "admin_test:email:x" };
    if (p === "/providers/postmark/credentials" && method === "PUT") return { ...SETTINGS(), revision: 5 };
    if (mockPageError && p.includes(`cursor=${mockPageError.cursor}`)) {
      await mockPageError.release;
      throw Object.assign(new Error("Old page failed"), { status: 500, data: { detail: "Old page failed" } });
    }
    if (p.startsWith("/deliveries?") || p === "/deliveries") {
      return { deliveries: mockRows || [ROW], next_cursor: mockPageError && !p.includes("status=") ? mockPageError.cursor : null };
    }
    if (p.startsWith("/deliveries/")) {
      const id = decodeURIComponent(p.slice("/deliveries/".length));
      if (mockHeld[id]) await mockHeld[id];
      const row: any = (mockRows || [ROW]).find((r: any) => r.id === id) || ROW;
      if (row.history) return row;
      if (row.status === "dead") return { ...row, history: [{ at: "2026-12-14T07:40:37Z", status: "dead", reason: row.reason }] };
      if (row.status === "deferred") {
        return { ...row, history: [{ at: "2026-12-14T07:40:37Z", status: "queued" },
          ...(row.attempts ? [{ at: "2026-12-14T07:40:38Z", status: "sending" }] : []),
          { at: "2026-12-14T07:40:39Z", status: "deferred", reason: row.reason }] };
      }
      return { ...row, history: [{ at: "2026-12-14T07:40:37Z", status: "queued" }, { at: "2026-12-14T07:40:38Z", status: "sending" },
        { at: "2026-12-14T07:41:07Z", status: "uncertain", reason: "no_final_reply" }] };
    }
    if (p === "/api/auth/mfa" || path === "/api/auth/mfa") return { totp: true, passkeys: 0 };
    throw Object.assign(new Error(`unexpected ${method} ${path}`), { status: 500 });
  }),
}));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "adm" } }) }));
jest.mock("@/src/features/profile/StepUpPrompt", () => () => null);

const calls = (method: string, part: string) => mockCalls.filter((c) => c.method === method && c.path.includes(part));

beforeEach(() => {
  mockCalls.length = 0;
  mockCheckError = null;
  mockPutError = null;
  mockPutErrorOnce = false;
  mockPatchError = null;
  mockPutHold = null;
  mockSaved = null;
  mockGetFailures = 0;
  mockGetHold = null;
  mockPageError = null;
  mockRows = null;
  for (const k of Object.keys(mockHeld)) delete mockHeld[k];
});

async function open() {
  await render(<AdminNotificationsScreen />);
  await screen.findByTestId("notifications-channel-email");
}

describe("notification helpers", () => {
  test("the from field takes a name and address, or an address alone", () => {
    expect(parseFrom("TradeApp <n@tradeapp.example>")).toEqual({ name: "TradeApp", address: "n@tradeapp.example" });
    expect(parseFrom('"Trade APP" <n@x.example>')).toEqual({ name: "Trade APP", address: "n@x.example" });
    expect(parseFrom("n@x.example")).toEqual({ name: "", address: "n@x.example" });
    expect(parseFrom("TradeApp")).toBeNull();
  });

  test("refusals read as words, never as an object", () => {
    expect(errorText(Object.assign(new Error("[object Object]"), { data: { detail: { code: "auth_failed", detail: "The server refused the sign-in. Check the username and password." } } })))
      .toBe("The server refused the sign-in. Check the username and password.");
    expect(errorText(Object.assign(new Error("x"), { data: { detail: { code: "port_security_invalid", codes: ["port_security_invalid", "from_invalid"], detail: "Some settings are not valid." } } })))
      .toBe("Use 587 with STARTTLS or 465 with TLS. Enter a valid from address.");
    expect(errorText(Object.assign(new Error("x"), { data: { detail: "Someone else changed these settings. Reload and try again." } })))
      .toBe("Someone else changed these settings. Reload and try again.");
  });
});

describe("channels and providers", () => {
  test("shows the installed mail server without any secret, and BulkSMS as not set up", async () => {
    await open();
    expect(screen.getByText("mail.tradeapp.example:587 · STARTTLS")).toBeTruthy();
    expect(screen.getByText("notifications@tradeapp.example · password •••• set")).toBeTruthy();
    expect(screen.getByTestId("notifications-smtp-health")).toBeTruthy();
    expect(screen.getByText("Not set up")).toBeTruthy();
    expect(screen.getByTestId("notifications-bulksms-edit")).toBeTruthy();
    expect(screen.queryByTestId("notifications-bulksms-test")).toBeNull(); // nothing to test until it is set up
  });

  test("the last check has its date, can be run again after a pass, and a failed one replaces the pass (#1499)", async () => {
    await open();
    // Not the time the state began without a date, which looked like today's.
    expect(screen.getByText(/^TLS and sign-in OK · 14 Dec 2026, 07:12 SAST$/)).toBeTruthy();
    const later = SETTINGS();
    (later.providers.smtp as any).health = { ...later.providers.smtp.health, checked_at: "2026-12-20T09:30:00Z" };
    mockSaved = later;
    await fireEvent.press(screen.getByTestId("notifications-smtp-check"));
    await fireEvent.press(await screen.findByTestId("notifications-confirm"));
    expect(await screen.findByText(/^TLS and sign-in OK · 20 Dec 2026, 11:30 SAST$/)).toBeTruthy();
    const failed = SETTINGS();
    (failed.providers.smtp as any).health = { state: "needs_attention", code: "auth_failed", at: "2026-12-21T06:00:00Z", checked_at: "2026-12-21T06:00:00Z" };
    mockSaved = failed;
    mockCheckError = Object.assign(new Error("x"), { status: 422, data: { detail: { code: "auth_failed", detail: "The server refused the sign-in." } } });
    await fireEvent.press(screen.getByTestId("notifications-smtp-check"));
    await fireEvent.press(await screen.findByTestId("notifications-confirm"));
    expect(await screen.findByText(/21 Dec 2026, 08:00 SAST$/)).toBeTruthy();
    expect(screen.queryByText(/^TLS and sign-in OK/)).toBeNull();
  });

  test("email shows both providers, marks the one sending, and switching provider is a confirmed change (#1127)", async () => {
    await open();
    expect(screen.getByTestId("notifications-smtp-in-use")).toBeTruthy();
    expect(screen.queryByTestId("notifications-postmark-in-use")).toBeNull();
    expect(screen.getByText("Server token •••• set")).toBeTruthy(); // never the token itself
    expect(screen.queryByTestId("notifications-smtp-use")).toBeNull(); // already in use
    await fireEvent.press(screen.getByTestId("notifications-postmark-use"));
    await fireEvent.press(await screen.findByTestId("notifications-confirm"));
    await waitFor(() => expect(calls("PATCH", "/settings")).toHaveLength(1));
    expect(calls("PATCH", "/settings")[0].body).toEqual({ revision: 4, email_provider: "postmark" });
  });

  test("saving Postmark sends the token, from, reply-to and stream; a blank token is kept as null", async () => {
    await open();
    await fireEvent.press(screen.getByTestId("notifications-postmark-edit"));
    await screen.findByTestId("notifications-sheet");
    expect(screen.getByTestId("notifications-postmark-token").props.value).toBe("");
    await fireEvent.changeText(screen.getByTestId("notifications-postmark-from"), "Trade Desk <desk@tradeapp.example>");
    await fireEvent.changeText(screen.getByTestId("notifications-postmark-reply-to"), "help@tradeapp.example");
    await fireEvent.press(screen.getByTestId("notifications-sheet-save"));
    await waitFor(() => expect(calls("PUT", "/providers/postmark/credentials")).toHaveLength(1));
    expect(calls("PUT", "/providers/postmark/credentials")[0].body).toEqual({
      revision: 4, server_token: null, from_address: "desk@tradeapp.example", from_name: "Trade Desk",
      reply_to: "help@tradeapp.example", message_stream: "outbound",
    });
    await waitFor(() => expect(screen.queryByTestId("notifications-sheet")).toBeNull());
  });

  test("saving the mail server sends 465 for TLS, keeps a blank password as null and splits the from field", async () => {
    await open();
    await fireEvent.press(screen.getByTestId("notifications-smtp-edit"));
    await screen.findByTestId("notifications-sheet");
    await fireEvent.press(screen.getByTestId("notifications-smtp-465"));
    await fireEvent.changeText(screen.getByTestId("notifications-smtp-from"), "Trade Desk <desk@tradeapp.example>");
    await fireEvent.changeText(screen.getByTestId("notifications-smtp-bounce"), "bounces@tradeapp.example");
    await fireEvent.press(screen.getByTestId("notifications-sheet-save"));
    await waitFor(() => expect(calls("PUT", "/providers/smtp/credentials")).toHaveLength(1));
    expect(calls("PUT", "/providers/smtp/credentials")[0].body).toEqual({
      revision: 4, host: "mail.tradeapp.example", port: 465, security: "tls", username: "notifications@tradeapp.example",
      password: null, from_address: "desk@tradeapp.example", from_name: "Trade Desk", reply_to: null,
      bounce_address: "bounces@tradeapp.example",
    });
    await waitFor(() => expect(screen.queryByTestId("notifications-sheet")).toBeNull());
  });

  test("the mail server's stored reply-to is shown, and emptying it clears it (#1614)", async () => {
    const stored = SETTINGS();
    (stored.providers.smtp as any).reply_to = "old@tradeapp.example";
    mockSaved = stored;
    await open();
    await fireEvent.press(screen.getByTestId("notifications-smtp-edit"));
    expect((await screen.findByTestId("notifications-smtp-reply-to")).props.value).toBe("old@tradeapp.example");
    await fireEvent.changeText(screen.getByTestId("notifications-smtp-reply-to"), " ");
    await fireEvent.press(screen.getByTestId("notifications-sheet-save"));
    await waitFor(() => expect(calls("PUT", "/providers/smtp/credentials")).toHaveLength(1));
    expect(calls("PUT", "/providers/smtp/credentials")[0].body.reply_to).toBeNull();
  });

  test("a failed check shows the reason and keeps the panel open", async () => {
    mockPutError = Object.assign(new Error("[object Object]"), { status: 422,
      data: { detail: { code: "auth_failed", detail: "The server refused the sign-in. Check the username and password." } } });
    await open();
    await fireEvent.press(screen.getByTestId("notifications-smtp-edit"));
    await fireEvent.press(await screen.findByTestId("notifications-sheet-save"));
    expect(await screen.findByText("The server refused the sign-in. Check the username and password.")).toBeTruthy();
    expect(screen.getByTestId("notifications-sheet")).toBeTruthy();
  });

  test("a save refused as stale (409) reads again and shows what is saved now, never re-sending the old draft", async () => {
    const saved = SETTINGS();
    saved.revision = 5;
    saved.providers.smtp.host = "mail2.tradeapp.example";
    mockPutError = Object.assign(new Error("stale"), { status: 409, data: { detail: "Changed meanwhile." } });
    mockPutErrorOnce = true;
    await open();
    await fireEvent.press(screen.getByTestId("notifications-smtp-edit"));
    await fireEvent.changeText(await screen.findByTestId("notifications-smtp-password"), "typed-secret");
    mockSaved = saved; // another admin saves revision 5 before this save lands
    await fireEvent.press(screen.getByTestId("notifications-sheet-save"));
    expect(await screen.findByText(/Another admin changed these settings/)).toBeTruthy();
    expect(calls("GET", "/settings")).toHaveLength(2);
    expect(calls("PUT", "/providers/smtp/credentials")).toHaveLength(1); // nothing re-sent on its own
    expect(screen.getByTestId("notifications-smtp-host").props.value).toBe("mail2.tradeapp.example");
    expect(screen.getByTestId("notifications-smtp-password").props.value).toBe("");
    await fireEvent.press(screen.getByTestId("notifications-sheet-save"));
    await waitFor(() => expect(calls("PUT", "/providers/smtp/credentials")).toHaveLength(2));
    expect(calls("PUT", "/providers/smtp/credentials")[1].body.revision).toBe(5);
  });

  test("after a 409, a failed re-read blocks saving until the current settings load", async () => {
    const saved = SETTINGS();
    saved.revision = 5;
    saved.providers.smtp.host = "mail2.tradeapp.example";
    mockPutError = Object.assign(new Error("stale"), { status: 409, data: { detail: "Changed meanwhile." } });
    mockPutErrorOnce = true;
    mockGetFailures = 1;
    await open();
    await fireEvent.press(screen.getByTestId("notifications-smtp-edit"));
    await fireEvent.changeText(await screen.findByTestId("notifications-smtp-password"), "typed-secret");
    mockSaved = saved;
    await fireEvent.press(screen.getByTestId("notifications-sheet-save"));
    expect(await screen.findByText(/couldn't be read/)).toBeTruthy();
    expect(screen.queryByText(/This shows what is saved now/)).toBeNull();
    expect(screen.queryByTestId("notifications-sheet-save")).toBeNull(); // no save from the stale copy
    expect(screen.getByTestId("notifications-smtp-password").props.value).toBe("");
    await fireEvent.press(screen.getByTestId("notifications-sheet-reload")); // this read works
    expect(await screen.findByText(/This shows what is saved now/)).toBeTruthy();
    expect(screen.getByTestId("notifications-smtp-host").props.value).toBe("mail2.tradeapp.example");
    await fireEvent.press(screen.getByTestId("notifications-sheet-save"));
    await waitFor(() => expect(calls("PUT", "/providers/smtp/credentials")).toHaveLength(2));
    expect(calls("PUT", "/providers/smtp/credentials").map((c) => c.body.revision)).toEqual([4, 5]);
  });

  async function staleThenUnreadable() {
    const saved = SETTINGS();
    saved.revision = 5;
    saved.providers.smtp.host = "mail2.tradeapp.example";
    mockPutError = Object.assign(new Error("stale"), { status: 409, data: { detail: "Changed meanwhile." } });
    mockPutErrorOnce = true;
    mockGetFailures = 1;
    await open();
    await fireEvent.press(screen.getByTestId("notifications-smtp-edit"));
    mockSaved = saved;
    await fireEvent.press(await screen.findByTestId("notifications-sheet-save"));
    await screen.findByText(/couldn't be read/);
  }

  test("closing and reopening after a failed re-read still blocks a save from the old copy", async () => {
    await staleThenUnreadable();
    await fireEvent.press(screen.getByTestId("notifications-sheet-cancel"));
    await fireEvent.press(screen.getByTestId("notifications-smtp-edit"));
    expect(await screen.findByText(/couldn't be read/)).toBeTruthy();
    expect(screen.queryByTestId("notifications-sheet-save")).toBeNull();
    expect(screen.getByTestId("notifications-sheet-reload")).toBeTruthy();
    expect(calls("PUT", "/providers/smtp/credentials")).toHaveLength(1);
  });

  test("a refresh asked for by one panel never resets another panel opened meanwhile", async () => {
    await staleThenUnreadable();
    let release: () => void = () => undefined;
    mockGetHold = new Promise<void>((r) => { release = r; });
    await fireEvent.press(screen.getByTestId("notifications-sheet-reload")); // held
    await fireEvent.press(screen.getByTestId("notifications-sheet-cancel"));
    await fireEvent.press(screen.getByTestId("notifications-bulksms-edit"));
    // While the copy is out of date the new panel can't be edited or saved.
    expect(await screen.findByTestId("notifications-sheet-reload")).toBeTruthy();
    expect(screen.getByTestId("notifications-bulksms-token-id").props.editable).toBe(false);
    await act(async () => { release(); await new Promise((r) => setTimeout(r, 0)); });
    // The read worked: BulkSMS is rebuilt from the settings just read, without the other panel's note.
    expect(await screen.findByTestId("notifications-sheet-save")).toBeTruthy();
    expect(screen.queryByText(/This shows what is saved now/)).toBeNull();
    await fireEvent.changeText(screen.getByTestId("notifications-bulksms-token-id"), "TOKEN-NEW");
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(screen.getByTestId("notifications-bulksms-token-id").props.value).toBe("TOKEN-NEW");
  });

  test("a confirmed change refused as stale blocks every write until the current settings load", async () => {
    mockPatchError = Object.assign(new Error("stale"), { status: 409, data: { detail: "Changed meanwhile." } });
    mockGetFailures = 2; // the re-read after the 409 fails, and so does the first reload from the banner
    const failed = jest.spyOn(toast, "error").mockImplementation(() => undefined as never);
    await open();
    await fireEvent.press(screen.getByTestId("notifications-email-switch"));
    await fireEvent.press(await screen.findByTestId("notifications-confirm"));
    expect(await screen.findByTestId("notifications-outdated-banner")).toBeTruthy(); // the re-read failed
    // A second confirmed change sends nothing and says to load the current settings.
    await fireEvent.press(screen.getByTestId("notifications-confirm"));
    await waitFor(() => expect(screen.getByTestId("notifications-confirm-error").props.children).toMatch(/Load the current settings/));
    expect(calls("PATCH", "/settings")).toHaveLength(1);
    // The mail server panel can't save or remove from the old copy either.
    await fireEvent.press(screen.getByText("Cancel"));
    await fireEvent.press(screen.getByTestId("notifications-smtp-edit"));
    expect(await screen.findByTestId("notifications-sheet-reload")).toBeTruthy();
    expect(screen.getByTestId("notifications-sheet-remove").props.accessibilityState?.disabled
      ?? screen.getByTestId("notifications-sheet-remove").props.disabled).toBe(true);
    await fireEvent.press(screen.getByTestId("notifications-sheet-cancel"));
    // Loading the current settings clears it, and the next change names the new revision.
    await fireEvent.press(screen.getByTestId("notifications-outdated-reload")); // fails: says so, and the banner stays
    await waitFor(() => expect(failed).toHaveBeenCalledWith("Couldn't load the current settings. Try again."));
    expect(screen.getByTestId("notifications-outdated-banner")).toBeTruthy();
    failed.mockRestore();
    await fireEvent.press(screen.getByTestId("notifications-outdated-reload"));
    await waitFor(() => expect(screen.queryByTestId("notifications-outdated-banner")).toBeNull());
    await fireEvent.press(screen.getByTestId("notifications-email-switch"));
    await fireEvent.press(await screen.findByTestId("notifications-confirm"));
    await waitFor(() => expect(calls("PATCH", "/settings")).toHaveLength(2));
  });

  async function saveHeld(answer: "ok" | "stale") {
    let release: () => void = () => undefined;
    mockPutHold = new Promise<void>((r) => { release = r; });
    if (answer === "stale") {
      mockPutError = Object.assign(new Error("stale"), { status: 409, data: { detail: "Changed meanwhile." } });
      mockPutErrorOnce = true;
    }
    await open();
    await fireEvent.press(screen.getByTestId("notifications-smtp-edit"));
    const pressed = fireEvent.press(await screen.findByTestId("notifications-sheet-save")); // held: not awaited
    await new Promise((r) => setTimeout(r, 0));
    // While the save is on its way the panel stays: Cancel, the backdrop and a close request do nothing.
    await fireEvent.press(screen.getByTestId("notifications-sheet-cancel"));
    await fireEvent.press(screen.getByLabelText("Close"));
    expect(screen.getByTestId("notifications-smtp-host")).toBeTruthy();
    expect(screen.queryByTestId("notifications-bulksms-token-id")).toBeNull();
    release();
    await pressed;
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  }

  test("a save on its way can't be cancelled, so its success closes only its own panel", async () => {
    await saveHeld("ok");
    await waitFor(() => expect(screen.queryByTestId("notifications-smtp-host")).toBeNull());
    await fireEvent.press(screen.getByTestId("notifications-bulksms-edit"));
    await fireEvent.changeText(await screen.findByTestId("notifications-bulksms-token-id"), "TOKEN-NEW");
    expect(screen.getByTestId("notifications-bulksms-token-id").props.value).toBe("TOKEN-NEW");
  });

  test("a save on its way can't be cancelled; once refused as stale the panel can close and another opens clean", async () => {
    await saveHeld("stale");
    expect(await screen.findByText(/This shows what is saved now/)).toBeTruthy();
    await fireEvent.press(screen.getByTestId("notifications-sheet-cancel"));
    await fireEvent.press(screen.getByTestId("notifications-bulksms-edit"));
    await fireEvent.changeText(await screen.findByTestId("notifications-bulksms-token-id"), "TOKEN-NEW");
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(screen.getByTestId("notifications-bulksms-token-id").props.value).toBe("TOKEN-NEW");
    expect(calls("PUT", "/providers/smtp/credentials")).toHaveLength(1);
  });

  test("a step-up request shows the identity prompt instead of an error", async () => {
    mockPutError = Object.assign(new Error("Confirm"), { status: 403, data: { step_up: "mfa", detail: "Confirm with your passkey or authenticator code" } });
    await open();
    await fireEvent.press(screen.getByTestId("notifications-smtp-edit"));
    await fireEvent.press(await screen.findByTestId("notifications-sheet-save"));
    expect(await screen.findByTestId("notifications-sheet-step-up")).toBeTruthy();
    expect(screen.queryByTestId("notifications-sheet-error")).toBeNull();
  });

  test("switching email on is confirmed and names the revision it was made from", async () => {
    await open();
    await fireEvent.press(screen.getByTestId("notifications-email-switch"));
    await fireEvent.press(await screen.findByTestId("notifications-confirm"));
    await waitFor(() => expect(calls("PATCH", "/settings")).toHaveLength(1));
    expect(calls("PATCH", "/settings")[0].body).toEqual({ revision: 4, channels: { email: true } });
    expect(await screen.findByText("On")).toBeTruthy();
  });

  test("SMS can't be switched on before it is set up", async () => {
    await open();
    await fireEvent.press(screen.getByTestId("notifications-sms-switch"));
    expect(screen.queryByTestId("notifications-confirm")).toBeNull();
  });

  test("a test email carries one request id", async () => {
    await open();
    await fireEvent.press(screen.getByTestId("notifications-smtp-test"));
    await fireEvent.press(await screen.findByTestId("notifications-confirm"));
    await waitFor(() => expect(calls("POST", "/providers/smtp/test")).toHaveLength(1));
    expect(calls("POST", "/providers/smtp/test")[0].body.request_id).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe("delivery log", () => {
  test("reads one page, filters on the server and opens one row's history", async () => {
    await open();
    await fireEvent.press(screen.getByTestId("notifications-tab-log"));
    expect(await screen.findByTestId(`notifications-row-${ROW.id}`)).toBeTruthy();
    expect(calls("GET", "/deliveries")).toHaveLength(1);
    expect(calls("GET", "/deliveries/")).toHaveLength(0); // no record is read until a row is opened
    await fireEvent.press(screen.getByTestId("notifications-filter-uncertain"));
    await waitFor(() => expect(calls("GET", "/deliveries?status=uncertain")).toHaveLength(1));
    await fireEvent.press(await screen.findByTestId(`notifications-row-${ROW.id}`));
    expect(await screen.findByTestId("notifications-detail-uncertain")).toBeTruthy();
    expect(screen.getByText("Outcome unknown: no reply after the message was handed over")).toBeTruthy();
  });

  test("an old Load more that fails after the filter changed shows no error, and Load more waits for the new page", async () => {
    let release: () => void = () => undefined;
    mockPageError = { cursor: "c1", release: new Promise<void>((r) => { release = r; }) };
    await open();
    await fireEvent.press(screen.getByTestId("notifications-tab-log"));
    await fireEvent.press(await screen.findByTestId("notifications-log-more")); // old filters, cursor c1: held
    await fireEvent.press(screen.getByTestId("notifications-filter-dead"));
    await waitFor(() => expect(calls("GET", "/deliveries?status=dead")).toHaveLength(1));
    await screen.findByTestId(`notifications-row-${ROW.id}`); // the new first page is in
    await act(async () => { release(); await new Promise((r) => setTimeout(r, 0)); }); // the old page fails last
    expect(screen.queryByText("Old page failed")).toBeNull();
    expect(screen.queryByTestId("notifications-log-more")).toBeNull(); // the new page has no cursor
  });

  test("a slow answer for an earlier row never replaces the row opened last", async () => {
    const dead = { ...ROW, id: "admin_test:email:2", status: "dead", reason: "rejected" };
    mockRows = [ROW, dead];
    let releaseA: () => void = () => undefined;
    let releaseB: () => void = () => undefined;
    mockHeld[ROW.id] = new Promise<void>((r) => { releaseA = r; });
    mockHeld[dead.id] = new Promise<void>((r) => { releaseB = r; });
    await open();
    await fireEvent.press(screen.getByTestId("notifications-tab-log"));
    await fireEvent.press(await screen.findByTestId(`notifications-row-${ROW.id}`)); // A
    await fireEvent.press(screen.getByTestId(`notifications-row-${dead.id}`)); // then B, the one wanted
    await act(async () => { releaseA(); await new Promise((r) => setTimeout(r, 0)); }); // A's answer lands first
    expect(screen.queryByTestId("notifications-detail-uncertain")).toBeNull();
    await act(async () => { releaseB(); await new Promise((r) => setTimeout(r, 0)); });
    expect(await screen.findByTestId("notifications-detail-dead")).toBeTruthy();
    expect(screen.queryByTestId("notifications-detail-uncertain")).toBeNull();
  });

  test("a send that failed on the provider's settings says Failed; one held by a pause says Waiting (#1281)", async () => {
    const tried = { ...ROW, id: "admin_test:email:3", status: "deferred", reason: "sender_refused", attempts: 1 };
    // queued, sending, queued again, then paused: tried once before, but it waits for the pause now (#1277 review)
    const paused = { ...ROW, id: "admin_test:email:4", status: "deferred", reason: "paused", attempts: 1, history: [
      { at: "2026-12-14T07:40:37Z", status: "queued" }, { at: "2026-12-14T07:40:38Z", status: "sending" },
      { at: "2026-12-14T07:40:39Z", status: "queued" }, { at: "2026-12-14T07:40:40Z", status: "deferred", reason: "paused" }] };
    mockRows = [tried, paused];
    await open();
    await fireEvent.press(screen.getByTestId("notifications-tab-log"));
    await fireEvent.press(await screen.findByTestId(`notifications-row-${tried.id}`));
    expect(await screen.findByText("Failed: the server refused the from address")).toBeTruthy();
    expect(screen.getByTestId("notifications-detail-failed-try")).toBeTruthy();
    expect(screen.queryByText("Waiting: the server refused the from address")).toBeNull();
    await fireEvent.press(screen.getByTestId(`notifications-row-${paused.id}`));
    expect(await screen.findByText("Waiting: sending is paused")).toBeTruthy();
    expect(screen.queryByTestId("notifications-detail-failed-try")).toBeNull();
  });
});
