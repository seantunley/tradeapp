/** #332: a list reloads when the server's change count moves, never on a restart or for another server behind a
 * balancer, and never on an answer it can't read. */
import { describe, expect, it, jest } from "@jest/globals";
import { changed } from "@/src/redesign/useChangeWatch";

jest.mock("expo-router", () => ({ useFocusEffect: () => {} }));
jest.mock("@/src/api", () => ({ apiFetch: () => Promise.resolve({}) }));

describe("change watch", () => {
  it("reloads when a server already seen counts up, not on the first reading", () => {
    const seen = {};
    expect(changed(seen, "1700.4")).toBe(false); // first reading: nothing to compare
    expect(changed(seen, "1700.4")).toBe(false);
    expect(changed(seen, "1700.5")).toBe(true); // a car or cover was written
    expect(changed(seen, "1700.5")).toBe(false);
  });

  it("follows each server on its own: a restart or another server is a first reading", () => {
    const seen = {};
    changed(seen, "1700.9");
    expect(changed(seen, "1800.0")).toBe(false); // restarted, or the other server
    expect(changed(seen, "1700.9")).toBe(false); // back on the first one, nothing new there
    expect(changed(seen, "1800.1")).toBe(true);
  });

  it("ignores answers it can't read", () => {
    const seen = {};
    for (const v of [undefined, null, 42, "", "abc", "1.2.3"]) expect(changed(seen, v)).toBe(false);
    expect(seen).toEqual({});
  });
});
