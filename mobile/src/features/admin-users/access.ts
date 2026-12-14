import { useEffect, useState } from "react";
import { apiFetch } from "@/src/api";

export type Organisation = { id: string; name: string; kind: "group" | "independent" | "unassigned"; size: number };
export type Site = { id: string; name: string; users?: number; province?: string; active?: boolean; archived_at?: string };
export type Mode = "none" | "group" | "province" | "direct";
export type Assignment = { mode: Mode; direct: string[]; provinces: string[] };
export type Person = Assignment & {
  id: string; name: string; email: string; scope_version: number; office: boolean; base: string;
  destinations?: Organisation[];
  dealership_id?: string; group_name?: string; reporting_group_id?: string; external_reader: boolean;
  manager: boolean; cover: boolean; status: "active" | "suspended" | "archived" | "invited";
};
export type Team = { sites: Site[]; people: Person[]; total: number };
export type Network = { items: Organisation[]; next_offset: number | null };

export const live = (s: Site) => s.active !== false && !s.archived_at;
export const job = (manager: boolean, cover: boolean) => [manager && "Manager", cover && "Give Cover"].filter(Boolean).join(" · ") || "Standard dealer";
export const label = (n: number, noun: string) => n + " " + noun + (n === 1 ? "" : "s");

export function reasons(s: Site, a: Assignment): string[] {
  if (!live(s) || a.mode === "none") return [];
  if (a.mode === "group") return ["Entire group"];
  const via: string[] = [];
  if (a.mode === "province" && s.province && a.provinces.includes(s.province)) via.push(s.province);
  if (a.direct.includes(s.id)) via.push("Individual dealership");
  return via;
}

export function useSearch(value: string) {
  const [term, setTerm] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setTerm(value.trim()), 250);
    return () => clearTimeout(t);
  }, [value]);
  return encodeURIComponent(term);
}

export function useRead<T>(url: string, refresh = 0): { data?: T; error?: string } {
  const [result, setResult] = useState<{ key: string; data?: T; error?: string }>();
  const key = url + "#" + refresh;
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    const signal = controller.signal;
    apiFetch(url, { signal }).then(data => {
      if (!signal.aborted) setResult({ key, data });
    }).catch(e => {
      if (!signal.aborted) setResult({ key, error: e.message || "Unable to load accounts" });
    });
    return () => controller.abort();
  }, [key, url]);
  return result?.key === key ? result : {};
}
