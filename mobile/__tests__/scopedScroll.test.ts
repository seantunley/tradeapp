import { expect, test } from "@jest/globals";
import { ScopePositions } from "@/src/redesign/useScopedScroll";

test("retains only same-scope positions; scope A-B-A and revoked generations reject old callbacks", () => {
  const p = new ScopePositions();
  const a = p.begin("A", "home");
  p.set(a, 210);
  expect(p.get(p.begin("A", "home"))).toBe(210);
  const b = p.begin("B", "home");
  expect(p.get(b)).toBe(0);
  p.set(a, 999);
  expect(p.get(b)).toBe(0);
  const again = p.begin("A", "home");
  p.set(a, 123);
  expect(p.get(again)).toBe(0);
  p.set(again, 42);
  p.clear();
  p.set(again, 99);
  expect(p.get(p.begin("A", "home"))).toBe(0);
});
test("position retention is bounded and offsets cannot be negative or nonfinite", () => {
  const p = new ScopePositions();
  for (let i = 0; i < 13; i++) p.set(p.begin("A", String(i)), i + 1);
  expect(p.get(p.begin("A", "0"))).toBe(0);
  const t = p.begin("A", "12");
  expect(p.get(t)).toBe(13);
  p.set(t, Infinity);
  expect(p.get(t)).toBe(13);
  p.set(t, -2);
  expect(p.get(t)).toBe(0);
});
