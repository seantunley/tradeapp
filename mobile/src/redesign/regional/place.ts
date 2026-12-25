/**
 * Where a regional manager is, kept in the address (#1536): `/?page=profile`, or `/?dealership=<id>&cars=1&car=<id>`,
 * with `days` when the period isn't the usual 30. The
 * regional workspace stands in for the navigator, so the router can't hold these. The browser's own history does:
 * Back closes what was opened last, and a refresh or a copied link lands on the same page. The phone app has no address.
 */
import { useCallback, useEffect, useState } from "react";
import { Platform } from "react-native";

import type { Days } from "./useRegional";

export type Page = "overview" | "profile" | "help";
export type Place = { page: Page; dealership: string | null; cars: boolean; car: string | null; days: Days };
export type Go = (next: Partial<Place>, how?: { replace?: boolean }) => void;

const START: Place = { page: "overview", dealership: null, cars: false, car: null, days: 30 };
const onWeb = () => Platform.OS === "web" && typeof window !== "undefined" && !!window.history;

export function placeOf(search: string): Place {
  const q = new URLSearchParams(search);
  const page = q.get("page");
  const days = ([30, 60, 90] as const).find((n) => String(n) === q.get("days")) ?? 30;
  if (page === "profile" || page === "help") return { ...START, page, days };
  const dealership = q.get("dealership");
  const cars = !!dealership && q.get("cars") === "1";
  return { page: "overview", dealership, cars, car: cars ? q.get("car") : null, days };
}

export function searchOf({ page, dealership, cars, car, days }: Place) {
  const q = new URLSearchParams();
  if (page !== "overview") q.set("page", page);
  else if (dealership) {
    q.set("dealership", dealership);
    if (cars) q.set("cars", "1");
    if (cars && car) q.set("car", car);
  }
  if (days !== 30) q.set("days", String(days)); // on every page, so the Overview behind Profile keeps its period
  const text = q.toString();
  return text ? `?${text}` : "";
}

// The address the app was opened on. The router drops what it doesn't know from it on the way past the splash, so it is
// read as the app loads, and put back once the workspace shows. For one opening only: a later sign-in starts afresh.
let opened = onWeb() && window.location.pathname === "/" ? window.location.search : "";

export function usePlace(): [Place, Go] {
  const [place, setPlace] = useState<Place>(() => placeOf(opened));
  useEffect(() => {
    if (!onWeb()) return;
    const search = searchOf(placeOf(opened));
    opened = "";
    // After the router's own first write, which comes a moment after this mounts. Not over a place opened since then.
    const putBack = search ? setTimeout(() => {
      if (!window.location.search) window.history.replaceState(window.history.state, "", window.location.pathname + search);
    }, 300) : undefined;
    const read = () => setPlace(placeOf(window.location.search));
    window.addEventListener("popstate", read);
    return () => { clearTimeout(putBack); window.removeEventListener("popstate", read); };
  }, []);
  const go = useCallback<Go>((next, how) => {
    const to = { ...place, ...next };
    setPlace(to);
    if (!onWeb()) return;
    const search = searchOf(to);
    if (search === window.location.search) return;
    const address = window.location.pathname + search;
    if (how?.replace) window.history.replaceState(window.history.state, "", address);
    else window.history.pushState(window.history.state, "", address);
  }, [place]);
  return [place, go];
}
