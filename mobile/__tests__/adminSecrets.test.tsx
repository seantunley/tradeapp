/**
 * Cockpit > Secrets register (#1163): the list shows what is recorded and says "Not recorded" for what is not (it
 * invents nothing); a cockpit-installed key shows its install date; the filters and search narrow the list on the
 * device; the panel shows where the value lives and how to change it, has no field for a value, saves the details
 * with the revision the draft started from, shows the server's refusal of text that looks like a value, and after
 * another admin saved first (409) reads the register again and stops saving, so a retry can't overwrite their change
 * (a failed re-read is said too); and an outside account is added with its details in one request, and removed.
 * Backend mocked.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import SecretsRegisterScreen from "@/src/features/admin-secrets/SecretsRegisterScreen";
import { matches, needsDetails, realDay, recordedDay, type Entry } from "@/src/features/admin-secrets/api";
import { NAV_GROUPS } from "@/src/features/admin-shell/nav";

const entry = (over: Partial<Entry>): Entry => ({
  id: "x", group: "core", name: "X", purpose: "", lives: ["railway"], rotate: "Replace it.", provider: "", confirmed: true,
  unconfirmed: "", custom: false, settings: [], also: [], elsewhere: [], set_here: {}, installed_in_cockpit: null,
  installed_at: null, owner: "", last_changed: null, kept_in: "", notes: "", ...over,
});
const VIEW = () => ({
  revision: 3,
  groups: [{ id: "core", label: "Sign-in and encryption keys" }, { id: "messages", label: "Email, SMS and push" },
    { id: "accounts", label: "Account sign-ins" }, { id: "added", label: "Added here" }],
  places: { railway: "Railway variable", cockpit: "Installed in the cockpit (sealed in the database)",
    account: "The provider's own account (its sign-in)" },
  entries: [
    entry({ id: "jwt-signing", name: "Session signing key", purpose: "Signs every sign-in session.",
      settings: ["JWT_SECRET", "JWT_PREVIOUS_SECRETS"], set_here: { JWT_SECRET: true, JWT_PREVIOUS_SECRETS: false },
      rotate: "Put the new value in JWT_SECRET.", owner: "Sean", last_changed: "2026-12-01", kept_in: "Password manager" }),
    entry({ id: "postmark", group: "messages", name: "Postmark server token", purpose: "Sends notification email.",
      lives: ["cockpit", "railway"], provider: "Postmark", settings: ["POSTMARK_SERVER_TOKEN"],
      set_here: { POSTMARK_SERVER_TOKEN: false }, installed_in_cockpit: true, installed_at: "2026-12-15T07:00:00Z" }),
    entry({ id: "acct-domain", group: "accounts", name: "Domain registrar", purpose: "The domain.", lives: ["account"],
      confirmed: false, unconfirmed: "No document names the registrar." }),
  ],
});

let mockError: unknown = null;
let mockView: any = null;
let mockGetFails = false; // re-reads of the register fail
const mockCalls: { path: string; method: string; body?: any }[] = [];
jest.mock("@/src/api", () => ({
  apiFetch: jest.fn(async (path: string, opts: { method?: string; body?: string } = {}) => {
    const method = opts.method || "GET";
    const body = opts.body ? JSON.parse(opts.body) : undefined;
    mockCalls.push({ path, method, body });
    if (method === "GET") {
      if (mockGetFails && mockCalls.filter((c) => c.method === "GET").length > 1) {
        throw Object.assign(new Error("down"), { status: 503, data: { detail: "Try again shortly." } });
      }
      return mockView;
    }
    if (mockError) {
      const e = mockError;
      mockError = null;
      throw e;
    }
    const p = path.replace("/api/admin/secrets-register", "");
    const next = { ...mockView, revision: mockView.revision + 1, entries: [...mockView.entries] };
    if (p === "/custom" && method === "POST") {
      next.entries.push(entry({ id: "custom-1", group: "added", custom: true, lives: [], name: body.name, purpose: body.purpose,
        where: body.where, owner: body.owner, last_changed: body.last_changed, kept_in: body.kept_in, notes: body.notes }));
    } else if (p.startsWith("/custom/") && method === "DELETE") {
      next.entries = next.entries.filter((e: Entry) => e.id !== "custom-1");
    } else if (p.startsWith("/entries/")) {
      const id = p.slice("/entries/".length);
      next.entries = next.entries.map((e: Entry) => (e.id === id ? { ...e, ...body, revision: undefined } : e));
    }
    mockView = next;
    return next;
  }),
}));

beforeEach(() => {
  mockCalls.length = 0;
  mockError = null;
  mockGetFails = false;
  mockView = VIEW();
});

describe("the register's model", () => {
  test("an entry needs details until it has an owner and a date; a cockpit install date counts", () => {
    expect(needsDetails(entry({}))).toBe(true);
    expect(needsDetails(entry({ owner: "Sean" }))).toBe(true);
    expect(needsDetails(entry({ owner: "Sean", last_changed: "2026-12-01" }))).toBe(false);
    expect(needsDetails(entry({ owner: "Sean", installed_at: "2026-12-15T07:00:00Z" }))).toBe(false);
  });
  test("filters and search", () => {
    const writer = entry({ lives: ["kit_job", "account"], settings: [], purpose: "Uses KIT_ACCESS_ID" });
    expect(matches(writer, "railway", "kit_access_id")).toBe(true);
    expect(matches(writer, "cockpit", "")).toBe(false);
    const e = entry({ name: "Postmark server token", lives: ["cockpit", "railway"], settings: ["POSTMARK_SERVER_TOKEN"], confirmed: false });
    expect(matches(e, "cockpit", "")).toBe(true);
    expect(matches(e, "account", "")).toBe(false);
    expect(matches(e, "confirm", "")).toBe(true);
    expect(matches(e, "all", "postmark_server")).toBe(true);
    expect(matches(e, "all", "bulksms")).toBe(false);
  });
  test("a recorded day is shown as written, whatever the time zone", () => {
    expect(recordedDay("2026-12-01")).toBe("1 Dec 2026");
    expect(recordedDay("")).toBe("");
  });
  test("a date must be a real day", () => {
    expect(realDay("2026-02-28")).toBe(true);
    expect(realDay("2026-02-31")).toBe(false);
    expect(realDay("1 Dec")).toBe(false);
  });
  test("the cockpit menu has the register under System", () => {
    const system = NAV_GROUPS.find((g) => g.label === "System");
    expect(system?.items.some((i) => i.key === "secrets" && i.label === "Secrets register")).toBe(true);
  });
});

describe("the register screen", () => {
  test("shows the later of the written day and the install day (#1499)", async () => {
    mockView = VIEW();
    mockView.entries[1].last_changed = "2026-11-20"; // written down before the newer key was installed
    mockView.entries.push(entry({ id: "sms", group: "messages", name: "SMS key", installed_in_cockpit: true,
      installed_at: "2026-12-02T07:00:00Z", last_changed: "2026-12-18" }));
    await render(<SecretsRegisterScreen />);
    expect(await screen.findByText("Installed 15 Dec 2026")).toBeTruthy();
    expect(screen.queryByText("20 Nov 2026")).toBeNull();
    expect(screen.getByText("18 Dec 2026")).toBeTruthy();
  });

  test("shows what is recorded, invents nothing and counts what is missing", async () => {
    await render(<SecretsRegisterScreen />);
    await waitFor(() => expect(screen.getByTestId("secrets-row-jwt-signing")).toBeTruthy());
    expect(screen.getByTestId("secrets-rule")).toBeTruthy();
    expect(screen.getByText("1 Dec 2026")).toBeTruthy();
    expect(screen.getByText("Installed 15 Dec 2026")).toBeTruthy(); // from the cockpit's own record
    expect(screen.getAllByText("Not recorded").length).toBe(3); // postmark's owner; the registrar's owner and date
    expect(screen.getAllByText("To confirm").length).toBe(3); // the filter, the count and the registrar's badge
    expect(screen.getByTestId("secrets-stat-owner")).toHaveTextContent(/^2/);
    expect(screen.getByTestId("secrets-stat-changed")).toHaveTextContent(/^1/);
    expect(mockCalls.filter((c) => c.method === "GET").length).toBe(1); // one read, nothing polled
  });

  test("filters narrow the list on the device", async () => {
    await render(<SecretsRegisterScreen />);
    await waitFor(() => expect(screen.getByTestId("secrets-row-jwt-signing")).toBeTruthy());
    await fireEvent.press(screen.getByTestId("secrets-filter-needs"));
    expect(screen.queryByTestId("secrets-row-jwt-signing")).toBeNull();
    expect(screen.getByTestId("secrets-row-postmark")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("secrets-filter-all"));
    await fireEvent.changeText(screen.getByTestId("secrets-search"), "registrar");
    expect(screen.queryByTestId("secrets-row-postmark")).toBeNull();
    expect(screen.getByTestId("secrets-row-acct-domain")).toBeTruthy();
    expect(mockCalls.length).toBe(1);
  });

  test("the panel explains the secret, has no field for a value and saves the details with the revision", async () => {
    await render(<SecretsRegisterScreen />);
    await waitFor(() => expect(screen.getByTestId("secrets-row-postmark")).toBeTruthy());
    await fireEvent.press(screen.getByTestId("secrets-row-postmark"));
    expect(screen.getByTestId("secrets-sheet-installed")).toHaveTextContent("Installed in the cockpit on 15 Dec 2026.");
    expect(screen.getByTestId("secrets-set-POSTMARK_SERVER_TOKEN")).toHaveTextContent("Not set on this server");
    expect(screen.getByTestId("secrets-sheet-rotate")).toBeTruthy();
    expect(screen.queryByTestId("secrets-name")).toBeNull(); // a catalogue entry's name is not editable
    expect(screen.queryByLabelText(/value$/i)).toBeNull();
    await fireEvent.changeText(screen.getByTestId("secrets-owner"), " Sean ");
    await fireEvent.changeText(screen.getByTestId("secrets-kept-in"), "Password manager > Postmark");
    await fireEvent.press(screen.getByTestId("secrets-sheet-save"));
    await waitFor(() => expect(screen.queryByTestId("secrets-sheet")).toBeNull());
    const put = mockCalls.find((c) => c.method === "PUT");
    expect(put?.path).toBe("/api/admin/secrets-register/entries/postmark");
    expect(put?.body).toEqual({ revision: 3, owner: "Sean", last_changed: null, kept_in: "Password manager > Postmark", notes: "" });
    expect(screen.getAllByText("Sean").length).toBe(2); // the session key's owner, and now Postmark's
  });

  test("a bad date is caught before sending, and the server's refusal of a value is shown", async () => {
    await render(<SecretsRegisterScreen />);
    await waitFor(() => expect(screen.getByTestId("secrets-row-acct-domain")).toBeTruthy());
    await fireEvent.press(screen.getByTestId("secrets-row-acct-domain"));
    expect(screen.getByTestId("secrets-sheet-unconfirmed")).toHaveTextContent(/No document names the registrar/);
    for (const bad of ["1 Dec", "2026-02-31"]) {
      await fireEvent.changeText(screen.getByTestId("secrets-changed"), bad);
      await fireEvent.press(screen.getByTestId("secrets-sheet-save"));
      expect(screen.getByTestId("secrets-sheet-error")).toHaveTextContent(/YYYY-MM-DD/);
    }
    expect(mockCalls.some((c) => c.method === "PUT")).toBe(false);
    await fireEvent.changeText(screen.getByTestId("secrets-changed"), "");
    await fireEvent.changeText(screen.getByTestId("secrets-notes"), "password: Summer2026");
    mockError = Object.assign(new Error("refused"), { status: 422, data: { detail: { code: "looks_secret", field: "notes",
      detail: "That looks like a secret value. This register never holds values." } } });
    await fireEvent.press(screen.getByTestId("secrets-sheet-save"));
    await waitFor(() => expect(screen.getByTestId("secrets-sheet-error")).toHaveTextContent(/looks like a secret value/));
    expect(screen.getByTestId("secrets-row-acct-domain")).toBeTruthy();
  });

  test("after another admin saved first, a second Save sends nothing and their change survives", async () => {
    await render(<SecretsRegisterScreen />);
    await waitFor(() => expect(screen.getByTestId("secrets-row-jwt-signing")).toBeTruthy());
    await fireEvent.press(screen.getByTestId("secrets-row-jwt-signing"));
    await fireEvent.changeText(screen.getByTestId("secrets-notes"), "Rotate yearly.");
    // Admin B changes the owner meanwhile: the server's copy moves on, and this panel's first Save gets a 409.
    mockView = { ...mockView, revision: 4, entries: mockView.entries.map((e: Entry) => (e.id === "jwt-signing" ? { ...e, owner: "Dave" } : e)) };
    mockError = Object.assign(new Error("stale"), { status: 409, data: { detail: "Someone else changed the register." } });
    await fireEvent.press(screen.getByTestId("secrets-sheet-save"));
    await waitFor(() => expect(screen.getByTestId("secrets-sheet-error")).toHaveTextContent(/nothing was saved\. Close this panel and open the entry again/));
    expect(mockCalls.filter((c) => c.method === "GET").length).toBe(2); // read again
    expect(mockCalls.filter((c) => c.method === "PUT").map((c) => c.body.revision)).toEqual([3]); // the draft's own revision
    // The panel still shows this admin's older fields, so it can't save any more: there is no Save to press.
    expect(screen.queryByTestId("secrets-sheet-save")).toBeNull();
    await fireEvent.press(screen.getByTestId("secrets-sheet-close"));
    expect(mockCalls.filter((c) => c.method === "PUT").length).toBe(1);
    expect(mockView.entries.find((e: Entry) => e.id === "jwt-signing").owner).toBe("Dave");
    // Reopened, the entry shows B's owner and saves from the new revision, keeping it.
    await fireEvent.press(screen.getByTestId("secrets-row-jwt-signing"));
    expect(screen.getByTestId("secrets-owner").props.value).toBe("Dave");
    await fireEvent.changeText(screen.getByTestId("secrets-notes"), "Rotate yearly.");
    await fireEvent.press(screen.getByTestId("secrets-sheet-save"));
    await waitFor(() => expect(screen.queryByTestId("secrets-sheet")).toBeNull());
    const last = mockCalls[mockCalls.length - 1];
    expect(last.body).toMatchObject({ revision: 4, owner: "Dave", notes: "Rotate yearly." });
  });

  test("a conflict whose re-read fails says so, in the panel and on the list", async () => {
    await render(<SecretsRegisterScreen />);
    await waitFor(() => expect(screen.getByTestId("secrets-row-jwt-signing")).toBeTruthy());
    await fireEvent.press(screen.getByTestId("secrets-row-jwt-signing"));
    await fireEvent.changeText(screen.getByTestId("secrets-notes"), "Rotate yearly.");
    mockGetFails = true;
    mockError = Object.assign(new Error("stale"), { status: 409, data: { detail: "Someone else changed the register." } });
    await fireEvent.press(screen.getByTestId("secrets-sheet-save"));
    await waitFor(() => expect(screen.getByTestId("secrets-sheet-error")).toHaveTextContent(/could not be read/));
    expect(screen.queryByTestId("secrets-sheet-save")).toBeNull();
    await fireEvent.press(screen.getByTestId("secrets-sheet-close"));
    expect(screen.getByTestId("secrets-outdated")).toHaveTextContent(/may be out of date/);
    mockGetFails = false;
    await fireEvent.press(screen.getByTestId("secrets-reload"));
    await waitFor(() => expect(screen.queryByTestId("secrets-outdated")).toBeNull());
  });

  test("an outside account can be added with its details, then removed", async () => {
    await render(<SecretsRegisterScreen />);
    await waitFor(() => expect(screen.getByTestId("secrets-add")).toBeTruthy());
    await fireEvent.press(screen.getByTestId("secrets-add"));
    await fireEvent.press(screen.getByTestId("secrets-sheet-save"));
    expect(screen.getByTestId("secrets-sheet-error")).toHaveTextContent("Give the entry a name.");
    await fireEvent.changeText(screen.getByTestId("secrets-name"), "Business bank account");
    await fireEvent.changeText(screen.getByTestId("secrets-where"), "The bank's own site");
    await fireEvent.changeText(screen.getByTestId("secrets-owner"), "Sean");
    await fireEvent.press(screen.getByTestId("secrets-sheet-save"));
    await waitFor(() => expect(screen.getByTestId("secrets-row-custom-1")).toBeTruthy());
    const writes = mockCalls.filter((c) => c.method !== "GET");
    // One request carries the account and its details, so a refusal can't leave an account without them.
    expect(writes.length).toBe(1);
    expect(writes[0]).toMatchObject({ method: "POST", path: "/api/admin/secrets-register/custom",
      body: { revision: 3, name: "Business bank account", where: "The bank's own site", owner: "Sean", last_changed: null } });
    await fireEvent.press(screen.getByTestId("secrets-row-custom-1"));
    await fireEvent.press(screen.getByTestId("secrets-sheet-remove"));
    await fireEvent.press(screen.getByTestId("secrets-sheet-remove-confirm"));
    await waitFor(() => expect(screen.queryByTestId("secrets-row-custom-1")).toBeNull());
    expect(mockCalls[mockCalls.length - 1]).toMatchObject({ method: "DELETE", path: "/api/admin/secrets-register/custom/custom-1?revision=4" });
  });
});
