/** The desktop menu's collapsed state is remembered on the computer, and never stops the menu when storage is blocked (#1551). */
import { afterEach, expect, jest, test } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";

type Menu = typeof import("@/src/redesign/sidebarWidth");
const g = global as { localStorage?: unknown };
const real = Object.getOwnPropertyDescriptor(global, "localStorage");
const setStorage = (value: unknown) => Object.defineProperty(global, "localStorage", { value, configurable: true, writable: true });
afterEach(() => { if (real) Object.defineProperty(global, "localStorage", real); else delete g.localStorage; });

/** The module as a fresh start of the app loads it, sharing this file's React. */
function start(): Menu {
  let menu!: Menu;
  const react = require("react");
  jest.isolateModules(() => {
    jest.doMock("react", () => react);
    menu = require("@/src/redesign/sidebarWidth");
  });
  return menu;
}

test("it opens at full width, and a collapsed menu is still collapsed at the next start", async () => {
  const kept = new Map<string, string>();
  setStorage({ getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); } });
  const first = start();
  const width = await renderHook(() => first.useSidebarWidth());
  expect(width.result.current).toBe(200);
  await act(async () => { first.toggleSidebar(); });
  expect(width.result.current).toBe(56);

  const second = start();
  const next = await renderHook(() => second.useSidebarWidth());
  expect(next.result.current).toBe(56);
  await act(async () => { second.toggleSidebar(); });
  expect(next.result.current).toBe(200);
  expect((await renderHook(start().useSidebarWidth)).result.current).toBe(200);
});

test("a browser that blocks storage still collapses the menu", async () => {
  const blocked = () => { throw new Error("SecurityError"); };
  setStorage({ getItem: blocked, setItem: blocked });
  const menu = start();
  const width = await renderHook(() => menu.useSidebarWidth());
  expect(width.result.current).toBe(200);
  await act(async () => { menu.toggleSidebar(); });
  expect(width.result.current).toBe(56);
});
