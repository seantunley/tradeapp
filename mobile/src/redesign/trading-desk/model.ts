import { parseTime } from "@/src/utils/sast";
import { carName } from "@/src/utils/carName";
import { carValues, valueLabel } from "@/src/features/vehicle/tuAnswer";
import { rand } from "../format";
import { timeLeft } from "../give/filters";

export type Pane = "receiving" | "giving";
export type Sort = "priority" | "vehicle";
export type DeskEvent = { kind: "placed" | "raised" | "reduced"; at: string; amount?: number | null; previous?: number | null;
  cover_id?: string; dealer?: string | null; agent?: string | null };
export type DeskCar = {
  id: string; reference?: string | null; make_name?: string | null; model_name?: string | null; derivative_name?: string | null;
  year?: number | null; year_registered?: number | null; year_of_production?: number | null; mileage?: number | null; thumbnail?: string | null;
  dealership_province?: string | null; open_until?: string | null; can_place_cover?: boolean | null;
  open_cover_count?: number; has_trust_report?: boolean | null;
  listed_at?: string | null;
  top?: { amount: number; dealer?: string | null; agent?: string | null } | null;
  latest?: DeskEvent | null;
  latest_revision?: DeskEvent | null;
  latest_placement?: DeskEvent | null;
  activity_complete?: boolean;
  my_cover?: { price_zar?: number | null; status?: string | null; placement?: DeskEvent | null;
    latest_revision?: DeskEvent | null; declined_at?: string | null; activity_complete?: boolean } | null;
};

export const deskPanes = [{ key: "receiving", label: "Receiving" }, { key: "giving", label: "Giving" }] as const;
export const deskTitle = (car: DeskCar) => carName(car.year_registered ?? car.year_of_production ?? car.year,
  car.make_name, car.model_name, car.derivative_name);
export const paneLabel = (pane: Pane) => pane === "receiving" ? "Receiving cover" : "Giving cover";
export const deadlineGroup = (car: DeskCar, now: number) => {
  const at = parseTime(car.open_until)?.getTime();
  return car.can_place_cover === false || (at != null && at <= now) ? "ended" : at == null ? "unknown" : "live";
};

export function givingValues(car: DeskCar, now: number) {
  const figures = carValues(car);
  const trade = figures.trade;
  const label = valueLabel("trade", figures.estimate);
  const own = car.my_cover;
  const amount = own?.status !== "declined" ? own?.price_zar : null;
  const delta = amount != null && trade != null ? amount - trade : null;
  const difference = delta == null ? null : delta === 0 ? `Matches ${label.toLowerCase()}`
    : `${rand(Math.abs(delta))} ${delta < 0 ? "below" : "above"} ${label.toLowerCase()}`;
  return { trade, label, amount, difference, deadline: timeLeft(car, now), group: deadlineGroup(car, now) };
}

export function deskDestination(pane: Pane, car: DeskCar) {
  return pane === "giving" ? { pathname: "/cover/[id]" as const, params: { id: car.id, from: "trading-desk" } }
    : { pathname: "/covers/[id]" as const, params: { id: car.id, from: "trading-desk",
      ...(car.latest?.kind !== "placed" && car.latest?.cover_id ? { focus: car.latest.cover_id } : {}) } };
}

export function holdOrder(previous: string[], next: string[]) {
  const available = new Set(next);
  const held = previous.filter(id => available.has(id));
  const seen = new Set(held);
  return [...held, ...next.filter(id => !seen.has(id))];
}
