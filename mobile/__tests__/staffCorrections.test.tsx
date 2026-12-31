/** Correcting a help desk user's or a regional manager's account from the cockpit (#1611): their sign-in email, the
 *  invitation sent again, and their two-factor reset. And another admin's lock, from their row in Platform admins. */
import { beforeEach, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";

const mockFetch = jest.fn<(path: string, options?: any) => Promise<any>>();
jest.mock("@/src/api", () => ({
  ...jest.requireActual<typeof import("@/src/api")>("@/src/api"),
  apiFetch: (path: string, options?: any) => mockFetch(path, options),
}));
const mockToast = jest.fn();
jest.mock("@/src/components/feedback/toast", () => ({
  ...jest.requireActual<typeof import("@/src/components/feedback/toast")>("@/src/components/feedback/toast"),
  toast: { error: (...a: unknown[]) => mockToast(...a), success: jest.fn(), info: jest.fn() },
}));
jest.mock("@/src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "adm", role: "admin" }, refreshUser: jest.fn() }) }));

const { DeskStaff } = require("@/src/features/admin-users/DeskStaff");
const { RegionalManagersPanel } = require("@/src/features/admin-dealers/RegionalManagersPanel");

const press = (id: string) => act(async () => { fireEvent.press(screen.getByTestId(id)); });
const type = (id: string, text: string) => act(async () => { fireEvent.changeText(screen.getByTestId(id), text); });
/** What was sent to change something: method, path and body. */
const writes = () => mockFetch.mock.calls.filter(([, o]) => o?.method && o.method !== "GET")
  .map(([path, o]) => [o.method, path, o.body ? JSON.parse(o.body) : undefined]);

const PAT = { id: "d1", name: "Pat Smith", first_name: "Pat", last_name: "Smith", phone: "", email: "pta@example.com",
  role: "helpdesk_agent", active: true, version: 3 };
const LEE = { id: "r1", name: "Lee Jones", email: "lee@example.com", office: true, status: "active", mode: "none", manager: false,
  cover: false, provinces: [], direct: [], reporting_group_id: "g1", scope_version: 2, base: "Group office", external_reader: false };
const saved = jest.fn();
const closed = jest.fn();
const regional = (person: object = LEE) => render(<RegionalManagersPanel org={{ id: "g1", name: "North", kind: "group", size: 0 }}
  sites={[]} initial={person} onClose={closed} onSaved={saved} />);

beforeEach(() => {
  saved.mockClear();
  closed.mockClear();
  mockFetch.mockReset();
  mockFetch.mockImplementation(async (path, options) => path === "/api/helpdesk/staff" ? { staff: [PAT] }
    : path.endsWith("/email") ? { ok: true, email: JSON.parse(options.body).email.toLowerCase(), scope_version: 3 } : { ok: true });
});

test("a help desk user's email is corrected under Manage, with a reason", async () => {
  await render(<DeskStaff />);
  await act(async () => { fireEvent.press(await screen.findByLabelText("Manage Pat Smith")); });
  await act(async () => { fireEvent.changeText(screen.getByLabelText("Reason"), "Typing mistake"); });
  expect(screen.getByTestId("desk-access-confirm")).toBeDisabled(); // nothing has changed yet
  await type("desk-email", " pat@example.com ");
  await press("desk-access-confirm");
  expect(writes()).toEqual([["PUT", "/api/helpdesk/staff/d1",
    { role: "helpdesk_agent", active: true, version: 3, reason: "Typing mistake", email: "pat@example.com" }]]);
});

test("a regional manager's email is changed, and the page carries on with the new address and version", async () => {
  await regional();
  await press("regional-email");
  expect(screen.getByTestId("regional-email-confirm")).toBeDisabled();
  await type("regional-email-field", "Lee.Jones@example.com");
  await press("regional-email-confirm");
  expect(writes()).toEqual([["PUT", "/api/admin/regional-managers/r1/email", { email: "Lee.Jones@example.com", scope_version: 2 }]]);
  expect(saved).toHaveBeenCalledWith(expect.objectContaining({ id: "r1", email: "lee.jones@example.com", scope_version: 3 }));
  expect(screen.getByText("Email changed. They sign in with lee.jones@example.com from now on.")).toBeTruthy();
  expect(screen.queryByTestId("regional-email-field")).toBeNull();
});

test("an invitation is sent again only while it is waiting, and the page says whether it went", async () => {
  await regional();
  expect(screen.queryByTestId("regional-resend")).toBeNull(); // already signed in once
  await screen.unmount();

  mockFetch.mockResolvedValueOnce({ invitation_sent: true }).mockResolvedValueOnce({ invitation_sent: false });
  await regional({ ...LEE, status: "invited" });
  await press("regional-resend");
  expect(writes()).toEqual([]); // asked first
  await press("regional-confirm-confirm");
  expect(writes()).toEqual([["POST", "/api/admin/regional-managers/r1/invitation", { scope_version: 2 }]]);
  expect(screen.getByText("Invitation sent to lee@example.com. The link expires in 30 minutes.")).toBeTruthy();
  await press("regional-resend");
  await press("regional-confirm-confirm");
  expect(screen.getByText(/^Email delivery failed/)).toBeTruthy();

  // Their address was corrected on another page meanwhile: nothing went, and this page closes so the list is read again.
  mockFetch.mockRejectedValueOnce(Object.assign(new Error("Access has changed. Reopen the user and try again."), { status: 409 }));
  await press("regional-resend");
  await press("regional-confirm-confirm");
  expect(mockToast).toHaveBeenCalledWith("Nothing was sent", undefined, "Access has changed. Reopen the user and try again.");
  expect(closed).toHaveBeenCalledTimes(1);
});

test("two-factor is reset for a help desk user and a regional manager, once confirmed", async () => {
  await render(<DeskStaff />);
  await act(async () => { fireEvent.press(await screen.findByTestId("desk-factors-d1")); });
  expect(screen.getByText("Reset two-factor for Pat Smith?")).toBeTruthy();
  expect(writes()).toEqual([]);
  await press("person-factors-confirm");
  expect(screen.queryByTestId("person-factors-confirm")).toBeNull();
  await screen.unmount();
  await regional();
  await press("regional-factors");
  await press("person-factors-confirm");
  expect(writes()).toEqual([["DELETE", "/api/admin/users/d1/mfa", undefined], ["DELETE", "/api/admin/users/r1/mfa", undefined]]);
});

test("a locked admin is unlocked from their row by two operators: one approves, the other names them", async () => {
  const PlatformAdmins = require("@/src/features/admin-users/PlatformAdmins").default;
  const admin = (id: string, name: string, over: object = {}) => ({ id, name, email: id + "@example.com", me: false, status: "active",
    first_name: "", last_name: "", phone: "", two_factor: { totp: true, passkeys: 0 }, security_operator: true, ...over });
  const admins = [admin("adm", "Nia Cole", { me: true }), admin("adm2", "Sam Naidoo", { status: "locked" }), admin("adm3", "Lee Jones"),
    admin("adm4", "Out Gone", { status: "inactive" }), admin("adm5", "No Factor", { two_factor: { totp: false, passkeys: 0 } })];
  mockFetch.mockImplementation(async (path) => path === "/api/admin/staff" ? { admins, usable_operators: 2 } : { ok: true });
  await render(<PlatformAdmins />);
  await screen.findByTestId("staff-unlock-adm2");
  for (const id of ["staff-lock-adm2", "staff-lock-adm", "staff-unlock-adm4", "staff-lock-adm4"]) expect(screen.queryByTestId(id)).toBeNull();
  expect(screen.getByTestId("staff-sign-out-adm3")).toBeTruthy();
  // A lost phone needs one other admin, never yourself; nothing is offered when there is nothing to reset
  for (const id of ["adm", "adm4", "adm5"]) expect(screen.queryByTestId("staff-factors-" + id)).toBeNull();
  await press("staff-factors-adm3");
  expect(screen.getByText("Reset two-factor for Lee Jones?")).toBeTruthy();
  await press("person-factors-confirm");
  expect(writes()).toEqual([["DELETE", "/api/admin/users/adm3/mfa", undefined]]);
  mockFetch.mockClear();

  await press("staff-unlock-adm2");
  expect(screen.getByText("Unlock admin account Sam Naidoo?")).toBeTruthy();
  await act(async () => { fireEvent.press(screen.getByText("I am approving it")); });
  await press("sec-person-adm3");
  await act(async () => { fireEvent.changeText(screen.getByLabelText("Reason, for the audit record"), "Confirmed by phone"); });
  await press("sec-confirm");
  await press("staff-unlock-adm2");
  await press("sec-person-adm3");
  await act(async () => { fireEvent.changeText(screen.getByLabelText("Reason, for the audit record"), "Confirmed by phone"); });
  await press("sec-confirm");
  expect(writes()).toEqual([
    ["POST", "/api/operations/security/approvals", { target_id: "adm2", action: "unlock", actor_id: "adm3", reason: "Confirmed by phone" }],
    ["POST", "/api/operations/security/users/adm2/unlock", { reason: "Confirmed by phone", second_approver_id: "adm3" }]]);
});
