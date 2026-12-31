/**
 * Profile (#211, review of #228): company details belong to the user and acting dealership they were loaded for, and
 * notification switches save one key at a time. A dealership switch remounts the screen (ProfileRedesign's key), so
 * here a switch is the old hook unmounting and a new one mounting.
 */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";

import { useDetails } from "@/src/redesign/profile/useDetails";
import { usePrefs } from "@/src/redesign/profile/usePrefs";

type Call = { path: string; init: any; resolve: (v: unknown) => void; reject: (e: unknown) => void };
let mockCalls: Call[] = [];
const mockApiFetch = jest.fn((path: string, init?: unknown) => new Promise((resolve, reject) => { mockCalls.push({ path, init, resolve, reject }); }));
const mockToast = { success: jest.fn(), error: jest.fn() };

jest.mock("@/src/api", () => ({ apiFetch: (path: string, init?: unknown) => mockApiFetch(path, init) }));
jest.mock("@/src/components/feedback/toast", () => ({ // read when called: the mock is made before mockToast exists
  toast: { success: (...a: unknown[]) => mockToast.success(...a), error: (...a: unknown[]) => mockToast.error(...a) },
}));

const dealership = (id: string) => ({ dealership: { id, name: `${id} Motors`, website: `${id}.example`, bank_name: `${id} Bank` } });
const reply = async (c: Call, v: unknown) => { await act(async () => { c.resolve(v); }); };
const fail = async (c: Call) => { await act(async () => { c.reject(new Error("offline")); }); };

beforeEach(() => {
  mockCalls = [];
  mockApiFetch.mockClear();
  mockToast.success.mockClear();
  mockToast.error.mockClear();
});

describe("Profile company details per dealership", () => {
  it("drops a load that answers after a switch, and edits only after its own fresh load", async () => {
    const a = await renderHook(() => useDetails("DA"));
    const loadA = mockCalls[0];
    expect(loadA.init.headers).toEqual({ "X-Dealership-Id": "DA" });
    expect(a.result.current.canEdit).toBe(false); // still loading
    await act(async () => { a.unmount(); }); // switched to DB
    const b = await renderHook(() => useDetails("DB"));
    await reply(loadA, dealership("DA"));
    expect(b.result.current.dealership).toBeNull();
    expect(b.result.current.canEdit).toBe(false);
    await reply(mockCalls[1], dealership("DB"));
    expect(b.result.current.dealership?.name).toBe("DB Motors");
    expect(b.result.current.invoiceForm.website).toBe("DB.example");
    expect(b.result.current.canEdit).toBe(true);
  });

  it("sends only what staff may change when a manager's fields are locked (#1613)", async () => {
    const a = await renderHook(() => useDetails("DA", false));
    await reply(mockCalls[0], dealership("DA"));
    await act(async () => { void a.result.current.saveInvoiceDetails(); });
    expect(Object.keys(JSON.parse(mockCalls[1].init.body)).sort()).toEqual(["contact_person", "contact_phone", "website"]);
  });

  it("closes the editor and drops the edits on a switch", async () => {
    const a = await renderHook(() => useDetails("DA"));
    await reply(mockCalls[0], dealership("DA"));
    await act(async () => {
      a.result.current.setInvoiceOpen(true);
      a.result.current.setInvoiceForm((f) => ({ ...f, bank_name: "Edited" }));
    });
    await act(async () => { a.unmount(); });
    const b = await renderHook(() => useDetails("DB"));
    await reply(mockCalls[1], dealership("DB"));
    expect(b.result.current.invoiceOpen).toBe(false);
    expect(b.result.current.invoiceForm.bank_name).toBe("DB Bank");
  });

  it("saves to the dealership it loaded, and a save answering after a switch changes nothing on screen", async () => {
    const a = await renderHook(() => useDetails("DA"));
    await reply(mockCalls[0], dealership("DA"));
    await act(async () => { a.result.current.setInvoiceForm((f) => ({ ...f, bank_name: "Edited" })); });
    await act(async () => { void a.result.current.saveInvoiceDetails(); });
    const save = mockCalls[1];
    expect(save.init.method).toBe("PATCH");
    expect(save.init.headers).toEqual({ "X-Dealership-Id": "DA" });
    expect(JSON.parse(save.init.body).bank_name).toBe("Edited");
    await act(async () => { a.unmount(); });
    const b = await renderHook(() => useDetails("DB"));
    await reply(save, dealership("DA"));
    await reply(mockCalls[2], dealership("DB"));
    expect(mockToast.success).not.toHaveBeenCalled();
    expect(b.result.current.dealership?.name).toBe("DB Motors");
  });

  it("never edits or saves in a group's all view, nor after a failed load", async () => {
    const all = await renderHook(() => useDetails("all"));
    await reply(mockCalls[0], dealership("DA"));
    expect(all.result.current.canEdit).toBe(false);
    await act(async () => { await all.result.current.saveInvoiceDetails(); });
    expect(mockCalls).toHaveLength(1);
    const broken = await renderHook(() => useDetails("DB"));
    await fail(mockCalls[1]);
    expect(broken.result.current.canEdit).toBe(false);
    expect(broken.result.current.loadFailed).toBe(true);
  });
});

describe("Profile notification switches", () => {
  const load = async () => {
    const h = await renderHook(() => usePrefs());
    await reply(mockCalls[0], { catalog: { a: { label: "A" }, b: { label: "B" } }, preferences: { a: true, b: true } });
    return h;
  };
  const puts = () => mockCalls.filter((c) => c.init?.method === "PUT");

  it("sends only the key changed, one save at a time, then the latest choice", async () => {
    const h = await load();
    await act(async () => { h.result.current.flip("main:a"); });
    await act(async () => { h.result.current.flip("main:a"); }); // back on while the first save is still out
    expect(puts()).toHaveLength(1);
    expect(JSON.parse(puts()[0].init.body)).toEqual({ preferences: { a: false } }); // nothing else, so unknown keys stay
    await reply(puts()[0], {});
    expect(puts()).toHaveLength(2);
    expect(JSON.parse(puts()[1].init.body)).toEqual({ preferences: { a: true } });
    await reply(puts()[1], {});
    expect(h.result.current.shown).toEqual({ "main:a": true, "main:b": true });
    expect(puts()).toHaveLength(2);
  });

  it("puts a switch back to what was saved when its save fails, without touching another", async () => {
    const h = await load();
    await act(async () => { h.result.current.flip("main:a"); });
    await act(async () => { h.result.current.flip("main:b"); });
    const [first, second] = puts();
    await reply(second, {}); // b's save answers first
    await fail(first);       // then a's fails
    expect(h.result.current.shown).toEqual({ "main:a": true, "main:b": false });
    expect(h.result.current.saveErrors).toEqual({ a: true, b: false });
    expect(puts()).toHaveLength(2);
  });

  it("never sends a queued choice after an account switch; the new account loads its own settings", async () => {
    const h = await load();
    await act(async () => { h.result.current.flip("main:a"); });
    await act(async () => { h.result.current.flip("main:a"); }); // queued behind the first save
    await act(async () => { h.unmount(); });                // signed in as someone else (or another dealership)
    const next = await renderHook(() => usePrefs());
    const reload = mockCalls[mockCalls.length - 1];
    expect(reload.init.signal.aborted).toBe(false);         // a fresh GET for the new session
    await reply(puts()[0], {});                             // the old session's first save answers
    expect(puts()).toHaveLength(1);                         // its queued choice is dropped, not sent
    await reply(reload, { catalog: { a: { label: "A" } }, preferences: { a: false } });
    expect(next.result.current.shown).toEqual({ "main:a": false });
  });

  it("retries a failed initial load and uses the server’s settings when it succeeds", async () => {
    const h = await renderHook(() => usePrefs());
    await fail(mockCalls[0]);
    expect(h.result.current.loadError).toBe(true);
    await act(async () => h.result.current.retry());
    await reply(mockCalls[1], { catalog: { a: { label: "A" } }, preferences: { a: false } });
    expect(h.result.current.loadError).toBe(false);
    expect(h.result.current.shown).toEqual({ "main:a": false });
  });

  const both = { catalog: { a: { label: "A" } }, preferences: { a: true }, email: { a: true }, email_follows: { a: true } };

  it("moves an email switch that follows push with it, and back again when the push save fails (PR 1140 review)", async () => {
    const h = await renderHook(() => usePrefs());
    await reply(mockCalls[0], both);
    await act(async () => { h.result.current.flip("main:a"); });
    expect(h.result.current.shown).toEqual({ "main:a": false, "email:a": false }); // shown at once, one save only
    expect(puts()).toHaveLength(1);
    expect(JSON.parse(puts()[0].init.body)).toEqual({ preferences: { a: false } });
    await reply(puts()[0], { preferences: { a: false }, email: { a: false }, email_follows: { a: true } });
    expect(h.result.current.shown).toEqual({ "main:a": false, "email:a": false });
    await act(async () => { h.result.current.flip("main:a"); });
    await fail(puts()[1]);
    expect(h.result.current.shown).toEqual({ "main:a": false, "email:a": false }); // both back to what was saved
    expect(puts()).toHaveLength(2);
  });

  it("leaves an email switch the dealer set alone when push changes", async () => {
    const h = await renderHook(() => usePrefs());
    await reply(mockCalls[0], { ...both, email_follows: { a: false } });
    await act(async () => { h.result.current.flip("main:a"); });
    expect(h.result.current.shown).toEqual({ "main:a": false, "email:a": true });
    await reply(puts()[0], { preferences: { a: false }, email: { a: true }, email_follows: { a: false } });
    expect(h.result.current.shown).toEqual({ "main:a": false, "email:a": true });
    expect(h.result.current.following).toEqual({ a: false });
  });

  it("stops following once the email switch is set, and a reply never undoes a change still on its way", async () => {
    const h = await renderHook(() => usePrefs());
    await reply(mockCalls[0], both);
    await act(async () => { h.result.current.flip("email:a"); }); // set: no longer follows
    expect(h.result.current.following).toEqual({ a: false });
    await act(async () => { h.result.current.flip("main:a"); });  // push off: the set email stays off as chosen
    expect(h.result.current.shown).toEqual({ "main:a": false, "email:a": false });
    // The email save answers with the server's view from before the push save landed: the push switch, still on its
    // way, keeps the dealer's choice.
    await reply(puts()[0], { preferences: { a: true }, email: { a: false }, email_follows: { a: false } });
    expect(h.result.current.shown).toEqual({ "main:a": false, "email:a": false });
    await reply(puts()[1], { preferences: { a: false }, email: { a: false }, email_follows: { a: false } });
    expect(h.result.current.shown).toEqual({ "main:a": false, "email:a": false });
    expect(puts()).toHaveLength(2);
  });

  it("goes back to following push when the first email change fails, even if push moved meanwhile (PR 1140 re-review)", async () => {
    const h = await renderHook(() => usePrefs());
    await reply(mockCalls[0], both);
    await act(async () => { h.result.current.flip("email:a"); });
    await fail(puts()[0]);
    expect(h.result.current.following).toEqual({ a: true });
    expect(h.result.current.shown).toEqual({ "main:a": true, "email:a": true });
    await act(async () => { h.result.current.flip("main:a"); }); // following again: email moves with push
    expect(h.result.current.shown).toEqual({ "main:a": false, "email:a": false });
    await reply(puts()[1], { preferences: { a: false }, email: { a: false }, email_follows: { a: true } });
    // Push changes while the email change is out, then the email change fails: it follows push as it is now.
    await act(async () => { h.result.current.flip("email:a"); });
    await act(async () => { h.result.current.flip("main:a"); });
    await act(async () => { h.result.current.flip("main:a"); }); // and back off, queued behind its first save
    expect(h.result.current.shown).toEqual({ "main:a": false, "email:a": true });
    await fail(puts()[2]);
    expect(h.result.current.shown).toEqual({ "main:a": false, "email:a": false });
    expect(h.result.current.following).toEqual({ a: true });
  });

  it("keeps a first email choice that landed when the next one fails, and push no longer moves it", async () => {
    const h = await renderHook(() => usePrefs());
    await reply(mockCalls[0], both);
    await act(async () => { h.result.current.flip("email:a"); }); // off: the first choice, out
    await act(async () => { h.result.current.flip("email:a"); }); // on again, queued behind it
    await reply(puts()[0], { preferences: { a: true }, email: { a: false }, email_follows: { a: false } });
    expect(JSON.parse(puts()[1].init.body)).toEqual({ email: { a: true } });
    await fail(puts()[1]);
    expect(h.result.current.shown).toEqual({ "main:a": true, "email:a": false }); // the server's set choice
    expect(h.result.current.following).toEqual({ a: false });
    await act(async () => { h.result.current.flip("main:a"); });
    expect(h.result.current.shown).toEqual({ "main:a": false, "email:a": false });
    expect(JSON.parse(puts()[2].init.body)).toEqual({ preferences: { a: false } });
    await reply(puts()[2], { preferences: { a: false }, email: { a: false }, email_follows: { a: false } });
    await act(async () => { h.result.current.flip("main:a"); });
    expect(h.result.current.shown).toEqual({ "main:a": true, "email:a": false }); // set: push leaves it alone
  });

  it("never lets an older reply change a switch whose newer save already landed, in either order", async () => {
    const two = { catalog: { a: { label: "A" }, b: { label: "B" } }, preferences: { a: true, b: true },
      email: { a: true, b: true }, email_follows: { a: false, b: false } };
    for (const newerFirst of [true, false]) {
      mockCalls.length = 0;
      const h = await renderHook(() => usePrefs());
      await reply(mockCalls[0], two);
      await act(async () => { h.result.current.flip("email:a"); }); // older save
      await act(async () => { h.result.current.flip("main:b"); });  // newer save, another switch
      const [older, newer] = puts();
      const stale = { preferences: { a: true, b: true }, email: { a: false, b: true }, email_follows: { a: false, b: false } };
      const fresh = { preferences: { a: true, b: false }, email: { a: false, b: true }, email_follows: { a: false, b: false } };
      if (newerFirst) { await reply(newer, fresh); await reply(older, stale); }
      else { await reply(older, stale); await reply(newer, fresh); }
      expect(h.result.current.shown).toEqual({ "main:a": true, "main:b": false, "email:a": false, "email:b": true });
      expect(puts()).toHaveLength(2);
      await act(async () => { h.unmount(); });
    }
  });

  it("saves an email switch on its own, leaving the push switch alone (#1130)", async () => {
    const h = await renderHook(() => usePrefs());
    await reply(mockCalls[0], { catalog: { a: { label: "A" } }, preferences: { a: true }, email: { a: true } });
    await act(async () => { h.result.current.flip("email:a"); });
    expect(JSON.parse(puts()[0].init.body)).toEqual({ email: { a: false } });
    await reply(puts()[0], {});
    expect(h.result.current.shown).toEqual({ "main:a": true, "email:a": false });
    expect(puts()).toHaveLength(1);
  });
});
