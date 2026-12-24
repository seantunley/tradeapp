/**
 * Cockpit > AI: the ChatGPT sign-in states (not connected, waiting for approval, another admin's sign-in,
 * connected, expired, switched off), every change behind the confirmation dialog (with the passkey/code step-up
 * on a 428), the model picker with the settings revision, cancel and retry-revoke, the Anthropic API key and
 * Claude's model picker, and the error states. The backend is mocked.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";

type Status = Record<string, any>;

const base = (): Status => ({
  provider: "openai_api",
  model: "gpt-5.2",
  models: { openai_api: "gpt-5.2", chatgpt: "gpt-6-sol", anthropic_api: "claude-opus-5-5" },
  revision: 3,
  openai_api: { configured: true },
  anthropic_api: { configured: false, source: null, unreadable: false },
  chatgpt: { state: "disconnected", login: null, revoke_pending: 0 },
  config: { can_store_tokens: true, subscription_enabled: true },
});

const MODELS: Record<string, { id: string; label: string; default: boolean }[]> = {
  openai_api: [{ id: "gpt-5.2", label: "GPT-5.2 (current default)", default: true }],
  chatgpt: [
    { id: "gpt-6-sol", label: "GPT-6 Sol", default: true },
    { id: "gpt-5.6-terra", label: "GPT-5.6 Terra", default: false },
  ],
  anthropic_api: [
    { id: "claude-opus-5-5", label: "Claude Opus 5.5 (most capable)", default: true },
    { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5 (faster, lower cost)", default: false },
    { id: "claude-haiku-5-5", label: "Claude Haiku 5.5 (fastest, lowest cost)", default: false },
  ],
};
const KEY = "sk-ant-api03-" + "A".repeat(40) + "wxyz";
const LOADED = { configured: true, source: "cockpit", unreadable: false, last4: "wxyz",
  set_at: "2026-12-03T08:00:00Z", set_by: "admin@example.com" };

const MY_LOGIN = { mine: true, user_code: "ABCD-1234", verification_url: "https://auth.openai.com/codex/device",
  expires_at: "2099-12-01T10:15:00Z", started_at: "2026-12-01T10:00:00Z", started_by: "admin@example.com" };

let mockStatus: Status = base();
let mockFail: { message: string; status?: number } | null = null;
let mockStepUpNeeded = false;  // the next change answers 428 once
const mockCalls: { path: string; method: string; body?: any }[] = [];

function mockError(message: string, status?: number) {
  const e = new Error(message) as Error & { status?: number };
  e.status = status;
  return e;
}

jest.mock("@/src/api", () => ({
  apiFetch: jest.fn(async (path: string, opts: { method?: string; body?: string } = {}) => {
    const method = opts.method || "GET";
    const body = opts.body ? JSON.parse(opts.body) : undefined;
    mockCalls.push({ path, method, body });
    if (mockFail) throw mockError(mockFail.message, mockFail.status);
    if (path === "/api/auth/mfa") return { totp: true, passkeys: 0 };
    if (method !== "GET" && !path.endsWith("/complete") && mockStepUpNeeded) {
      mockStepUpNeeded = false;
      throw mockError("Confirm with your passkey or authenticator code first, then try again.", 428);
    }
    if (body?.deny) throw mockError("Security operator permission is needed to change the AI.", 403);
    if (path === "/api/admin/ai") return mockStatus;
    if (path.startsWith("/api/admin/ai/models")) return { models: MODELS[path.split("=")[1]] };
    if (path.endsWith("/chatgpt/start")) {
      mockStatus = { ...mockStatus, chatgpt: { ...mockStatus.chatgpt, login: MY_LOGIN } };
      return { user_code: "ABCD-1234", verification_url: "https://auth.openai.com/codex/device", interval_ms: 1000 };
    }
    if (path.endsWith("/chatgpt/complete")) return { state: "pending", retry_after_ms: 3000, status: mockStatus };
    if (path.endsWith("/chatgpt/cancel")) {
      mockStatus = { ...mockStatus, chatgpt: { ...mockStatus.chatgpt, login: null } };
      return { cancelled: true, status: mockStatus };
    }
    if (path.endsWith("/chatgpt/disconnect")) return { revoked: true, revoke_pending: 0, status: base() };
    if (path.endsWith("/chatgpt/retry-revoke")) {
      mockStatus = { ...mockStatus, chatgpt: { ...mockStatus.chatgpt, revoke_pending: 0 } };
      return { revoke_pending: 0, status: mockStatus };
    }
    if (path.endsWith("/anthropic/key")) {
      mockStatus = { ...mockStatus, anthropic_api: LOADED };
      return mockStatus;
    }
    if (path.endsWith("/anthropic/remove")) {
      mockStatus = { ...mockStatus, provider: "openai_api", anthropic_api: base().anthropic_api };
      return mockStatus;
    }
    if (path.endsWith("/settings")) {
      if (body.revision !== mockStatus.revision) throw mockError("Someone else changed the AI settings meanwhile.", 409);
      mockStatus = { ...mockStatus, provider: body.provider, model: body.model, revision: mockStatus.revision + 1,
        models: { ...mockStatus.models, [body.provider]: body.model } };
      return mockStatus;
    }
    return {};
  }),
}));

jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "adm" } }) }));
jest.mock("@/src/features/profile/StepUpPrompt", () => {
  const { Pressable, Text } = require("react-native");
  function MockStepUpPrompt({ onDone }: { onDone: () => void }) {
    // Like the real prompt: storing the renewed session moves the session on by one, then the change is retried.
    const renewed = () => { require("@/src/context/authGeneration").bumpAuthGeneration(); onDone(); };
    return <Pressable testID="mock-step-up-done" onPress={renewed}><Text>Enter your code</Text></Pressable>;
  }
  return MockStepUpPrompt;
});

const connected = (): Status => ({
  ...base(),
  chatgpt: { state: "connected", email: "owner@example.com", plan: "pro", account: "…456789", revoke_pending: 0,
    connected_at: "2026-12-01T08:00:00Z", expires_at: "2026-12-01T09:00:00Z", login: null },
});

async function open() {
  const Screen = require("@/src/features/admin-ai/AdminAiScreen").default;
  await render(<Screen />);
  await screen.findByTestId("ai-chatgpt-state");
}

async function confirmIt() {
  await screen.findByTestId("ai-confirm-dialog");
  await fireEvent.press(screen.getByTestId("ai-confirm"));
}

describe("cockpit AI page", () => {
  beforeEach(() => {
    mockStatus = base();
    mockFail = null;
    mockStepUpNeeded = false;
    mockCalls.length = 0;
    jest.spyOn(require("react-native").Linking, "openURL").mockResolvedValue(true as never);
  });

  test("not connected: offers the sign-in, ChatGPT can't be chosen yet", async () => {
    await open();
    expect(screen.getByText("Not connected")).toBeTruthy();
    expect(screen.getByTestId("ai-chatgpt-signin")).toBeTruthy();
    expect(screen.queryByTestId("ai-chatgpt-disconnect")).toBeNull();
    expect(screen.getByTestId("ai-provider-chatgpt").props.accessibilityState).toMatchObject({ disabled: true });
    expect(screen.getByText("OpenAI API key · gpt-5.2")).toBeTruthy();
  });

  test("sign in is confirmed, then shows the code and opens the page", async () => {
    await open();
    await fireEvent.press(screen.getByTestId("ai-chatgpt-signin"));
    expect(screen.getByText(/Every user's AI requests on this development server/)).toBeTruthy();
    await confirmIt();
    expect(await screen.findByTestId("ai-chatgpt-code")).toBeTruthy();
    expect(screen.getByText("ABCD-1234")).toBeTruthy();
    expect(screen.getByText("Waiting for approval")).toBeTruthy();
    expect(require("react-native").Linking.openURL).toHaveBeenCalledWith("https://auth.openai.com/codex/device");
  });

  test("an old second factor asks for a passkey or code, then the change goes through", async () => {
    mockStepUpNeeded = true;
    await open();
    await fireEvent.press(screen.getByTestId("ai-chatgpt-signin"));
    await confirmIt();
    expect(await screen.findByTestId("ai-step-up")).toBeTruthy();       // 428: the step-up, not an error
    expect(screen.queryByTestId("ai-error")).toBeNull();
    await fireEvent.press(screen.getByTestId("mock-step-up-done"));      // code entered, session renewed
    expect(await screen.findByTestId("ai-chatgpt-code")).toBeTruthy();  // and the change was retried
    expect(mockCalls.filter((c) => c.path.endsWith("/chatgpt/start")).length).toBe(2);
  });

  test("a sign-in this session started can be cancelled", async () => {
    mockStatus = { ...base(), chatgpt: { ...base().chatgpt, login: MY_LOGIN } };
    await open();
    await fireEvent.press(screen.getByTestId("ai-chatgpt-cancel"));
    await confirmIt();
    await waitFor(() => expect(screen.getByText("Sign-in cancelled.")).toBeTruthy());
    expect(screen.queryByTestId("ai-chatgpt-code")).toBeNull();
  });

  test("another admin's sign-in shows who and until when, never its code", async () => {
    mockStatus = { ...base(), chatgpt: { ...base().chatgpt, login: { mine: false, started_by: "other@example.com",
      started_at: "2026-12-01T10:00:00Z", expires_at: "2099-12-01T10:15:00Z" } } };
    await open();
    expect(screen.getByTestId("ai-chatgpt-pending-other")).toBeTruthy();
    expect(screen.getByText(/other@example.com started a ChatGPT sign-in/)).toBeTruthy();
    expect(screen.queryByTestId("ai-chatgpt-code")).toBeNull();
    expect(mockCalls.some((c) => c.path.endsWith("/chatgpt/complete"))).toBe(false); // not polled: not ours
  });

  test("connected: shows the account and disconnects after the password", async () => {
    mockStatus = connected();
    await open();
    expect(screen.getByText("Connected")).toBeTruthy();
    expect(screen.getAllByText(/owner@example.com/).length).toBeGreaterThan(0);
    expect(screen.getByText("pro")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("ai-chatgpt-disconnect"));
    await confirmIt();
    await waitFor(() => expect(screen.getByText("ChatGPT disconnected and its sign-in revoked.")).toBeTruthy());
    expect(screen.getByText("Not connected")).toBeTruthy();
  });

  test("old sign-ins OpenAI hasn't confirmed revoked are shown and can be retried", async () => {
    mockStatus = { ...connected(), chatgpt: { ...connected().chatgpt, revoke_pending: 1 } };
    await open();
    expect(screen.getByTestId("ai-revoke-pending")).toBeTruthy();
    await fireEvent.press(screen.getByText("Retry revoke"));
    await confirmIt();
    await waitFor(() => expect(screen.getByText("Old sign-ins revoked at OpenAI.")).toBeTruthy());
    expect(screen.queryByTestId("ai-revoke-pending")).toBeNull();
  });

  test("an expired sign-in is shown as such, with a way to sign in again", async () => {
    mockStatus = { ...base(), chatgpt: { ...base().chatgpt, state: "expired", expired_at: "2026-12-01T09:00:00Z" } };
    await open();
    expect(screen.getByText("Sign-in expired")).toBeTruthy();
    expect(screen.getByText(/AI unavailable/)).toBeTruthy();
    expect(screen.getByTestId("ai-chatgpt-signin")).toBeTruthy();
  });

  test("model picker: saves with the revision, after the password; a stale revision reloads", async () => {
    mockStatus = connected();
    await open();
    expect(screen.getByTestId("ai-save").props.accessibilityState).toMatchObject({ disabled: true }); // nothing changed
    await fireEvent.press(screen.getByTestId("ai-provider-chatgpt"));
    await fireEvent.press(await screen.findByTestId("ai-model-gpt-5.6-terra"));
    await fireEvent.press(screen.getByTestId("ai-save"));
    await confirmIt();
    await waitFor(() => expect(screen.getByText("ChatGPT subscription (every user's requests, testing) · gpt-5.6-terra")).toBeTruthy());
    expect(screen.queryByText(/your own requests/)).toBeNull(); // every user's run on that admin's plan (#1499)
    expect(mockCalls.find((c) => c.method === "PUT")!.body).toEqual(
      { provider: "chatgpt", model: "gpt-5.6-terra", revision: 3 });

    mockStatus = { ...mockStatus, revision: 9 }; // another admin saved meanwhile
    await fireEvent.press(screen.getByTestId("ai-model-gpt-6-sol"));
    await fireEvent.press(screen.getByTestId("ai-save"));
    await confirmIt();
    expect(await screen.findByTestId("ai-confirm-error")).toBeTruthy();
    await waitFor(() => expect(mockCalls.filter((c) => c.path === "/api/admin/ai").length).toBeGreaterThan(1)); // reloaded
  });

  test("switched off on this server: says why and offers no sign-in", async () => {
    mockStatus = { ...base(), config: { can_store_tokens: true, subscription_enabled: false } };
    await open();
    expect(screen.getByText(/subscription mode is off on this server/)).toBeTruthy();
    expect(screen.queryByTestId("ai-chatgpt-signin")).toBeNull();
  });

  test("no encryption key: says so and offers no sign-in", async () => {
    mockStatus = { ...base(), config: { can_store_tokens: false, subscription_enabled: true } };
    await open();
    expect(screen.getAllByText(/AI_TOKEN_ENCRYPTION_KEY/).length).toBe(2); // the ChatGPT and Anthropic cards
    expect(screen.queryByTestId("ai-chatgpt-signin")).toBeNull();
    expect(screen.queryByTestId("ai-anthropic-input")).toBeNull();
  });

  test("Claude: can't be chosen without a key; loading one is confirmed, then the field clears", async () => {
    await open();
    expect(screen.getByText("No key")).toBeTruthy();
    expect(screen.getByTestId("ai-provider-anthropic_api").props.accessibilityState).toMatchObject({ disabled: true });
    expect(screen.getByTestId("ai-anthropic-load").props.accessibilityState).toMatchObject({ disabled: true });
    await fireEvent.changeText(screen.getByTestId("ai-anthropic-input"), `  ${KEY} `);
    await fireEvent.press(screen.getByTestId("ai-anthropic-load"));
    await confirmIt();
    await waitFor(() => expect(screen.getByText(/Anthropic API key loaded/)).toBeTruthy());
    expect(mockCalls.find((c) => c.path.endsWith("/anthropic/key"))!.body).toEqual({ key: KEY });
    expect(screen.getByText("ending wxyz")).toBeTruthy();
    expect(screen.queryByText(KEY)).toBeNull();
    expect(screen.getByTestId("ai-anthropic-input").props.value).toBe("");
    expect(screen.getByTestId("ai-provider-anthropic_api").props.accessibilityState).toMatchObject({ disabled: false });
  });

  test("Claude: the model picker lists Claude models and saves the choice", async () => {
    mockStatus = { ...base(), anthropic_api: LOADED };
    await open();
    await fireEvent.press(screen.getByTestId("ai-provider-anthropic_api"));
    expect(await screen.findByTestId("ai-model-claude-haiku-5-5")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("ai-model-claude-sonnet-5-5"));
    await fireEvent.press(screen.getByTestId("ai-save"));
    await confirmIt();
    await waitFor(() => expect(screen.getByText("Anthropic API key (Claude) · claude-sonnet-5-5")).toBeTruthy());
    expect(mockCalls.find((c) => c.method === "PUT" && c.path.endsWith("/settings"))!.body).toEqual(
      { provider: "anthropic_api", model: "claude-sonnet-5-5", revision: 3 });
  });

  test("Claude: removing the key is confirmed", async () => {
    mockStatus = { ...base(), provider: "anthropic_api", anthropic_api: LOADED };
    await open();
    await fireEvent.press(screen.getByTestId("ai-anthropic-remove"));
    await confirmIt();
    await waitFor(() => expect(screen.getByText("Anthropic API key removed.")).toBeTruthy());
    expect(screen.getByText("No key")).toBeTruthy();
  });

  test("an API from before Claude still renders, with Claude unavailable", async () => {
    const { anthropic_api: _gone, ...old } = base();
    mockStatus = old;
    await open();
    expect(screen.getByTestId("ai-provider-anthropic_api").props.accessibilityState).toMatchObject({ disabled: true });
  });

  test("a refresh that fails says the settings may be out of date, until one works (#1499)", async () => {
    await open();
    expect(screen.queryByText("Not yet tested")).toBeNull(); // nothing on this page tests that key
    mockFail = { message: "The server is restarting." };
    await fireEvent.press(screen.getByText("Refresh"));
    await waitFor(() => expect(screen.getByTestId("ai-stale")).toBeTruthy());
    expect(screen.getByText(/may be out of date. The server is restarting/)).toBeTruthy();
    expect(screen.getByTestId("ai-save")).toBeTruthy(); // the page stays
    mockFail = null;
    await fireEvent.press(screen.getByText("Refresh"));
    await waitFor(() => expect(screen.queryByTestId("ai-stale")).toBeNull());
  });

  test("a failed load says so and offers a retry", async () => {
    mockFail = { message: "Admin access required", status: 403 };
    const Screen = require("@/src/features/admin-ai/AdminAiScreen").default;
    await render(<Screen />);
    expect(await screen.findByText("Could not load the AI settings")).toBeTruthy();
    expect(screen.getByText("Admin access required")).toBeTruthy();
    mockFail = null;
    await fireEvent.press(screen.getByText("Try again"));
    expect(await screen.findByTestId("ai-chatgpt-state")).toBeTruthy();
  });
});
