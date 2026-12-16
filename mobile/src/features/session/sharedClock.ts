/**
 * One browser's tabs share one sign-in, so they share one session clock (the review of PR #717): without this, a tab that
 * sat quiet would warn or sign the person out while another tab of the same browser was busy renewing. Each tab
 * publishes its session's end and its last renewal and last work here (localStorage, web only; phones have one app),
 * and reads the others' on every look. Never throws: a browser that blocks storage simply has tabs that don't share.
 */
import { Platform } from "react-native";

import type { Shared } from "./keeperRules";

export const SHARED_KEY = "app.session.shared";

const usable = () => Platform.OS === "web" && typeof localStorage !== "undefined";

export function readShared(): Shared | null {
  if (!usable()) return null;
  try {
    const v = JSON.parse(localStorage.getItem(SHARED_KEY) || "null");
    const ok = v && typeof v.uid === "string" && (v.family === null || typeof v.family === "string")
      && [v.expiresAt, v.lastRenew, v.lastActivity, v.at].every(Number.isFinite);
    return ok ? (v as Shared) : null;
  } catch {
    return null;
  }
}

export function writeShared(s: Omit<Shared, "at">): void {
  if (!usable()) return;
  try {
    localStorage.setItem(SHARED_KEY, JSON.stringify({ ...s, at: Date.now() }));
  } catch { /* silent-ok: storage blocked or full: the tabs just don't share */ }
}

export function clearShared(): void {
  if (!usable()) return;
  try {
    localStorage.removeItem(SHARED_KEY);
  } catch { /* silent-ok: storage blocked: there is nothing to remove */ }
}
