import { beforeEach, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { authGeneration } from "@/src/context/authGeneration";
import Helpdesk from "@/app/helpdesk";
import PlatformAdmins from "@/src/features/admin-users/PlatformAdmins";

let mockRole = "helpdesk_agent";
let mockUserId = "one";
let mockOperator = true;
let mockVisible = true;
let mockForeground: (() => void) | undefined;
const OTHER = "HD-0123456789ABCDEF";
let mockTicket = { id: "HD-ABCDEF1234567890", version: 4, status: "open", subject: "Sample bug", dealer: "Sample dealer",
  issue_state: "", issue_number: 0,
  email: "sample@example.test", category: "bug", priority: "normal", events: [] as object[], assignee_id: "", assignee: "" };
const REPLY = { id: "e2", action: "Dealer replied", author: "Dealer", at: "2026-12-25T12:00:00Z", message: "It happens on Android too.", internal: false };
const mockCalls: { path: string; method: string; generation?: number; body?: object }[] = [];
const team = "/api/helpdesk/staff";
const ticketPath = "/api/helpdesk/tickets/" + mockTicket.id;
let mockParams: { ticket?: string } = {};
const mockSetParams = jest.fn();
jest.mock("expo-router", () => {
  const router = { setParams: (p: object) => mockSetParams(p) };
  return { useIsFocused: () => true, useRouter: () => router, useLocalSearchParams: () => mockParams };
});
jest.mock("@/src/utils/appVisible", () => ({
  isAppVisible: () => mockVisible,
  onAppVisible: (fn: () => void) => { mockForeground = fn; return () => { mockForeground = undefined; }; },
}));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({
  user: { id: mockUserId, email: "example@example.test", role: mockRole },
}) }));
jest.mock("@/src/features/admin-users/YourSignIn", () => ({ YourSignIn: () => null }));
jest.mock("@/src/components/profile/NotificationPreferencesSection", () => ({ __esModule: true, default: () => {
  const { Text } = require("react-native");
  return <Text>Notification switches</Text>;
} }));
jest.mock("@/src/features/helpdesk/Screenshot", () => ({ Screenshot: () => null }));
jest.mock("@/src/features/profile/StepUpPrompt", () => () => null);
jest.mock("@/src/api", () => ({
  apiFetch: async (path: string, opts: { method?: string; body?: string; generation?: number } = {}) => {
    const method = opts.method || "GET";
    mockCalls.push({ path, method, generation: opts.generation, body: opts.body ? JSON.parse(opts.body) : undefined });
    if (path === "/api/admin/staff") return { usable_operators: 2, admins: [{ name: "Account", status: "active",
      id: "admin", me: true, security_operator: mockOperator, two_factor: { passkeys: 1 } }] };
    if (path === "/api/helpdesk/staff") return { staff: [
      { id: "a", name: "Pat", email: "pat@example.test", role: "helpdesk_agent", active: true, version: 5 },
    ] };
    if (path.startsWith("/api/helpdesk/staff/")) return { ok: true };
    if (path === "/api/helpdesk/agents") return { agents: [{ id: "pat", name: "Pat" }] };
    if (path === "/api/helpdesk/updates") return { latest: "2026-12-22T12:00:00Z" };
    if (path.startsWith("/api/helpdesk/tickets?")) return { tickets: [mockTicket, { ...mockTicket, id: "HD-0123456789ABCDEF", subject: "Another ticket" }], latest: "2026-12-22T10:00:00Z", counts: { all: 1 }, more: false };
    if (path.endsWith("/preview")) return { number: 123, title: "Fix photo order", state: "open" };
    if (path.endsWith("/HD-0123456789ABCDEF")) return { ...mockTicket, id: "HD-0123456789ABCDEF", subject: "Another ticket" };
    if (path.startsWith("/api/helpdesk/tickets/")) return mockTicket;
    throw new Error(path);
  },
}));

beforeEach(() => {
  mockRole = "helpdesk_agent";
  mockUserId = "one";
  mockOperator = true;
  mockVisible = true;
  mockTicket = { ...mockTicket, assignee_id: "", assignee: "", issue_number: 0, issue_state: "", version: 4, priority: "normal", events: [] };
  mockCalls.length = 0;
  mockParams = {};
  mockSetParams.mockClear();
});
const press = async (label: string) => fireEvent.press(await screen.findByLabelText(label));
const change = async (label: string, value: string) => fireEvent.changeText(await screen.findByLabelText(label), value);
const writes = () => mockCalls.filter(c => c.method !== "GET");

async function openTicket() {
  await render(<Helpdesk />);
  await fireEvent.press(await screen.findByTestId("ticket-" + mockTicket.id));
  await screen.findByText("Activity");
}

test.each(["dealer", "regional_manager", "admin"])("a direct visit as %s never loads the support queue", async role => {
  mockRole = role;
  await render(<Helpdesk />);
  expect(mockCalls).toHaveLength(0);
});

test("an agent can claim a ticket, never reassign it or create issues", async () => {
  await openTicket();
  expect(screen.queryByText("Create GitHub issue")).toBeNull();
  expect(screen.queryByText("Choose agent")).toBeNull();
  await press("Assign to me");
  expect(writes()).toEqual([expect.objectContaining({ path: ticketPath, body: { version: 4, assignee_id: "one" } })]);
});

test("another agent’s ticket is read-only", async () => {
  mockTicket = { ...mockTicket, assignee_id: "other", assignee: "Pat" };
  await openTicket();
  expect(screen.queryByText("Assign to me")).toBeNull();
  expect(screen.queryByText("Internal note")).toBeNull();
  expect(screen.queryByText("Dealer reply")).toBeNull();
});

test("only the visible queue checks for updates and an alert preserves the draft", async () => {
  jest.useFakeTimers();
  try {
    await openTicket();
    await change("Ticket message", "Reply in progress");
    const checks = () => mockCalls.filter(c => c.path === "/api/helpdesk/updates").length;
    await act(async () => { await jest.advanceTimersByTimeAsync(59000); });
    expect(checks()).toBe(0);
    mockVisible = false;
    await act(async () => { await jest.advanceTimersByTimeAsync(61000); });
    expect(checks()).toBe(0);
    mockVisible = true;
    await act(async () => { mockForeground?.(); });
    expect(checks()).toBe(1);
    expect(screen.getByText("New activity in the ticket queue")).toBeTruthy();
    await act(async () => { await jest.advanceTimersByTimeAsync(61000); });
    expect(checks()).toBe(1);
    await press("Refresh queue");
    expect(screen.getByLabelText("Ticket message").props.value).toBe("Reply in progress");
    await act(async () => { await jest.advanceTimersByTimeAsync(60000); });
    expect(checks()).toBe(2);
    await press("Refresh queue");
    await press("Settings");
    expect(screen.getByText("Notification switches")).toBeTruthy();
    await act(async () => { await jest.advanceTimersByTimeAsync(61000); });
    expect(checks()).toBe(2);
  } finally {
    jest.useRealTimers();
  }
});

test("a tapped notification opens its ticket, and one already open shows the reply and keeps the draft (#1562)", async () => {
  mockParams = { ticket: "HD-nonsense" };
  const view = await render(<Helpdesk />);
  await screen.findByTestId("ticket-" + mockTicket.id);
  expect(screen.queryByText("Activity")).toBeNull();
  await press("Filter tickets");
  await press("Bugs");
  await press("Settings");
  mockParams = { ticket: mockTicket.id };
  await view.rerender(<Helpdesk />);
  await screen.findByText("Activity"); // out of Settings, on the ticket, whatever was filtered
  expect(mockCalls.filter(c => c.path.includes("?view=")).at(-1)?.path).toBe("/api/helpdesk/tickets?view=all&offset=0");
  expect(mockSetParams).toHaveBeenLastCalledWith({ ticket: undefined, push_event: undefined });
  await change("Ticket message", "Reply in progress");
  mockParams = {}; // the address is cleared, then a dealer's reply on the same ticket is tapped
  await view.rerender(<Helpdesk />);
  mockTicket = { ...mockTicket, version: 5, priority: "high", events: [REPLY] };
  mockParams = { ticket: mockTicket.id };
  await view.rerender(<Helpdesk />);
  expect(await screen.findByText("It happens on Android too.")).toBeTruthy();
  expect(screen.queryByText(/This ticket has changed/)).toBeNull();
  expect(screen.getByLabelText("Ticket message").props.value).toBe("Reply in progress");
  await press("Send reply"); // against the version just read, and the priority somebody else set stays theirs
  expect(writes()).toEqual([expect.objectContaining({ body: { version: 5, message: "Reply in progress" } })]);
  expect(screen.getByLabelText("Ticket message").props.value).toBe("");
});

test("a ticket that changed while open says so by the reply box, and reloading keeps the draft (#1562)", async () => {
  await openTicket();
  await change("Ticket message", "Reply in progress");
  mockTicket = { ...mockTicket, version: 5, events: [REPLY] };
  await act(async () => { mockForeground?.(); }); // the queue notices new activity
  await press("Refresh queue");
  expect(await screen.findByText(/This ticket has changed/)).toBeTruthy();
  expect(screen.queryByText("It happens on Android too.")).toBeNull();
  expect(screen.getByLabelText("Send reply").props.accessibilityState?.disabled).toBe(true);
  await press("Reload latest");
  expect(await screen.findByText("It happens on Android too.")).toBeTruthy();
  expect(screen.queryByText(/This ticket has changed/)).toBeNull();
  expect(screen.getByLabelText("Ticket message").props.value).toBe("Reply in progress");
});

test("what is typed on a ticket waits there while another is open, and never for another account", async () => {
  mockRole = "helpdesk_manager";
  const view = await render(<Helpdesk />);
  const open = async (id: string) => { // a tapped notification
    mockParams = { ticket: id };
    await view.rerender(<Helpdesk />);
    await screen.findByText(id);
    mockParams = {};
    await view.rerender(<Helpdesk />);
  };
  const typed = (label: string) => screen.getByLabelText(label).props.value;
  await open(mockTicket.id);
  await change("Ticket message", "Reply in progress");
  await press("Priority");
  await press("Urgent");
  await press("Create GitHub issue");
  await change("Issue title", "Photos turn");
  await press("Internal note");
  await change("Private message", "For staff only");

  await open(OTHER);
  expect(typed("Ticket message")).toBe(""); // B is its own ticket
  expect(screen.queryByLabelText("Issue title")).toBeNull();
  await change("Ticket message", "Answer to B");
  await press("Settings"); // and Settings is not a way to lose it either
  await press("Tickets");
  expect(typed("Ticket message")).toBe("Answer to B");

  await open(mockTicket.id);
  expect(typed("Private message")).toBe("For staff only");
  expect(typed("Issue title")).toBe("Photos turn");
  await press("Dealer reply");
  expect(typed("Ticket message")).toBe("Reply in progress");
  await press("Send reply");
  expect(writes()).toEqual([expect.objectContaining({ path: ticketPath, body: { version: 4, message: "Reply in progress", priority: "urgent" } })]);
  expect(typed("Ticket message")).toBe("");
  await open(OTHER); // sending A's leaves B's alone, and A stays empty
  expect(typed("Ticket message")).toBe("Answer to B");
  await press("Internal note");
  await change("Private message", "A private word");
  await open(mockTicket.id);
  expect(typed("Ticket message")).toBe("");

  mockUserId = "two"; // somebody else signs in
  await view.rerender(<Helpdesk />);
  await open(OTHER);
  expect(typed("Ticket message")).toBe("");
  await press("Internal note");
  expect(typed("Private message")).toBe("");
});

test("queue filters show counts, cancel without fetching and apply by key", async () => {
  await render(<Helpdesk />);
  await screen.findByTestId("ticket-" + mockTicket.id);
  await press("Filter tickets");
  expect(screen.getByLabelText("All tickets (1)")).toBeTruthy();
  await press("Cancel");
  expect(mockCalls).toHaveLength(1);
  await press("Filter tickets");
  await press("Bugs");
  expect(mockCalls[1].path).toBe("/api/helpdesk/tickets?view=bug&offset=0");
});

test("choosing an agent requires a separate save", async () => {
  mockRole = "helpdesk_manager";
  await openTicket();
  await press("Choose agent");
  await press("Assign ticket");
  await press("Pat");
  expect(writes()).toHaveLength(0);
  await press("Save assignment");
  expect(writes()[0].body).toEqual({ version: 4, assignee_id: "pat" });
});

test("automatic status clears an explicit selection and preserves priority", async () => {
  await openTicket();
  await press("Priority");
  await press("Urgent");
  await press("Set status");
  await press("Closed");
  await press("Set status");
  await press("Automatic");
  await press("Save update");
  expect(writes()[0].body).toEqual({ version: 4, priority: "urgent" });
});

test("a category is corrected beside the priority, and a linked issue keeps it a bug or a feature (#1613)", async () => {
  await openTicket();
  await press("Category");
  await press("Billing");
  await press("Save update");
  expect(writes()[0].body).toEqual({ version: 4, category: "billing" });
  mockTicket = { ...mockTicket, issue_number: 9 };
  await press("Reload ticket");
  await screen.findByText(/An engineering issue is attached/);
  await press("Category");
  expect(screen.getByLabelText("Request a feature")).toBeTruthy();
  expect(screen.queryByLabelText("Billing")).toBeNull();
});

test("private notes cannot pick up a public reply or change status", async () => {
  await openTicket();
  await press("Set status");
  await press("Resolved");
  expect(screen.getByLabelText("Save update").props.accessibilityState.disabled).toBe(true);
  await change("Ticket message", "Public reply");
  await press("Internal note");
  expect(screen.getByLabelText("Private message").props.value).toBe("");
  await change("Private message", "For staff only");
  await press("Save private note");
  expect(writes()[0].body).toEqual({ version: 4, internal: true, message: "For staff only" });
});

test("a reviewed manager summary goes out only after explicit confirmation", async () => {
  mockRole = "helpdesk_manager";
  await openTicket();
  await press("Create GitHub issue");
  expect(screen.getByLabelText("Issue title").props.value).toBe("");
  expect(screen.getByLabelText("Issue description").props.value).toBe("");
  await change("Issue title", "Photo rotation");
  await change("Issue description", "Rotate the device during review");
  await press("Review issue");
  expect(writes()).toHaveLength(0);
  await press("Confirm and send to GitHub");
  expect(writes()[0]).toMatchObject({ path: ticketPath + "/issue", body: {
    version: 4, title: "Photo rotation", description: "Rotate the device during review",
  } });
});

test("a pending issue only offers reconciliation with an existing number", async () => {
  mockRole = "helpdesk_manager";
  mockTicket.issue_state = "pending";
  await openTicket();
  expect(screen.getByLabelText("Create GitHub issue").props.accessibilityState.disabled).toBe(true);
  expect(screen.getByText(/Check GitHub before/)).toBeTruthy();
  await change("Issue number", "123");
  await press("Preview issue");
  expect(await screen.findByText(/Fix photo order/)).toBeTruthy();
  await press("Link issue");
  expect(writes()[1]).toMatchObject({ path: ticketPath + "/link", body: { version: 4, number: 123 } });
});

test("checking a linked issue does not submit a resolution", async () => {
  mockRole = "helpdesk_manager";
  mockTicket.issue_number = 123;
  mockTicket.issue_state = "open";
  await openTicket();
  await press("Check issue");
  expect(writes()).toEqual([expect.objectContaining({ path: ticketPath + "/sync", body: { version: 4 } })]);
});

test("an operator must enter the new user's details and a reason before creation", async () => {
  mockRole = "admin";
  await render(<PlatformAdmins />);
  await press("Manage helpdesk staff");
  await press("Add helpdesk user");
  await change("First name", "New");
  await change("Last name", "Agent");
  await change("Email", "new@example.test");
  await change("Initial password", "x".repeat(12));
  expect(screen.getByLabelText("Add user").props.accessibilityState.disabled).toBe(true);
  await change("Reason", "New team member");
  await press("Add user");
  expect(writes()[0]).toMatchObject({ method: "POST", path: team, generation: authGeneration(),
    body: { role: "helpdesk_agent", email: "new@example.test", reason: "New team member" } });
});

test("only operators can request the directory and disabling an agent is versioned", async () => {
  mockRole = "admin";
  await render(<PlatformAdmins />);
  await press("Manage helpdesk staff");
  await press("Manage Pat");
  await press("Access enabled · Disable");
  await change("Reason", "Left the team");
  await press("Save access");
  expect(writes()[0]).toMatchObject({ method: "PUT", path: team + "/a", generation: authGeneration(),
    body: { active: false, version: 5, reason: "Left the team", role: "helpdesk_agent" } });
});

test("normal admins don't fetch the support directory", async () => {
  mockRole = "admin";
  mockOperator = false;
  await render(<PlatformAdmins />);
  await screen.findByTestId("staff-row-admin");
  expect(screen.queryByText("Manage helpdesk staff")).toBeNull();
  expect(mockCalls.some(c => c.path === team)).toBe(false);
});

test("a manager previews a replacement and confirms before removing a link", async () => {
  mockRole = "helpdesk_manager";
  mockTicket.issue_number = 9;
  await openTicket();
  await press("Replace link");
  await change("Issue number", "123");
  await press("Preview issue");
  expect(await screen.findByText(/Fix photo order/)).toBeTruthy();
  await change("Issue number", "125");
  expect(screen.queryByText("Confirm replacement")).toBeNull();
  await change("Issue number", "123");
  await press("Preview issue");
  await press("Confirm replacement");
  expect(writes()[2]).toMatchObject({ path: ticketPath + "/link", body: { version: 4, number: 123 } });
  await press("Remove link");
  expect(writes()).toHaveLength(3);
  await press("Confirm removal");
  expect(writes()[3]).toMatchObject({ path: ticketPath + "/unlink", body: { version: 4 } });
});
