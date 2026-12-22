/**
 * Cockpit changes that need a passkey or authenticator code used in the last 10 minutes (#1459). When the server asks
 * for one, the screen shows the check and sends the change once more under the new session; cancelling changes nothing
 * and keeps what was typed; any other change of session stops it. Forms that a new session would close ask first.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { Alert } from "react-native";

const { authGeneration } = require("@/src/context/authGeneration");

let mockFresh = false; // is this session's sign-in check less than 10 minutes old?
const mockWrites: { path: string; method: string; body?: any; generation?: number }[] = [];
const mockOpened: string[] = [];

jest.mock("expo-router", () => ({
  useFocusEffect: (fn: () => void) => require("react").useEffect(fn, [fn]), useRouter: jest.fn(), router: { push: jest.fn() },
}));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "adm" } }) }));
jest.mock("@/src/components/feedback/toast", () => ({
  subscribeToasts: () => () => {}, toast: { success: jest.fn(), error: jest.fn(), warning: jest.fn(), info: jest.fn() },
}));
jest.mock("@/src/components/feedback/dialog", () => {
  const dlg = { confirm: async () => true, open: async (title: string) => { mockOpened.push(title); } };
  return { useDialog: () => dlg, dialog: dlg };
});
jest.mock("@/src/features/profile/StepUpPrompt", () => {
  const { Pressable } = require("react-native");
  const session = require("@/src/context/authGeneration");
  return function MockStepUpPrompt({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
    const renew = (moves: number) => () => { mockFresh = true; for (let i = 0; i < moves; i++) session.bumpAuthGeneration(); onDone(); };
    return <>
      <Pressable testID="check-done" onPress={renew(1)} />
      <Pressable testID="check-other-session" onPress={renew(2)} />
      <Pressable testID="check-cancel" onPress={onCancel} />
    </>;
  };
});
jest.mock("@/src/api", () => ({
  apiFetch: jest.fn(async (path: string, opts: { method?: string; body?: string; generation?: number } = {}) => {
    const method = opts.method || "GET";
    if (path === "/api/auth/mfa") return { totp: true, passkeys: 0, recent: mockFresh };
    if (method !== "GET") {
      mockWrites.push({ path, method, body: opts.body ? JSON.parse(opts.body) : undefined, generation: opts.generation });
      if (!mockFresh) throw Object.assign(new Error("Confirm with your passkey or authenticator code"), { status: 403, data: { step_up: "mfa" } });
      return { ok: true, api_key: "fbp_new", dealer: {} };
    }
    if (path === "/api/admin/partner-clients") return { clients: [{ id: "p1", name: "Valuer Co", active: true, api_key_prefix: "fbp_ab…cd" }] };
    if (path.startsWith("/api/admin/trash")) return { items: [{ id: "t1", collection: "submissions", label: "TA-9", counts: {} }], next_before: null };
    if (path === "/api/admin/dealer-groups") return { groups: [] };
    if (path.startsWith("/api/admin/dealer-directory/applications")) return { next_after: null, applications: [
      { id: "11111111-aaaa", dealership: "A Motors", first_name: "Thandi", surname: "Nkosi", email: "t@example.com", status: "new", created_at: "2026-12-01T08:00:00Z" }] };
    if (path === "/api/admin/dealers/d1/summary") return { dealer: { id: "d1", email: "d@example.com", active: true, is_manager: false,
      is_cover_agent: false, submission_count: 3, dealership_id: "a", dealer_info: { first_name: "Dealer", last_name: "User", phone: "" },
      company_info: { company_name: "A Motors", company_address: "" } } };
    return {};
  }),
}));

const person = { id: "d1", name: "Dealer User", email: "d@example.com", status: "active", dealership_id: "a", base: "A Motors",
  office: false, mode: "none", direct: [], provinces: [] };
const openPerson = async () => {
  const { PersonPage } = require("@/src/features/admin-users/PersonPage");
  await render(<PersonPage person={person} site={{ id: "a", name: "A Motors" }} back={{ label: "Back", go: jest.fn() }}
    onReporting={jest.fn()} onChanged={jest.fn()} />);
  await waitFor(() => expect(screen.getByTestId("person-reset-password").props.accessibilityState?.disabled ?? false).toBe(false));
};
const sent = (part: string) => mockWrites.filter((w) => w.path.includes(part));

describe("the sign-in check on powerful admin changes", () => {
  beforeEach(() => {
    mockFresh = false;
    mockWrites.length = 0;
    mockOpened.length = 0;
    jest.clearAllMocks();
  });

  test("a permission: asked once, then sent again under the new session", async () => {
    await openPerson();
    const before = authGeneration();
    await fireEvent(screen.getByTestId("person-is_manager"), "valueChange", true);
    await fireEvent.press(await screen.findByTestId("check-done"));
    await waitFor(() => expect(sent("/permissions").map((w) => w.generation)).toEqual([before, before + 1]));
    const { toast } = require("@/src/components/feedback/toast");
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Manager switched on"));
    expect(screen.queryByTestId("admin-step-up")).toBeNull();
    await fireEvent(screen.getByTestId("person-is_cover_agent"), "valueChange", true); // checked a moment ago: no question
    await waitFor(() => expect(sent("/permissions")).toHaveLength(3));
    expect(screen.queryByTestId("admin-step-up")).toBeNull();
  });

  test("a permission: cancelled, or another session meanwhile, and it is not sent again", async () => {
    await openPerson();
    const { toast } = require("@/src/components/feedback/toast");
    for (const answer of ["check-cancel", "check-other-session"]) {
      mockFresh = false;
      mockWrites.length = 0;
      await fireEvent(screen.getByTestId("person-is_manager"), "valueChange", true);
      await fireEvent.press(await screen.findByTestId(answer));
      await waitFor(() => expect(screen.queryByTestId("admin-step-up")).toBeNull());
      expect(sent("/permissions")).toHaveLength(1);
    }
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  test("Reset password and Accept ask before their form opens, and only when the last check is old", async () => {
    await openPerson();
    await fireEvent.press(screen.getByTestId("person-reset-password"));
    await fireEvent.press(await screen.findByTestId("check-cancel"));
    expect(mockOpened).toEqual([]);
    await fireEvent.press(screen.getByTestId("person-reset-password"));
    await fireEvent.press(await screen.findByTestId("check-done"));
    await waitFor(() => expect(mockOpened).toEqual(["Reset password"]));

    const { Applications } = require("@/src/features/admin-users/Applications");
    await render(<Applications />);
    await fireEvent.press(await screen.findByTestId("application-accept-11111111-aaaa")); // checked a moment ago
    await waitFor(() => expect(mockOpened).toEqual(["Reset password", "Accept application"]));
    expect(screen.queryByTestId("admin-step-up")).toBeNull();
  });

  test("adding a person: cancelling keeps the form as typed, and the next try sends it", async () => {
    const { useDealers } = require("@/src/features/dealers/useDealers");
    const { InviteUserModal } = require("@/src/features/dealers/sections/InviteUserModal");
    const { Pressable } = require("react-native");
    const Forms = () => {
      const forms = useDealers(undefined, false, false);
      return <><Pressable testID="open" onPress={() => forms.setInvitingDealership({ id: "a", name: "A Motors" })} /><InviteUserModal view={forms} /></>;
    };
    await render(<Forms />);
    await fireEvent.press(screen.getByTestId("open"));
    for (const [field, value] of [["first_name", "Sam"], ["last_name", "Ndlovu"], ["email", "SAM@example.com"], ["password", "Correct-Horse-9"]])
      await fireEvent.changeText(await screen.findByTestId("invite-" + field), value);
    await fireEvent.press(screen.getByTestId("invite-submit"));
    await fireEvent.press(await screen.findByTestId("check-cancel"));
    await waitFor(() => expect(screen.queryByTestId("admin-step-up")).toBeNull());
    expect(screen.getByTestId("invite-first_name").props.value).toBe("Sam");
    await fireEvent.press(screen.getByTestId("invite-submit"));
    await fireEvent.press(await screen.findByTestId("check-done"));
    await waitFor(() => expect(screen.queryByTestId("invite-first_name")).toBeNull());
    expect(sent("/dealerships/a/users")).toHaveLength(3);
    expect(sent("/dealerships/a/users")[2].body).toMatchObject({ email: "sam@example.com", password: "Correct-Horse-9" });
  });

  test("a partner key and a permanent deletion go out again once confirmed", async () => {
    const Partners = require("@/src/components/AdminPartnerApiScreen").default;
    const view = await render(<Partners />);
    await fireEvent.press(await screen.findByText(/Rotate/));
    await fireEvent.press(await screen.findByTestId("check-done"));
    expect(await screen.findByText("fbp_new")).toBeTruthy();
    expect(sent("/rotate-key")).toHaveLength(2);
    await view.unmount();

    mockFresh = false;
    const alert = jest.spyOn(Alert, "alert").mockImplementation((_t, _m, buttons) => { buttons?.[1].onPress?.(); });
    const { TrashPanel } = require("@/src/features/governance/TrashPanel");
    await render(<TrashPanel />);
    await fireEvent.press(await screen.findByTestId("trash-toggle-t1"));
    await fireEvent.changeText(screen.getByTestId("trash-reason-t1"), "No longer needed");
    await fireEvent.press(screen.getByTestId("trash-purge-t1"));
    await fireEvent.press(await screen.findByTestId("check-cancel"));
    expect(screen.getByTestId("trash-row-t1")).toBeTruthy(); // still there: nothing was deleted
    await waitFor(() => expect(screen.queryByTestId("admin-step-up")).toBeNull());
    await fireEvent.press(screen.getByTestId("trash-purge-t1"));
    await fireEvent.press(await screen.findByTestId("check-done"));
    await waitFor(() => expect(screen.queryByTestId("trash-row-t1")).toBeNull());
    alert.mockRestore();
  });
});
