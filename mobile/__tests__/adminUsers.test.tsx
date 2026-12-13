/**
 * Cockpit > Users & permissions (#152): the admins with their two-factor and security operator state, the warning
 * when fewer than two operators can act, adding an admin and granting the permission behind the shared dialog
 * (with the passkey/code step-up on a 403 step_up), and the server's refusal shown in the dialog. Backend mocked.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";

const ADMINS = () => ({
  usable_operators: 1,
  admins: [
    { id: "adm", name: "Owner Admin", email: "owner@example.com", me: true, status: "active",
      two_factor: { totp: true, passkeys: 1 }, security_operator: true, operator_granted_by: "set up with the server",
      operator_since: "2026-12-02T10:00:00Z" },
    { id: "adm2", name: "Nia Cole", email: "nia@example.com", me: false, status: "active",
      two_factor: { totp: false, passkeys: 0 }, security_operator: false },
  ],
});

let mockStaff = ADMINS();
let mockStepUpNeeded = false;
let mockRefuse: string | null = null;
const mockCalls: { path: string; method: string; body?: any }[] = [];

function mockError(message: string, status: number, data?: object) {
  const e = new Error(message) as Error & { status?: number; data?: object };
  e.status = status;
  e.data = data;
  return e;
}

jest.mock("expo-router", () => ({ useFocusEffect: jest.fn(), useRouter: jest.fn() }));
jest.mock("@/src/api", () => ({
  apiFetch: jest.fn(async (path: string, opts: { method?: string; body?: string } = {}) => {
    const method = opts.method || "GET";
    const body = opts.body ? JSON.parse(opts.body) : undefined;
    mockCalls.push({ path, method, body });
    if (path.startsWith("/api/admin/access-network?")) return { items: [{ id: "group", name: "A Group", kind: "group", size: 1 }] };
    if (path.startsWith("/api/admin/people?role=network")) return {
      total: 2, people: [
        { id: "lost", name: "Former user", email: "lost@example.com", base: "Deleted dealership", destinations: [] },
        { id: "d1", name: "Dealer User", email: "d@example.com", base: "A Motors", destinations: [{id: "group", name: "A Group", kind: "group"}] },
      ] };
    if (path.startsWith("/api/admin/people?")) return {
      total: 2, sites: [{ id: "a", name: "A Motors", province: "Gauteng" }], people: [
        { id: "r1", email: "r@example.com", name: "Regional User", status: "invited", office: true, base: "Group office", mode: "none", direct: [], provinces: [] },
        { id: "d1", email: "d@example.com", name: "Dealer User", status: "active", office: false, base: "A Motors",
          dealership_id: "a", manager: false, cover: false, mode: "none", direct: [], provinces: [], scope_version: 0 }] };
    if (path.endsWith("/preview")) return { dealership_count: 1 };
    if ("generation" in opts) throw mockError("Unexpected session generation", 409);
    if (path === "/api/auth/mfa") return { totp: true, passkeys: 0 };
    if (method !== "GET" && mockStepUpNeeded) {
      mockStepUpNeeded = false;
      throw mockError("Confirm with your passkey or authenticator code", 403, { step_up: "mfa" });
    }
    if (method !== "GET" && mockRefuse) throw mockError(mockRefuse, 409);
    if (path === "/api/admin/regional-managers") return { id: "r1", email: "r@example.com", scope_version: 0, invitation_sent: true };
    if (path === "/api/admin/users/r1/regional-scope") return { scope_version: 1 };
    if (path.includes("/hierarchy")) return { groups: [{ id: "group", name: "A Group" }] };
    if (path === "/api/admin/staff" && method === "GET") return mockStaff;
    if (path === "/api/admin/staff") return { ok: true, id: "new" };
    if (path.endsWith("/security-operator")) {
      mockStaff = { ...mockStaff, usable_operators: 2,
        admins: mockStaff.admins.map((a) => (a.id === "adm2" ? { ...a, security_operator: body.enabled } : a)) };
      return { ok: true };
    }
    throw mockError(`unexpected ${method} ${path}`, 500);
  }),
}));

jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "adm" } }) }));
jest.mock("@/src/features/profile/StepUpPrompt", () => {
  const { Pressable, Text } = require("react-native");
  function MockStepUpPrompt({ onDone }: { onDone: () => void }) {
    return <Pressable testID="mock-step-up-done" onPress={onDone}><Text>Enter your code</Text></Pressable>;
  }
  return MockStepUpPrompt;
});

async function open(admin = true) {
  const Screen = require("@/src/features/admin-users/AdminUsersScreen").default;
  await render(<Screen />);
  await screen.findByText("Dealer User");
  if (admin) {
    await fireEvent.press(screen.getByText("Platform admins"));
    await screen.findByTestId("staff-row-adm2");
  }
}

describe("cockpit Users & permissions", () => {
  beforeEach(() => {
    mockStaff = ADMINS();
    mockStepUpNeeded = false;
    mockRefuse = null;
    mockCalls.length = 0;
  });

  test("lists the admins, who can act, and warns when there is only one operator", async () => {
    await open();
    expect(screen.getByText(/Owner Admin/)).toBeTruthy();
    expect(screen.getByText("Not set up yet")).toBeTruthy();  // Nia has no second factor yet
    expect(screen.getByTestId("staff-few-operators")).toBeTruthy();
    expect(screen.queryByTestId("staff-toggle-adm")).toBeNull();  // never on yourself
  });

  test("granting the permission asks for a reason, then a fresh code, and retries", async () => {
    mockStepUpNeeded = true;
    await open();
    await fireEvent.press(screen.getByTestId("staff-toggle-adm2"));
    await fireEvent.changeText(screen.getByTestId("staff-operator-reason"), "Second operator");
    await fireEvent.press(screen.getByTestId("staff-operator-confirm"));
    await fireEvent.press(await screen.findByTestId("mock-step-up-done"));
    await waitFor(() => expect(screen.queryByTestId("staff-few-operators")).toBeNull());
    const put = mockCalls.filter((c) => c.method === "PUT");
    expect(put).toHaveLength(2);  // refused for the step-up, then done
    expect(put[1].body).toEqual({ enabled: true, reason: "Second operator" });
  });

  test("the same user list opens invitations and retries protected changes with fresh authentication", async () => {
    await open(false);
    expect(screen.getByText("Dealer User")).toBeTruthy();
    expect(screen.getByText("Regional User")).toBeTruthy();
    await fireEvent.press(screen.getByText("Add user"));
    await fireEvent.press(screen.getByTestId("invite-regional"));
    for (const [field, value] of [["first_name", "Regional"], ["last_name", "User"], ["email", "r@example.com"]])
      await fireEvent.changeText(screen.getByTestId("invite-" + field), value);
    mockStepUpNeeded = true;
    await fireEvent.press(screen.getByText("Send invitation"));
    await fireEvent.press(await screen.findByTestId("regional-confirm-confirm"));
    await fireEvent.press(await screen.findByTestId("mock-step-up-done"));
    await fireEvent.press(await screen.findByText("Entire group"));
    expect(mockCalls.filter(c => c.path.endsWith("/regional-managers"))).toHaveLength(2);
    await fireEvent.press(screen.getByText("Review changes"));
    const button = await screen.findByTestId("regional-confirm-confirm");
    mockStepUpNeeded = true;
    await fireEvent.press(button);
    await fireEvent.press(await screen.findByTestId("mock-step-up-done"));
    expect(await screen.findByText(/Access saved/)).toBeTruthy();
    const saves = mockCalls.filter(c => c.path.endsWith("/regional-scope"));
    expect(saves).toHaveLength(2);
    expect(saves[1].body).toMatchObject({ group_id: "group", mode: "group", dealership_ids: [], provinces: [] });
  });

  test("province access is previewed in the selected dealer group without changing home permissions", async () => {
    await open(false);
    await fireEvent.press(screen.getByTestId("access-d1"));
    await fireEvent.press(screen.getByText("By province"));
    await fireEvent.press(screen.getByText("Gauteng"));
    await fireEvent.press(screen.getByText("Review changes"));
    await screen.findByTestId("regional-confirm-confirm");
    expect(screen.getByText(/60 to 30 minutes/)).toBeTruthy();
    expect(mockCalls.find(c => c.path.endsWith("/preview"))?.body).toEqual({
      scope_version: 0, group_id: "group", mode: "province", provinces: ["Gauteng"], dealership_ids: [],
    });
  });

  test("network search finds a missing home and opens the matching dealer group", async () => {
    await open(false);
    await fireEvent.press(screen.getByText("Find any user"));
    expect(await screen.findByText("Deleted dealership")).toBeTruthy();
    const field = screen.getByLabelText("Search all users by name or email");
    await fireEvent.changeText(field, "d@example.com");
    await waitFor(() => expect(mockCalls.some(c => c.path.includes("role=network") && c.path.includes("q=d%40example.com"))).toBe(true));
    await fireEvent.press(await screen.findByText("Open A Group"));
    expect(await screen.findByDisplayValue("d@example.com")).toBeTruthy();
    expect(await screen.findByTestId("access-d1")).toBeTruthy();
  });

  test("leaving an unsaved assignment requires confirmation", async () => {
    await open(false);
    await fireEvent.press(screen.getByTestId("access-d1"));
    await fireEvent.press(screen.getByText("Entire group"));
    await fireEvent.press(screen.getByText("Cancel"));
    expect(await screen.findByText("Discard changes?")).toBeTruthy();
    expect(mockCalls.filter(c => c.method === "PUT")).toHaveLength(0);
  });

  test("adding an admin sends the form, and a refusal stays in the dialog", async () => {
    mockRefuse = "That e-mail address already has an account.";
    await open();
    await fireEvent.press(screen.getByTestId("staff-add"));
    await fireEvent.changeText(screen.getByTestId("staff-add-first"), "Sam");
    await fireEvent.changeText(screen.getByTestId("staff-add-last"), "Ndlovu");
    await fireEvent.changeText(screen.getByTestId("staff-add-email"), " sam@example.com ");
    await fireEvent.changeText(screen.getByTestId("staff-add-password"), "Correct-Horse-Battery-9");
    await fireEvent.changeText(screen.getByTestId("staff-add-reason"), "New finance admin");
    await fireEvent.press(screen.getByTestId("staff-add-confirm"));
    expect(await screen.findByTestId("staff-add-confirm-error")).toBeTruthy();
    const post = mockCalls.find((c) => c.method === "POST" && c.path === "/api/admin/staff");
    expect(post?.body).toEqual({ email: "sam@example.com", first_name: "Sam", last_name: "Ndlovu",
      password: "Correct-Horse-Battery-9", reason: "New finance admin" });
  });
});
