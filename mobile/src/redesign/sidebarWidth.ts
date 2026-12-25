/**
 * Whether the desktop menu is collapsed to its icons, remembered on this computer, and the width it takes. The dealer's and
 * the regional manager's menus draw from it, and so does every page that works out its own layout beside them.
 */
import { useSyncExternalStore } from "react";

export const SIDEBAR_WIDTH = 200;
export const SIDEBAR_COLLAPSED_WIDTH = 56;

const KEY = "dealer.sidebar.collapsed";
const listeners = new Set<() => void>();
let collapsed: boolean | undefined;

// Read at once, not through the asynchronous storage helper, so the page never opens at one width and jumps to the other.
function get(): boolean {
  if (collapsed === undefined) {
    try { collapsed = window.localStorage?.getItem(KEY) === "1"; }
    catch { collapsed = false; } // silent-ok: the browser blocks storage; the menu opens at full width
  }
  return collapsed;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function toggleSidebar() {
  collapsed = !get();
  try { window.localStorage?.setItem(KEY, collapsed ? "1" : "0"); }
  catch { /* silent-ok: the browser blocks storage; the menu still changes, only the next start forgets it */ }
  listeners.forEach((listener) => listener());
}

export const useSidebarCollapsed = (): boolean => useSyncExternalStore(subscribe, get, get);

export const useSidebarWidth = (): number => (useSidebarCollapsed() ? SIDEBAR_COLLAPSED_WIDTH : SIDEBAR_WIDTH);
