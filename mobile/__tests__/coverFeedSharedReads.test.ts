import { describe, expect, it, jest } from "@jest/globals";
import { loadGive } from "@/src/redesign/give/useGiveCover";
import { apiFetch } from "@/src/api";
jest.mock("@/src/api", () => ({ apiFetch: jest.fn() }));
jest.mock("@/src/redesign/useScopedLoad", () => ({ useScopedLoad: jest.fn() }));
jest.mock("@/src/redesign/useSessionLists", () => ({ listReadStarted: (_v: unknown, fallback: number) => fallback, useSessionList: jest.fn() }));
jest.mock("@/src/redesign/give/useSaved", () => ({ useSaved: jest.fn() }));
jest.mock("@/src/redesign/give/useSavedCars", () => ({ useSavedCars: jest.fn() }));
describe("Cover feed resource contracts", () => {
  it("rejects missing and malformed tab data rather than reporting an empty feed", async () => {
    const waiting = jest.fn(async () => ({ submissions: [], saved_ids: [] }));
    const given = jest.fn(async () => ({}));
    const declined = jest.fn(async () => ({ submissions: [] }));
    await expect(loadGive(new AbortController().signal, false, { waiting, given, declined })).rejects.toThrow("Invalid Cover Feed response");
    given.mockResolvedValue({ submissions: [{ id: 123 }] });
    await expect(loadGive(new AbortController().signal, false, { waiting, given, declined })).rejects.toThrow("Invalid Cover Feed response");
  });
  it("keeps the visit operation on the network while sharing ordinary list reads", async () => {
    const fetch = jest.mocked(apiFetch);
    fetch.mockReset();
    fetch.mockResolvedValue({ submissions: [], last_visit_at: "baseline", saved_ids: ["car"] });
    const waiting = jest.fn(async () => ({ submissions: [{ id: "normal" }], saved_ids: [] }));
    const given = jest.fn(async () => ({ submissions: [] }));
    const declined = jest.fn(async () => ({ submissions: [] }));
    const signal = new AbortController().signal;
    const visit = await loadGive(signal, true, { waiting, given, declined });
    expect(waiting).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledWith("/api/cover/submissions?visit=1", { signal });
    expect(visit.saved).toEqual(["car"]);
    expect(visit.lastVisit).toBe("baseline");
    const ordinary = await loadGive(signal, false, { waiting, given, declined });
    expect(waiting).toHaveBeenCalledWith(signal, true);
    expect(given).toHaveBeenCalledTimes(2);
    expect(declined).toHaveBeenCalledTimes(2);
    expect(ordinary.lists.waiting).toEqual([{ id: "normal" }]);
  });
});
