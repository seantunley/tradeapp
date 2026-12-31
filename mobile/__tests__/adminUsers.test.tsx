/**
 * Cockpit > Users & permissions (#152): the admins with their two-factor and security operator state, the warning
 * when fewer than two operators can act, adding an admin and granting the permission behind the shared dialog
 * (with the passkey/code step-up on a 403 step_up), and the server's refusal shown in the dialog. Backend mocked.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react-native";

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
let mockDealerActive = true;
let mockConfirm = true;
const mockAsked: { title: string; message?: string }[] = [];
let mockDealer: object = {}; // what the one-person read says differently
/** How the one-person read answers (#1086): as the dealer, moved to another dealership, removed, from a server
 *  without the route (an older API mid-rollout), or with a server error. */
let mockSummary: "ok" | "moved" | "removed" | "no-route" | "error" = "ok";
const mockCalls: { path: string; method: string; body?: any; generation?: number }[] = [];
let mockGate: Promise<void> | null = null; // holds the person page's writes until a test lets them answer

function mockError(message: string, status: number, data?: object) {
  const e = new Error(message) as Error & { status?: number; data?: object };
  e.status = status;
  e.data = data;
  return e;
}

jest.mock("expo-router", () => ({ useFocusEffect: jest.fn(), useRouter: jest.fn() }));
jest.mock("@/src/api", () => ({
  apiFetch: jest.fn(async (path: string, opts: { method?: string; body?: string; generation?: number } = {}) => {
    const method = opts.method || "GET";
    const body = opts.body ? JSON.parse(opts.body) : undefined;
    mockCalls.push({ path, method, body, generation: opts.generation });
    // Like apiFetch: a request decided under one session never goes out under another.
    if (opts.generation !== undefined && opts.generation !== require("@/src/context/authGeneration").authGeneration())
      throw mockError("Your session changed", 409);
    if (path === "/api/admin/dealer-groups") return { groups: [] };
    if (path === "/api/admin/dealers?group_choices=true") return { dealers: [{ id: "d1", email: "d@example.com" }] };
    if (path === "/api/admin/dealerships?brief=true") return { dealerships: [{ id: "a", name: "A Motors" }] };
    if (path.startsWith("/api/admin/access-network?")) return { items: [{ id: "group", name: "A Group", kind: "group", size: 1 }] };
    if (path.startsWith("/api/admin/people?role=network")) return {
      total: 2, people: [
        { id: "lost", name: "Former user", email: "lost@example.com", base: "Deleted dealership", destinations: [], dealership_id: "gone",
          status: "active", office: false, mode: "none", direct: [], provinces: [] },
        { id: "d1", name: "Dealer User", email: "d@example.com", status: "active", dealership_id: "a", office: false, mode: "none", direct: [], provinces: [], base: "A Motors", destinations: [{id: "group", name: "A Group", kind: "group"}] },
      ] };
    if (path.startsWith("/api/admin/people?")) return {
      total: 2, sites: [{ id: "a", name: "A Motors", province: "Gauteng" }], people: [
        { id: "r1", email: "r@example.com", name: "Regional User", status: "invited", office: true, base: "Group office", mode: "none", direct: [], provinces: [] },
        { id: "d1", email: "d@example.com", name: "Dealer User", status: "active", office: false, base: "A Motors",
          dealership_id: "a", manager: false, cover: false, mode: "none", direct: [], provinces: [], scope_version: 0 }] };
    if (path.endsWith("/preview")) return { dealership_count: 1 };
    if (path === "/api/admin/dealers/d1/summary" && mockSummary === "removed") throw mockError("Dealer not found", 404, { detail: "Dealer not found" });
    if (path === "/api/admin/dealers/d1/summary" && mockSummary === "no-route") throw mockError("Not Found", 404, { detail: "Not Found" });
    if (path === "/api/admin/dealers/d1/summary" && mockSummary === "error") throw mockError("Internal Server Error", 500);
    if (path === "/api/admin/dealers/d1/summary") return { dealer: { id: "d1", email: "d@example.com", active: mockDealerActive,
      is_manager: false, is_cover_agent: true, submission_count: 3, created_at: "2026-11-01T08:00:00Z",
      dealership_id: mockSummary === "moved" ? "elsewhere" : "a",
      dealer_info: { first_name: "Dealer", last_name: "User", phone: "0821234567", job_title: "Buyer" },
      company_info: { company_name: "A Motors", company_address: "" }, ...mockDealer } };
    if (path === "/api/admin/dealers/lost/summary") return { dealer: { id: "lost", email: "lost@example.com", active: true, submission_count: 0,
      dealership_id: "gone", dealership: null, dealer_info: { first_name: "Former", last_name: "User" }, company_info: {} } };
    if (path.startsWith("/api/admin/dealer-directory?")) return { dealerships: [{ id: "b", name: "B Motors", province: "Gauteng" }], next_after: null };
    if (path === "/api/admin/users/d1/permissions") { if (mockGate) await mockGate; return { ok: true, ...body }; }
    if (path === "/api/admin/dealers/d1/active") { if (mockGate) await mockGate; mockDealerActive = body.active; return { active: body.active }; }
    if (path === "/api/admin/dealers/d1/archive" || path === "/api/admin/dealers/d1/restore") return {};
    if (path === "/api/admin/users/d1/regional-scope") return { scope_version: 1 };
    if (path === "/api/auth/mfa") return { totp: true, passkeys: 0 };
    if (method !== "GET" && mockStepUpNeeded) {
      mockStepUpNeeded = false;
      throw mockError("Confirm with your passkey or authenticator code", 403, { step_up: "mfa" });
    }
    if (method !== "GET" && mockRefuse) throw mockError(mockRefuse, 409);
    if (path === "/api/admin/dealers/lost/move") return { status: "moved" };
    if (path === "/api/admin/users/d1/mfa") return { ok: true, passkeys_removed: 1 };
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
jest.mock("@/src/components/feedback/dialog", () => {
  const confirm = async (question: { title: string; message?: string }) => { mockAsked.push(question); return mockConfirm; };
  return { useDialog: () => ({ confirm }), dialog: { confirm } };
});
// The admin's own sign-in card (#1081) is its own screens' concern; here only that it is on the admins tab.
jest.mock("@/src/features/admin-users/YourSignIn", () => ({
  YourSignIn: () => { const { Text } = require("react-native"); return <Text>Your sign-in</Text>; },
}));
// Applications and Performance (#1290) are tabs here; their own screens are tested on their own.
jest.mock("@/src/features/admin-users/Applications", () => ({
  Applications: () => { const { Text } = require("react-native"); return <Text>Applications list</Text>; },
}));
jest.mock("@/src/features/admin-dealers/RegionalAnalytics", () => ({
  RegionalAnalytics: () => { const { Text } = require("react-native"); return <Text>Performance report</Text>; },
}));
jest.mock("@/src/features/profile/StepUpPrompt", () => {
  const { Pressable, Text } = require("react-native");
  function MockStepUpPrompt({ onDone }: { onDone: () => void }) {
    // Like the real prompt: storing the renewed session moves the session on by one, then the change is retried.
    const renewed = () => { require("@/src/context/authGeneration").bumpAuthGeneration(); onDone(); };
    return <Pressable testID="mock-step-up-done" onPress={renewed}><Text>Enter your code</Text></Pressable>;
  }
  return MockStepUpPrompt;
});

async function open(admin = true) {
  const Screen = require("@/src/features/admin-users/AdminUsersScreen").default;
  await render(<Screen />);
  await screen.findByText("Dealer User");
  if (admin) {
    await fireEvent.press(screen.getByTestId("accounts-tab-admins"));
    await screen.findByTestId("staff-row-adm2");
  }
}

describe("cockpit Accounts", () => {
  beforeEach(() => {
    mockStaff = ADMINS();
    mockStepUpNeeded = false;
    mockRefuse = null;
    mockDealerActive = true;
    mockConfirm = true;
    mockSummary = "ok";
    mockGate = null;
    mockCalls.length = 0;
    mockDealer = {};
  });

  test("Applications and Performance are tabs beside the dealer network (#1290)", async () => {
    await open(false);
    expect(screen.getByTestId("accounts-find-person")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("accounts-tab-applications"));
    expect(await screen.findByText("Applications list")).toBeTruthy();
    expect(screen.queryByText("Dealer User")).toBeNull();
    expect(screen.queryByTestId("accounts-find-person")).toBeNull();  // Find a person belongs to the network tab
    await fireEvent.press(screen.getByTestId("accounts-tab-performance"));
    expect(await screen.findByText("Performance report")).toBeTruthy();
    expect(screen.queryByText("Applications list")).toBeNull();
    await fireEvent.press(screen.getByTestId("accounts-tab-network"));
    expect(await screen.findByText("Dealer User")).toBeTruthy();
  });

  test("manager choices load only inside the group editor, without the full dealer directory", async () => {
    await open(false);
    const reads = () => mockCalls.filter(c => c.path.startsWith("/api/admin/dealers?")).map(c => c.path);
    expect(reads()).toEqual([]);
    const chooser = screen.queryByText("Choose group or dealership");
    if (chooser) await fireEvent.press(chooser);
    expect(reads()).toEqual([]);
    await fireEvent.press(screen.getByTestId("accounts-groups"));
    await screen.findByTestId("new-group-dealership-a");
    expect(reads()).toEqual(["/api/admin/dealers?group_choices=true"]);
    await fireEvent.press(screen.getByTestId("dealer-groups-close"));
    expect(reads()).toHaveLength(1);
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
    await fireEvent.press(screen.getByTestId("accounts-add-person"));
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

  test("with an address, a newly invited manager stays open through the first access save, and Back reads the lists again (#1538 review)", async () => {
    const React = require("react");
    const Screen = require("@/src/features/admin-users/AdminUsersScreen").default;
    const addresses: (string | null)[] = [];
    const { Text } = require("react-native");
    function Cockpit() {
      const [person, setPerson] = React.useState(null);
      // Like the router: the address follows a moment later, not in the same render.
      const open = (id: string | null) => { addresses.push(id); setTimeout(() => setPerson(id), 0); };
      return <><Text onPress={() => setPerson(null)}>Browser back</Text><Screen address={{ person, open }} /></>;
    }
    const later = () => act(async () => { await new Promise((r) => setTimeout(r, 5)); });
    await render(<Cockpit />);
    await screen.findByText("Dealer User");
    await fireEvent.press(screen.getByTestId("accounts-add-person"));
    await fireEvent.press(screen.getByTestId("invite-regional"));
    for (const [field, value] of [["first_name", "Regional"], ["last_name", "User"], ["email", "r@example.com"]])
      await fireEvent.changeText(screen.getByTestId("invite-" + field), value);
    await fireEvent.press(screen.getByText("Send invitation"));
    await fireEvent.press(await screen.findByTestId("regional-confirm-confirm"));
    await later();
    expect(screen.getByText(/Invitation sent/)).toBeTruthy();
    expect(addresses).toEqual(["r1"]);
    await fireEvent.press(screen.getByText("Entire group"));
    await fireEvent.press(screen.getByText("Review changes"));
    await fireEvent.press(await screen.findByTestId("regional-confirm-confirm"));
    await later();
    expect(screen.getByText(/Access saved/)).toBeTruthy();
    expect(addresses).toEqual(["r1"]);
    const reads = () => mockCalls.filter((c) => c.path.startsWith("/api/admin/people?group_id")).length;
    const before = reads();
    await fireEvent.press(screen.getByText("Browser back"));
    expect(await screen.findByTestId("accounts-add-person")).toBeTruthy();
    expect(screen.queryByTestId("regional-editor")).toBeNull();
    await waitFor(() => expect(reads()).toBe(before + 1));
    await fireEvent.press(await screen.findByTestId("access-d1")); // and the next person opens and closes as before
    await later();
    expect(await screen.findByTestId("person-page")).toBeTruthy();
    await fireEvent.press(screen.getByText(/Back to/));
    await later();
    expect(screen.queryByTestId("person-page")).toBeNull();
  });

  test("province access is previewed in the selected dealer group without changing home permissions", async () => {
    await open(false);
    await fireEvent.press(screen.getByTestId("access-d1"));
    await fireEvent.press(await screen.findByTestId("person-reporting"));
    await fireEvent.press(screen.getByText("By province"));
    await fireEvent.press(screen.getByText("Gauteng"));
    await fireEvent.press(screen.getByText("Review changes"));
    await screen.findByTestId("regional-confirm-confirm");
    expect(screen.getByText(/60 to 30 minutes/)).toBeTruthy();
    expect(mockCalls.find(c => c.path.endsWith("/preview"))?.body).toEqual({
      scope_version: 0, group_id: "group", mode: "province", provinces: ["Gauteng"], dealership_ids: [],
    });
  });

  test("someone whose dealership was deleted can be found, opened and moved to another (#1612)", async () => {
    await open(false);
    await fireEvent.press(screen.getByTestId("accounts-find-person"));
    await fireEvent.press(await screen.findByLabelText("Open Former user"));
    expect(await screen.findByText(/dealership no longer exists.*Move them to another dealership/)).toBeTruthy();
    expect(screen.queryByText(/ask support/)).toBeNull();
    await waitFor(() => expect(screen.getByTestId("person-move").props.accessibilityState?.disabled ?? false).toBe(false));
    await fireEvent.press(screen.getByTestId("person-move"));
    const dialog = within(await screen.findByTestId("person-move-confirm-dialog"));
    expect(dialog.getByText(/Manager and Give Cover are switched off/)).toBeTruthy();
    expect(screen.getByTestId("person-move-confirm").props.accessibilityState).toMatchObject({ disabled: true });
    await fireEvent.changeText(dialog.getByLabelText("Search dealerships by name"), "b mo");
    await fireEvent.press(await screen.findByTestId("dealership-pick-b"));
    mockStepUpNeeded = true; // a fresh sign-in check, then the same move
    await fireEvent.press(screen.getByTestId("person-move-confirm"));
    await fireEvent.press(await screen.findByTestId("mock-step-up-done"));
    await waitFor(() => expect(screen.queryByTestId("person-page")).toBeNull());
    expect(mockCalls.filter(c => c.path === "/api/admin/dealers/lost/move").map(c => c.body))
      .toEqual(Array(2).fill({ dealership_id: "b", from_dealership_id: "gone" }));
  });

  test("finding a person opens their page", async () => {
    await open(false);
    await fireEvent.press(screen.getByTestId("accounts-find-person"));
    expect(await screen.findByText("Deleted dealership")).toBeTruthy();
    const field = screen.getByLabelText("Search by name or email");
    await fireEvent.changeText(field, "d@example.com");
    await waitFor(() => expect(mockCalls.some(c => c.path.includes("role=network") && c.path.includes("q=d%40example.com"))).toBe(true));
    await fireEvent.press(screen.getByLabelText("Open Dealer User"));
    expect(await screen.findByTestId("person-page")).toBeTruthy();
    expect(await screen.findByText("0821234567")).toBeTruthy();
  });

  test("a person's page holds their details, permissions and sign-in in one place", async () => {
    await open(false);
    await fireEvent.press(screen.getByTestId("access-d1"));
    expect(await screen.findByText("Buyer")).toBeTruthy();
    expect(mockCalls.some(c => c.path === "/api/admin/dealers/d1/summary")).toBe(true);
    for (const id of ["person-edit", "person-photos", "person-reset-password", "person-reset-factors", "person-archive"])
      expect(screen.getByTestId(id)).toBeTruthy();
    expect(screen.getByText("Archive")).toBeTruthy();  // three submissions: archived, never deleted

    await fireEvent(screen.getByTestId("person-is_manager"), "valueChange", true);
    await waitFor(() => expect(mockCalls.find(c => c.path === "/api/admin/users/d1/permissions")?.body).toEqual({ is_manager: true }));

    mockConfirm = false;  // the admin cancels: nothing is sent
    await fireEvent.press(screen.getByTestId("person-active"));
    expect(mockCalls.some(c => c.path === "/api/admin/dealers/d1/active")).toBe(false);
    mockConfirm = true;
    await fireEvent.press(screen.getByTestId("person-active"));
    await waitFor(() => expect(mockCalls.find(c => c.path === "/api/admin/dealers/d1/active")?.body).toEqual({ active: false }));
    expect(await screen.findByText("Allow sign-in")).toBeTruthy();
  });

  test("nobody at a switched-off dealership is said to be able to sign in (#1499)", async () => {
    mockDealer = { active: true, dealership: { id: "a", name: "A Motors", active: false } };
    await open(false);
    await fireEvent.press(screen.getByTestId("access-d1"));
    await screen.findByText("Buyer");
    expect(within(screen.getByTestId("person-status")).getByText("Suspended")).toBeTruthy(); // not "Active"
    expect(screen.getByText(/Their dealership is switched off, so nobody there can sign in/)).toBeTruthy();

    mockDealer = { ...mockDealer, active: false };
    await fireEvent.press(screen.getByTestId("person-active")); // any change reads the person again
    expect(await screen.findByText("Allow sign-in")).toBeTruthy();
    expect(screen.getByTestId("person-active").props.accessibilityState).toMatchObject({ disabled: true });

    mockDealer = { ...mockDealer, archived_at: "2026-12-01T00:00:00Z" };
    await fireEvent.press(screen.getByTestId("person-archive"));
    expect(await screen.findByText("Restore")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("person-archive"));
    expect(mockAsked.at(-1)?.message).toMatch(/they can't sign in until it is switched on again/);
  });

  test("one permission change at a time: a second switch waits until the first has answered", async () => {
    await open(false);
    await fireEvent.press(screen.getByTestId("access-d1"));
    await screen.findByText("Buyer");
    let release = () => {};
    mockGate = new Promise<void>((r) => { release = r; });
    await fireEvent(screen.getByTestId("person-is_manager"), "valueChange", true);
    await fireEvent(screen.getByTestId("person-is_cover_agent"), "valueChange", false);
    expect(screen.getByTestId("person-is_cover_agent").props.disabled ?? screen.getByTestId("person-is_cover_agent").props.accessibilityState?.disabled).toBe(true);
    const writes = () => mockCalls.filter(c => c.path === "/api/admin/users/d1/permissions");
    expect(writes()).toHaveLength(1);
    await act(async () => { release(); });
    await waitFor(() => expect(screen.getByTestId("person-is_cover_agent").props.accessibilityState?.disabled ?? false).toBe(false));
    expect(writes().map(c => c.body)).toEqual([{ is_manager: true }]);
  });

  test("a change answered after the session changed shows nothing and reloads nothing", async () => {
    const { bumpAuthGeneration, authGeneration } = require("@/src/context/authGeneration");
    await open(false);
    await fireEvent.press(screen.getByTestId("access-d1"));
    await screen.findByText("Buyer");
    let release = () => {};
    mockGate = new Promise<void>((r) => { release = r; });
    const asked = authGeneration();
    await fireEvent.press(screen.getByTestId("person-active"));
    await waitFor(() => expect(mockCalls.find(c => c.path === "/api/admin/dealers/d1/active")?.generation).toBe(asked));
    const reads = mockCalls.filter(c => c.path === "/api/admin/dealers/d1/summary").length;
    expect(reads).toBeGreaterThan(0);  // the page's own read is the one counted
    await act(async () => { bumpAuthGeneration(); release(); });
    await new Promise((r) => setTimeout(r, 20));
    expect(mockCalls.filter(c => c.path === "/api/admin/dealers/d1/summary").length).toBe(reads);
    expect(screen.queryByText("Allow sign-in")).toBeNull();
  });

  const ACTIONS = ["person-edit", "person-photos", "person-reporting", "person-reset-password", "person-reset-factors",
    "person-active", "person-archive", "person-is_manager", "person-is_cover_agent"];
  const disabled = (id: string) => {
    const node = screen.getByTestId(id);
    return !!(node.props.disabled ?? node.props.accessibilityState?.disabled);
  };

  test.each<[string, typeof mockSummary, string]>([
    ["moved to another dealership", "moved", "This person is no longer at this dealership."],
    ["removed", "removed", "This person is no longer at this dealership."],
    ["served by an older API without the read", "no-route", "Couldn't load this person. Go back and open them again."],
    ["unreadable for a moment", "error", "Couldn't load this person. Go back and open them again."],
  ])("a person %s can't be acted on from the page", async (_what, answer, message) => {
    mockSummary = answer;
    await open(false);
    await fireEvent.press(screen.getByTestId("access-d1"));
    expect(await screen.findByText(message)).toBeTruthy();
    for (const id of ACTIONS) expect([id, disabled(id)]).toEqual([id, true]);
  });

  test("a failed refresh after a change clears the person, so nothing acts on the old view", async () => {
    await open(false);
    await fireEvent.press(screen.getByTestId("access-d1"));
    await screen.findByText("Buyer");
    expect(disabled("person-reporting")).toBe(false);
    mockSummary = "removed";
    await fireEvent(screen.getByTestId("person-is_manager"), "valueChange", true);
    expect(await screen.findByText("This person is no longer at this dealership.")).toBeTruthy();
    for (const id of ACTIONS) expect([id, disabled(id)]).toEqual([id, true]);
  });

  test("a two-factor reset that needs a fresh code goes through under the renewed session", async () => {
    const { authGeneration } = require("@/src/context/authGeneration");
    await open(false);
    await fireEvent.press(screen.getByTestId("access-d1"));
    await screen.findByText("Buyer");
    const opened = authGeneration();
    await fireEvent.press(screen.getByTestId("person-reset-factors"));
    mockStepUpNeeded = true;
    await fireEvent.press(screen.getByTestId("person-factors-confirm"));
    await fireEvent.press(await screen.findByTestId("mock-step-up-done"));  // the renewal moves the session on by one
    await waitFor(() => expect(screen.queryByTestId("person-factors-confirm-dialog")).toBeNull());
    const resets = mockCalls.filter(c => c.path === "/api/admin/users/d1/mfa");
    expect(resets.map(c => [c.method, c.generation])).toEqual([["DELETE", opened], ["DELETE", opened + 1]]);
  });

  test("a two-factor reset is not retried when the session changed some other way", async () => {
    const { bumpAuthGeneration } = require("@/src/context/authGeneration");
    await open(false);
    await fireEvent.press(screen.getByTestId("access-d1"));
    await screen.findByText("Buyer");
    await fireEvent.press(screen.getByTestId("person-reset-factors"));
    mockStepUpNeeded = true;
    await fireEvent.press(screen.getByTestId("person-factors-confirm"));
    const done = await screen.findByTestId("mock-step-up-done");
    await act(async () => { bumpAuthGeneration(); });  // e.g. signed out and in again meanwhile
    await fireEvent.press(done);
    expect(await screen.findByTestId("person-factors-confirm-error")).toBeTruthy();
    expect(mockCalls.filter(c => c.path === "/api/admin/users/d1/mfa")).toHaveLength(1);
  });

  test("saved regional reporting is what the person page shows, and a second change starts from it", async () => {
    await open(false);
    await fireEvent.press(screen.getByTestId("access-d1"));
    await screen.findByText("Buyer");
    await fireEvent(screen.getByTestId("person-is_manager"), "valueChange", true);  // changed before reporting opens
    await waitFor(() => expect(screen.getByTestId("person-reporting").props.accessibilityState?.disabled ?? false).toBe(false));
    await fireEvent.press(screen.getByTestId("person-reporting"));
    await fireEvent.press(screen.getByText("Entire group"));
    await fireEvent.press(screen.getByText("Review changes"));
    await fireEvent.press(await screen.findByTestId("regional-confirm-confirm"));
    expect(await screen.findByText(/Access saved/)).toBeTruthy();
    const save = mockCalls.find(c => c.path === "/api/admin/users/d1/regional-scope");
    expect(save?.body).toMatchObject({ mode: "group", scope_version: 0 });
    expect(save?.body.home).toBeUndefined();  // the manager change made on the person page is not written again
    await fireEvent.press(screen.getByText(/Back to/));
    expect(await screen.findByText("Read-only, entire group.")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("person-reporting"));
    await fireEvent.press(screen.getByText("By province"));
    await fireEvent.press(screen.getByText("Gauteng"));
    await fireEvent.press(screen.getByText("Review changes"));
    await screen.findByTestId("regional-confirm-confirm");
    expect(mockCalls.filter(c => c.path.endsWith("/preview")).pop()?.body).toMatchObject({ mode: "province", scope_version: 1 });
  });

  test("leaving an unsaved assignment requires confirmation", async () => {
    await open(false);
    await fireEvent.press(screen.getByTestId("access-d1"));
    await fireEvent.press(await screen.findByTestId("person-reporting"));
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
