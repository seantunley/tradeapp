/**
 * The backup console and Running costs ask for the passkey or code in place (#1499). A change the server wants checked
 * opens the check and goes out once more under the new session; cancelled, nothing is sent and what was typed stays.
 * Both consoles are "use dom" pages with real modal dialogs, so the dialog steps aside while the check is open.
 */
import { beforeEach, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import type { Command } from "@/src/features/backups/model";
import type { Preferences } from "@/src/features/operations/costs/model";

const { authGeneration } = require("@/src/context/authGeneration");

let mockFresh = false; // is this session's passkey or code less than 10 minutes old?
let mockRefusal: { status: number; data?: unknown } | null = null;
const mockWrites: { path: string; body: any; generation?: number }[] = [];
const mockReads: string[] = [];

jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "adm" } }) }));
jest.mock("@/src/features/profile/StepUpPrompt", () => {
  const { Pressable } = require("react-native");
  const session = require("@/src/context/authGeneration");
  return function MockStepUpPrompt({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
    return <>
      <Pressable testID="check-done" onPress={() => { mockFresh = true; session.bumpAuthGeneration(); onDone(); }} />
      <Pressable testID="check-cancel" onPress={onCancel} />
    </>;
  };
});
jest.mock("@/src/api", () => ({
  apiFetch: jest.fn(async (path: string, opts: { method?: string; body?: string; generation?: number } = {}) => {
    if (path === "/api/auth/mfa") return { totp: true, passkeys: 0, recent: mockFresh };
    if (opts.method) {
      mockWrites.push({ path, body: JSON.parse(opts.body!), generation: opts.generation });
      // As core/ops_operator.py answers: the reason sits inside `detail`.
      if (!mockFresh) throw Object.assign(new Error("Refused"), { status: 403, data: { detail: { step_up: "mfa" } } });
      if (mockRefusal) throw Object.assign(new Error("Refused"), mockRefusal);
      return path.endsWith("/controls") ? { result: "recorded" } : { revision: 4 };
    }
    mockReads.push(path);
    if (path === "/api/backups/pulse") return { enabled: true, at: 1, revision: "1" };
    if (path === "/api/backups/overview") return { enabled: true, sources: {}, strong: mockFresh };
    return { revision: 3 };
  }),
}));

type Backup = React.ComponentProps<typeof import("@/src/features/backups/BackupSurface").default>;
type Costs = React.ComponentProps<typeof import("@/src/features/operations/costs/CostSurface").default>;
let mockBackup: Backup;
let mockCosts: Costs;
jest.mock("@/src/features/backups/BackupSurface", () => ({ __esModule: true, default: (p: Backup) => { mockBackup = p; return null; } }));
jest.mock("@/src/features/operations/costs/CostSurface", () => ({ __esModule: true, default: (p: Costs) => { mockCosts = p; return null; } }));

const ack: Command = { action: "ack", target: "a1", reason: "incident" };
const prefs = { budget: 900 } as Preferences;
/** Starts a change the way the page does, without waiting for its answer. */
const begin = async <T,>(work: () => Promise<T>) => {
  let answer!: Promise<T>;
  await act(async () => { answer = work(); });
  return answer.then((value) => ({ value }));
};
const started = <T,>(work: () => Promise<T>) => {
  const box: { answer?: T } = {};
  return { box, run: () => act(async () => { void work().then((v) => { box.answer = v; }); }) };
};

beforeEach(() => {
  mockFresh = false;
  mockRefusal = null;
  mockWrites.length = 0;
  mockReads.length = 0;
});

test("backup console: asked in place, sent once more under the new session, or not at all", async () => {
  const BackupHost = require("@/src/features/backups/BackupHost").default;
  await render(<BackupHost exit={jest.fn()} />);
  await waitFor(() => expect(mockBackup.input.data).toBeTruthy());
  expect(mockBackup.input.asking).toBe(false);

  const first = started(() => mockBackup.onControl(ack));
  await first.run();
  await screen.findByTestId("check-cancel");
  expect(mockBackup.input.asking).toBe(true); // the page's own dialog steps aside
  await fireEvent.press(screen.getByTestId("check-cancel"));
  await waitFor(() => expect(first.box.answer).toEqual({ result: "cancelled" }));
  expect(mockBackup.input.asking).toBe(false);
  expect(mockWrites).toHaveLength(1); // the refused one only

  const before = authGeneration();
  const second = started(() => mockBackup.onControl(ack));
  await second.run();
  await fireEvent.press(await screen.findByTestId("check-done"));
  await waitFor(() => expect(second.box.answer).toEqual({ result: "recorded" }));
  expect(mockWrites.slice(1)).toEqual([before, before + 1].map((generation) => ({ path: "/api/backups/controls", body: ack, generation })));

  expect((await begin(() => mockBackup.onControl(ack))).value).toEqual({ result: "recorded" }); // checked a moment ago
  expect(screen.queryByTestId("admin-step-up")).toBeNull();
  mockRefusal = { status: 409 };
  await expect(mockBackup.onControl(ack)).rejects.toThrow("Refused"); // any other refusal is the page's to show
});

test("backup console: the repair plan is read again once the person has been checked", async () => {
  const BackupHost = require("@/src/features/backups/BackupHost").default;
  await render(<BackupHost exit={jest.fn()} />);
  await waitFor(() => expect(mockBackup.input.data).toBeTruthy());
  const overviews = () => mockReads.filter((p) => p.endsWith("/overview")).length;
  expect(overviews()).toBe(1);
  await act(async () => { void mockBackup.onConfirm(); });
  await fireEvent.press(await screen.findByTestId("check-cancel"));
  await act(async () => {});
  expect(overviews()).toBe(1);
  await act(async () => { void mockBackup.onConfirm(); });
  await fireEvent.press(await screen.findByTestId("check-done"));
  await waitFor(() => expect(overviews()).toBe(2));
  await waitFor(() => expect(mockBackup.input.data?.strong).toBe(true));
});

test("Running costs: asked in place; cancelled, the panel stays open with a line saying so", async () => {
  const CostsHost = require("@/src/features/operations/costs/CostsHost").default;
  await render(<CostsHost onExit={jest.fn()} />);
  await waitFor(() => expect(mockCosts.data?.revision).toBe(3));

  const first = started(() => mockCosts.onSave(3, prefs));
  await first.run();
  await screen.findByTestId("check-cancel");
  expect(mockCosts.asking).toBe(true);
  await fireEvent.press(screen.getByTestId("check-cancel"));
  await waitFor(() => expect(first.box.answer).toBe("Not saved. Your changes are still here."));
  expect(mockCosts.asking).toBe(false);
  expect(mockWrites).toHaveLength(1);

  const before = authGeneration();
  const second = started(() => mockCosts.onSave(3, prefs));
  await second.run();
  await fireEvent.press(await screen.findByTestId("check-done"));
  await waitFor(() => expect(second.box.answer).toBe("")); // saved: the panel closes
  expect(mockWrites.slice(1).map((w) => [w.body, w.generation]))
    .toEqual([before, before + 1].map((generation) => [{ revision: 3, preferences: prefs }, generation]));
  expect(mockCosts.data?.revision).toBe(4);

  mockRefusal = { status: 403, data: { detail: "This needs a security operator." } };
  expect((await begin(() => mockCosts.onSave(4, prefs))).value).toMatch(/needs a security operator/);
  mockRefusal = { status: 409 };
  expect((await begin(() => mockCosts.onSave(4, prefs))).value).toMatch(/^Settings changed/);
});
