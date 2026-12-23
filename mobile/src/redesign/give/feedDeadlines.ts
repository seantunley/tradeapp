import { useEffect } from "react";

import { manualMonitoring } from "@/src/features/operations/economy";
import { parseTime } from "@/src/utils/sast";
import { GIVEN_PHOTOS, photosFrom } from "../ListPhoto";
import { useListWindow } from "../submissions/useListWindow";
import type { GiveCar } from "./filters";

export type DeadlineGroup = "soon" | "later" | "off" | "unknown" | "history";
export type DeadlineFilter = "all" | "standing" | "history";
export type DeadlineCar = GiveCar & {
  submitted_at?: string;
  my_cover: { id?: string; price_zar: number; created_at?: string; updated_at?: string; status?: string };
  group: DeadlineGroup;
};
type Figure = { count: number; value: number };
type DeadlineList = {
  submissions: DeadlineCar[]; total: number; next_offset: number | null; change_version?: string | null;
  facets: Record<DeadlineFilter, number>; figures: Record<"standing" | "soon" | "off" | "accepted", Figure>;
  groups: Record<DeadlineGroup, number>; changes_at: string | null;
};

/** The covers this dealer gave, found, grouped and counted by the server (#1444); read again when one changes group. */
export function useFeedDeadlines(desk: boolean, filter: DeadlineFilter, now: number) {
  const list = useListWindow<DeadlineCar, DeadlineList>(desk ? "/api/trading-desk/deadlines" : "/api/cover/deadlines",
    { filter }, { watch: !desk || !manualMonitoring() });
  const { data, reload } = list;
  const due = !!data?.changes_at && Date.parse(data.changes_at) <= now;
  useEffect(() => { if (due) reload(); }, [due, now, reload]);
  return { ...list, rows: photosFrom(GIVEN_PHOTOS, data?.submissions).map(car => deadlineRow(car, now)) };
}

export function deadlineRow(car: DeadlineCar, now: number) {
  const end = parseTime(car.open_until)?.getTime();
  const start = parseTime(car.created_at ?? car.submitted_at)?.getTime();
  const left = end === undefined ? null : end - now;
  const earlyClose = car.can_place_cover === false && left != null && left > 0;
  const elapsed = start === undefined || end === undefined || earlyClose ? null : Math.max(0, Math.min(now, end) - start);
  return { id: car.my_cover.id ?? car.id, car, group: car.group, standing: car.group !== "history", end, left, earlyClose, elapsed };
}

export type DeadlineRow = ReturnType<typeof deadlineRow>;

export function duration(ms: number | null) {
  if (ms == null) return "—";
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  const hours = Math.floor(minutes / 60);
  return hours >= 24 ? `${Math.floor(hours / 24)}d ${hours % 24}h` : hours ? `${hours}h ${minutes % 60}m` : `${minutes}m`;
}
