/**
 * The secrets register's shapes (backend/routes/admin_secrets.py, #1163) and the cockpit's wording for them. The
 * register never carries a value: an entry says what a secret is for, where its value lives and how to change it.
 */
import { apiFetch } from "@/src/api";
import { parseTime, sastDay, sastLocaleDateString } from "@/src/utils/sast";

export const BASE = "/api/admin/secrets-register";

export type Entry = {
  id: string;
  group: string;
  name: string;
  purpose: string;
  /** Place codes (see RegisterView.places). Empty for an entry added here, which has `where` instead. */
  lives: string[];
  where?: string;
  rotate: string;
  provider: string;
  /** False when the repository names the dependency but not the detail in `unconfirmed`. */
  confirmed: boolean;
  unconfirmed: string;
  custom: boolean;
  /** The settings that carry the value, and the ones that go with it. Names only. */
  settings: string[];
  also: string[];
  elsewhere: string[];
  /** Whether this server has a value for each setting. Yes or no, never the value. */
  set_here: Record<string, boolean>;
  /** null: this entry can't be installed in the cockpit. */
  installed_in_cockpit: boolean | null;
  installed_at: string | null;
  owner: string;
  /** YYYY-MM-DD, as recorded by an admin. */
  last_changed: string | null;
  kept_in: string;
  notes: string;
  updated_at?: string | null;
  updated_by?: string | null;
};

export type RegisterView = {
  revision: number;
  updated_at?: string | null;
  groups: { id: string; label: string }[];
  places: Record<string, string>;
  entries: Entry[];
};

export type Filter = "all" | "needs" | "confirm" | "railway" | "cockpit" | "account";

/** Short place names for the table; the panel shows the full ones from the server. */
export const PLACE_SHORT: Record<string, string> = {
  railway: "Railway", cockpit: "Cockpit", cloudflare: "Cloudflare", github: "GitHub", account: "Provider account",
  kit_job: "Railway kit writer", billing_job: "Railway billing backup",
  issued: "Issued here", tests: "Tests only",
};

/** An entry still needs its owner or the date its value last changed. Cockpit-installed keys carry their own date. */
export const needsDetails = (e: Entry) => !e.owner || !(e.last_changed || e.installed_at);

export function matches(e: Entry, filter: Filter, search: string): boolean {
  const q = search.trim().toLowerCase();
  if (q && ![e.name, e.purpose, e.provider, e.owner, e.where || "", ...e.settings, ...e.also].some((t) => t.toLowerCase().includes(q))) return false;
  if (filter === "needs") return needsDetails(e);
  if (filter === "confirm") return !e.confirmed;
  if (filter === "railway") return e.lives.some(place => ["railway", "kit_job", "billing_job"].includes(place));
  if (filter === "cockpit" || filter === "account") return e.lives.includes(filter);
  return true;
}

export const day = (v: string | null | undefined) =>
  v && parseTime(v) ? sastLocaleDateString(v, "en-ZA", { day: "numeric", month: "short", year: "numeric" }) : "";

/** The recorded day (YYYY-MM-DD) as "1 Dec 2026", without moving it across a time zone. */
export function recordedDay(v: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v || "");
  if (!m) return "";
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${Number(m[3])} ${months[Number(m[2]) - 1]} ${m[1]}`;
}

/** When the value last changed: the later of the day an admin wrote down and the day it was installed here (#1499). */
export function lastChanged(e: Entry): string {
  const installed = sastDay(e.installed_at);
  if (installed && installed > (e.last_changed || "")) return `Installed ${day(e.installed_at)}`;
  return recordedDay(e.last_changed);
}

/** A real calendar day written YYYY-MM-DD (so not 2026-02-31). */
export function realDay(v: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

export const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export function errorText(e: unknown): string {
  const d = (e as { data?: { detail?: unknown } })?.data?.detail;
  if (typeof d === "string") return d;
  if (d && typeof d === "object" && !Array.isArray(d) && typeof (d as { detail?: unknown }).detail === "string") {
    return (d as { detail: string }).detail;
  }
  if (Array.isArray(d)) return "Some of that is too long or not valid. Check each field.";
  return (e instanceof Error && e.message) || "That didn't work. Try again.";
}

export function send(path: string, method: "PUT" | "POST" | "DELETE", body?: object): Promise<RegisterView> {
  return apiFetch(`${BASE}${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) }) as Promise<RegisterView>;
}
