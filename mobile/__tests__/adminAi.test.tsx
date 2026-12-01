/**
 * Cockpit > AI: the ChatGPT sign-in states (not connected, waiting for approval, connected, expired), the model
 * picker (choose, confirm, save) and the error states. The backend is mocked; nothing leaves the test.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";

type Status = Record<string, any>;

const base = (): Status => ({
  provider: "openai_api",
  model: "gpt-5.2",
  models: { openai_api: "gpt-5.2", chatgpt: "gpt-6-sol" },
  openai_api: { configured: true },
  chatgpt: { state: "disconnected", login: null },
  config: { can_store_tokens: true, sign_in_configured: true },
});

const MODELS: Record<string, { id: string; label: string; default: boolean }[]> = {
  openai_api: [{ id: "gpt-5.2", label: "GPT-5.2 (current default)", default: true }],
  chatgpt: [
    { id: "gpt-6-sol", label: "GPT-6 Sol", default: true },
    { id: "gpt-5.6-terra", label: "GPT-5.6 Terra", default: false },
  ],
};

let mockStatus: Status = base();
let mockFail: string | null = null;
const mockCalls: { path: string; method: string; body?: any }[] = [];

jest.mock("@/src/api", () => ({
  apiFetch: jest.fn(async (path: string, opts: { method?: string; body?: string } = {}) => {
    const method = opts.method || "GET";
    mockCalls.push({ path, method, body: opts.body ? JSON.parse(opts.body) : undefined });
    if (mockFail) throw new Error(mockFail);
    if (path === "/api/admin/ai") return mockStatus;
    if (path.startsWith("/api/admin/ai/models")) return { models: MODELS[path.split("=")[1]] };
    if (path.endsWith("/chatgpt/start")) {
      mockStatus = { ...mockStatus, chatgpt: { ...mockStatus.chatgpt, login: {
        user_code: "ABCD-1234", verification_url: "https://auth.openai.com/codex/device", expires_at: "2026-12-01T10:15:00Z" } } };
      return { user_code: "ABCD-1234", verification_url: "https://auth.openai.com/codex/device", interval_ms: 1000 };
    }
    if (path.endsWith("/chatgpt/complete")) return { state: "pending" };
    if (path.endsWith("/chatgpt/disconnect")) return { revoked: true, status: base() };
    if (path.endsWith("/settings")) {
      const b = JSON.parse(opts.body!);
      mockStatus = { ...mockStatus, provider: b.provider, model: b.model, models: { ...mockStatus.models, [b.provider]: b.model } };
      return mockStatus;
    }
    return {};
  }),
}));
const mockConfirm = jest.fn(async () => true);
jest.mock("@/src/utils/vehicle-detail", () => ({ confirmAsync: (...a: unknown[]) => mockConfirm(...(a as [])) }));

const connected = (): Status => ({
  ...base(),
  chatgpt: { state: "connected", email: "owner@example.com", plan: "pro", account: "…456789",
    connected_at: "2026-12-01T08:00:00Z", expires_at: "2026-12-01T09:00:00Z", login: null },
});

async function open() {
  const Screen = require("@/src/features/admin-ai/AdminAiScreen").default;
  await render(<Screen />);
  await screen.findByTestId("ai-chatgpt-state");
}

describe("cockpit AI page", () => {
  beforeEach(() => {
    mockStatus = base();
    mockFail = null;
    mockCalls.length = 0;
    mockConfirm.mockClear();
    mockConfirm.mockImplementation(async () => true);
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

  test("sign in shows the code to enter at OpenAI and opens the page", async () => {
    await open();
    await fireEvent.press(screen.getByTestId("ai-chatgpt-signin"));
    expect(await screen.findByTestId("ai-chatgpt-code")).toBeTruthy();
    expect(screen.getByText("ABCD-1234")).toBeTruthy();
    expect(screen.getByText("Waiting for approval")).toBeTruthy();
    expect(require("react-native").Linking.openURL).toHaveBeenCalledWith("https://auth.openai.com/codex/device");
    expect(mockCalls.some((c) => c.path.endsWith("/chatgpt/start") && c.method === "POST")).toBe(true);
  });

  test("connected: shows the account and disconnects after confirming", async () => {
    mockStatus = connected();
    await open();
    expect(screen.getByText("Connected")).toBeTruthy();
    expect(screen.getAllByText(/owner@example.com/).length).toBeGreaterThan(0);
    expect(screen.getByText("pro")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("ai-chatgpt-disconnect"));
    await waitFor(() => expect(screen.getByText("ChatGPT disconnected and its sign-in revoked.")).toBeTruthy());
    expect(mockConfirm).toHaveBeenCalled();
    expect(screen.getByText("Not connected")).toBeTruthy();
  });

  test("an expired sign-in is shown as such, with a way to sign in again", async () => {
    mockStatus = { ...base(), chatgpt: { state: "expired", expired_at: "2026-12-01T09:00:00Z", login: null } };
    await open();
    expect(screen.getByText("Sign-in expired")).toBeTruthy();
    expect(screen.getByText(/AI unavailable/)).toBeTruthy();
    expect(screen.getByTestId("ai-chatgpt-signin")).toBeTruthy();
  });

  test("model picker: lists the provider's models, saves only after confirming", async () => {
    mockStatus = connected();
    await open();
    expect(screen.getByTestId("ai-save").props.accessibilityState).toMatchObject({ disabled: true }); // nothing changed
    await fireEvent.press(screen.getByTestId("ai-provider-chatgpt"));
    await fireEvent.press(await screen.findByTestId("ai-model-gpt-5.6-terra"));

    mockConfirm.mockImplementationOnce(async () => false); // cancelled: nothing saved
    await fireEvent.press(screen.getByTestId("ai-save"));
    expect(mockCalls.some((c) => c.method === "PUT")).toBe(false);

    await fireEvent.press(screen.getByTestId("ai-save"));
    await waitFor(() => expect(screen.getByText("ChatGPT subscription · gpt-5.6-terra")).toBeTruthy());
    expect(mockCalls.find((c) => c.method === "PUT")).toEqual({
      path: "/api/admin/ai/settings", method: "PUT", body: { provider: "chatgpt", model: "gpt-5.6-terra" },
    });
  });

  test("errors are shown, not swallowed", async () => {
    mockStatus = { ...base(), config: { can_store_tokens: false, sign_in_configured: true } };
    await open();
    expect(screen.getByText(/AI_TOKEN_ENCRYPTION_KEY/)).toBeTruthy();
    expect(screen.getByTestId("ai-chatgpt-signin").props.accessibilityState).toMatchObject({ disabled: true });
  });

  test("a failed load says so and offers a retry", async () => {
    mockFail = "Admin access required";
    const Screen = require("@/src/features/admin-ai/AdminAiScreen").default;
    await render(<Screen />);
    expect(await screen.findByText("Could not load the AI settings")).toBeTruthy();
    expect(screen.getByText("Admin access required")).toBeTruthy();
    mockFail = null;
    await fireEvent.press(screen.getByText("Try again"));
    expect(await screen.findByTestId("ai-chatgpt-state")).toBeTruthy();
  });
});
